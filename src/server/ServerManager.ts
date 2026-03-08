import { ChildProcess, SpawnOptions, execFileSync } from "child_process";
import { EventEmitter } from "events";
import { request as httpRequest } from "http";
import {
  OpenCodeSettings,
  detectCurrentCustomCommandPlatform,
  getCustomCommandForPlatform,
  getCustomCommandPlatformLabel,
} from "../types";
import { ServerState } from "./types";
import { OpenCodeProcess } from "./process/OpenCodeProcess";
import { WindowsProcess } from "./process/WindowsProcess";
import { PosixProcess } from "./process/PosixProcess";
import { ExecutableResolver } from "./ExecutableResolver";
import {
  buildPosixCustomCommandLaunch,
  normalizePosixCustomCommandEnv,
} from "./CustomCommandLauncher";

export type { ServerState } from "./types";

export class ServerManager extends EventEmitter {
  private process: ChildProcess | null = null;
  private state: ServerState = "stopped";
  private lastError: string | null = null;
  private earlyExitCode: number | null = null;
  private settings: OpenCodeSettings;
  private projectDirectory: string;
  private processImpl: OpenCodeProcess;

  constructor(settings: OpenCodeSettings, projectDirectory: string) {
    super();
    this.settings = settings;
    this.projectDirectory = projectDirectory;
    this.processImpl =
      process.platform === "win32" ? new WindowsProcess() : new PosixProcess();
  }

  updateSettings(settings: OpenCodeSettings): void {
    this.settings = settings;
  }

  updateProjectDirectory(directory: string): void {
    this.projectDirectory = directory;
    this.emit("projectDirectoryChanged", directory);
  }

  getState(): ServerState {
    return this.state;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  getUrl(): string {
    const encodedPath = Buffer.from(this.projectDirectory)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=/g, "");
    return `http://${this.settings.hostname}:${this.settings.port}/${encodedPath}`;
  }

  getApiBaseUrl(): string {
    return `http://${this.settings.hostname}:${this.settings.port}`;
  }

  async start(): Promise<boolean> {
    if (this.state === "running" || this.state === "starting") {
      return true;
    }

    this.setState("starting");
    this.lastError = null;
    this.earlyExitCode = null;

    if (!this.projectDirectory) {
      return this.setError("Project directory (vault) not configured");
    }

    // Determine execution mode and resolve executable path
    let executablePath: string;
    let executableArgs: string[];
    let spawnOptions: SpawnOptions;
    let shellStrategy: string | null = null;
    const baseSpawnEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_USE_SYSTEM_CA: "1",
    };
    let spawnEnv: NodeJS.ProcessEnv = baseSpawnEnv;
    
    if (this.settings.useCustomCommand) {
      const customCommandPlatform = detectCurrentCustomCommandPlatform();
      if (!customCommandPlatform) {
        return this.setError(
          `Custom command mode is not supported on platform '${process.platform}'`
        );
      }

      const customCommand = getCustomCommandForPlatform(
        this.settings,
        customCommandPlatform
      )?.trim();
      if (!customCommand) {
        return this.setError(
          `No custom command configured for ${getCustomCommandPlatformLabel(customCommandPlatform)}`
        );
      }

      if (process.platform === "win32") {
        executablePath = customCommand;
        executableArgs = [];
        shellStrategy = "windows shell";
        spawnOptions = {
          cwd: this.projectDirectory,
          env: spawnEnv,
          stdio: ["ignore", "pipe", "pipe"],
          shell: true,
        };
      } else {
        spawnEnv = normalizePosixCustomCommandEnv(baseSpawnEnv);
        const launchConfig = buildPosixCustomCommandLaunch(customCommand, spawnEnv);
        executablePath = launchConfig.command;
        executableArgs = launchConfig.args;
        shellStrategy = launchConfig.shellStrategy;
        spawnOptions = {
          cwd: this.projectDirectory,
          env: spawnEnv,
          stdio: ["ignore", "pipe", "pipe"],
        };
      }
    } else {
      // Path mode: resolve executable and verify
      executablePath = ExecutableResolver.resolve(this.settings.opencodePath);
      executableArgs = [
        "serve",
        "--port",
        this.settings.port.toString(),
        "--hostname",
        this.settings.hostname,
        "--cors",
        "app://obsidian.md",
      ];
      
      // Pre-flight check: verify executable exists (only for path mode)
      const commandError = await this.processImpl.verifyCommand(executablePath);
      if (commandError) {
        return this.setError(commandError);
      }
      
      spawnOptions = {
        cwd: this.projectDirectory,
        env: spawnEnv,
        stdio: ["ignore", "pipe", "pipe"],
      };
    }

    const existingServerAction = await this.handleExistingServer();
    if (existingServerAction === "reuse") {
      console.log(
        "[OpenCode] Server already running on port",
        this.settings.port
      );
      this.setState("running");
      return true;
    }

    if (existingServerAction === "failed") {
      return this.setError(
        `Existing OpenCode server on port ${this.settings.port} could not be restarted cleanly`
      );
    }

    console.log("[OpenCode] Starting server:", {
      mode: this.settings.useCustomCommand ? "custom" : "path",
      command: executablePath,
      args: executableArgs,
      port: this.settings.port,
      hostname: this.settings.hostname,
      platform: process.platform,
      shellStrategy,
      xdgConfigHome: spawnEnv.XDG_CONFIG_HOME,
      xdgDataHome: spawnEnv.XDG_DATA_HOME,
      cwd: this.projectDirectory,
      projectDirectory: this.projectDirectory,
    });

    this.process = this.processImpl.start(
      executablePath,
      executableArgs,
      spawnOptions
    );

    console.log("[OpenCode] Process spawned with PID:", this.process.pid);

    this.process.stdout?.on("data", (data) => {
      console.log("[OpenCode]", data.toString().trim());
    });

    this.process.stderr?.on("data", (data) => {
      console.error("[OpenCode Error]", data.toString().trim());
    });

    this.process.on("exit", (code, signal) => {
      console.log(
        `[OpenCode] Process exited with code ${code}, signal ${signal}`
      );
      this.process = null;

      if (this.state === "starting" && code !== null && code !== 0) {
        this.earlyExitCode = code;
      }

      if (this.state === "running") {
        this.setState("stopped");
      }
    });

    this.process.on("error", (err: NodeJS.ErrnoException) => {
      console.error("[OpenCode] Failed to start process:", err);
      this.process = null;

      if (err.code === "ENOENT") {
        this.setError(
          `Executable not found: '${executablePath}'`
        );
      } else {
        this.setError(`Failed to start: ${err.message}`);
      }
    });

    const ready = await this.waitForServerOrExit(this.settings.startupTimeout);
    if (ready) {
      this.setState("running");
      return true;
    }

    if (this.state === "error") {
      return false;
    }

    await this.stop();
    if (this.earlyExitCode !== null) {
      return this.setError(
        `Process exited unexpectedly (exit code ${this.earlyExitCode})`
      );
    }
    if (!this.process) {
      return this.setError("Process exited before server became ready");
    }
    return this.setError("Server failed to start within timeout");
  }

  async stop(): Promise<void> {
    if (!this.process) {
      this.setState("stopped");
      return;
    }

    const proc = this.process;

    this.setState("stopped");
    this.process = null;

    await this.processImpl.stop(proc);
  }

  private setState(state: ServerState): void {
    this.state = state;
    this.emit("stateChange", state);
  }

  private setError(message: string): false {
    this.lastError = message;
    console.error("[OpenCode Error]", message);
    this.setState("error");
    return false;
  }

  private async checkServerHealth(): Promise<boolean> {
    return await new Promise<boolean>((resolve) => {
      const request = httpRequest(
        `${this.getApiBaseUrl()}/global/health`,
        { method: "GET" },
        (response) => {
          response.resume();
          resolve(
            (response.statusCode ?? 0) >= 200 && (response.statusCode ?? 0) < 300
          );
        }
      );

      request.on("error", () => resolve(false));
      request.setTimeout(2000, () => {
        request.destroy(new Error("Health check timed out"));
      });
      request.end();
    });
  }

  private async waitForServerOrExit(timeoutMs: number): Promise<boolean> {
    const startTime = Date.now();
    const pollInterval = 500;

    while (Date.now() - startTime < timeoutMs) {
      if (!this.process) {
        console.log("[OpenCode] Process exited before server became ready");
        return false;
      }

      if (await this.checkServerHealth()) {
        return true;
      }
      await this.sleep(pollInterval);
    }

    return false;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async handleExistingServer(): Promise<"none" | "reuse" | "failed"> {
    if (!(await this.checkServerHealth())) {
      return "none";
    }

    if (this.process || process.platform === "win32") {
      return "reuse";
    }

    const staleProcessGroups = this.findStaleOpenCodeProcessGroups();
    if (staleProcessGroups.length === 0) {
      return "reuse";
    }

    console.warn(
      "[OpenCode] Found existing unmanaged OpenCode server on port; restarting it:",
      {
        port: this.settings.port,
        processGroups: staleProcessGroups,
      }
    );

    const stopped = await this.stopProcessGroups(staleProcessGroups);
    return stopped ? "none" : "failed";
  }

  private findStaleOpenCodeProcessGroups(): number[] {
    if (process.platform === "win32") {
      return [];
    }

    try {
      const output = execFileSync("ps", ["-eo", "pid=,pgid=,cmd="], {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      const portFlag = `--port ${this.settings.port}`;
      const processGroups = new Set<number>();

      for (const line of output.split("\n")) {
        if (!line.includes(portFlag) || !line.includes("opencode")) {
          continue;
        }

        const match = line.match(/^\s*([0-9]+)\s+([0-9]+)\s+/);
        if (!match) {
          continue;
        }

        const pid = Number(match[1]);
        const processGroupId = Number(match[2]);
        if (!pid || !processGroupId) {
          continue;
        }

        if (this.process?.pid && pid === this.process.pid) {
          continue;
        }

        processGroups.add(processGroupId);
      }

      return [...processGroups];
    } catch {
      return [];
    }
  }

  private async stopProcessGroups(processGroups: number[]): Promise<boolean> {
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      for (const processGroupId of processGroups) {
        try {
          process.kill(-processGroupId, signal);
        } catch {
          // Process group may already be gone.
        }
      }

      if (await this.waitForServerShutdown(signal === "SIGTERM" ? 3000 : 5000)) {
        return true;
      }
    }

    return !(await this.checkServerHealth());
  }

  private async waitForServerShutdown(timeoutMs: number): Promise<boolean> {
    const startTime = Date.now();
    while (Date.now() - startTime < timeoutMs) {
      if (!(await this.checkServerHealth())) {
        return true;
      }

      await this.sleep(250);
    }

    return !(await this.checkServerHealth());
  }
}
