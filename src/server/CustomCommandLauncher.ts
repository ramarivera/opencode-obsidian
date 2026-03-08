import { accessSync, constants, existsSync } from "fs";
import { execFileSync } from "child_process";
import { basename, join } from "path";
import { ExecutableResolver } from "./ExecutableResolver";

export interface PosixCustomCommandLaunch {
  command: string;
  args: string[];
  shellPath: string;
  shellStrategy: string;
  hostBridgeCommand: string | null;
}

export interface PosixCustomCommandLaunchOverrides {
  shellPath?: string | null;
  hostBridgeCommand?: string | null;
}

export function normalizePosixCustomCommandEnv(
  env: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const normalizedEnv = { ...env };
  if (!isFlatpakEnvironment(env)) {
    return normalizedEnv;
  }

  const homeDirectory = normalizedEnv.HOME?.trim();
  if (!homeDirectory) {
    return normalizedEnv;
  }

  normalizedEnv.XDG_CONFIG_HOME = join(homeDirectory, ".config");
  normalizedEnv.XDG_DATA_HOME = join(homeDirectory, ".local", "share");
  normalizedEnv.XDG_CACHE_HOME = join(homeDirectory, ".cache");
  normalizedEnv.XDG_STATE_HOME = join(homeDirectory, ".local", "state");

  return normalizedEnv;
}

export function buildPosixCustomCommandLaunch(
  customCommand: string,
  env: NodeJS.ProcessEnv = process.env,
  overrides: PosixCustomCommandLaunchOverrides = {}
): PosixCustomCommandLaunch {
  const hostBridgeCommand = overrides.hostBridgeCommand ?? detectFlatpakHostBridge(env);
  const shellPath =
    overrides.shellPath ?? resolvePreferredShell(env, hostBridgeCommand !== null);
  const shellArgs = getShellArgs(shellPath);

  if (hostBridgeCommand) {
    return {
      command: hostBridgeCommand,
      args: ["--host", shellPath, ...shellArgs, customCommand],
      shellPath,
      shellStrategy: `${basename(shellPath)} via flatpak-spawn --host`,
      hostBridgeCommand,
    };
  }

  return {
    command: shellPath,
    args: [...shellArgs, customCommand],
    shellPath,
    shellStrategy: basename(shellPath),
    hostBridgeCommand: null,
  };
}

function detectFlatpakHostBridge(env: NodeJS.ProcessEnv): string | null {
  if (!isFlatpakEnvironment(env)) {
    return null;
  }

  const flatpakSpawnPath = ExecutableResolver.resolveFromPath("flatpak-spawn");
  if (!flatpakSpawnPath) {
    return null;
  }

  if (!canUseFlatpakHostBridge(flatpakSpawnPath)) {
    console.warn(
      "[OpenCode] flatpak-spawn is available but host execution is not permitted; falling back to direct shell launch"
    );
    return null;
  }

  return flatpakSpawnPath;
}

function isFlatpakEnvironment(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.FLATPAK_ID) || env.container === "flatpak";
}

function canUseFlatpakHostBridge(flatpakSpawnPath: string): boolean {
  try {
    execFileSync(flatpakSpawnPath, ["--host", "/bin/sh", "-c", "exit 0"], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function resolvePreferredShell(
  env: NodeJS.ProcessEnv,
  allowNonExecutablePath: boolean
): string {
  const preferredShell = env.SHELL?.trim();
  const resolvedPreferredShell = resolveShellPath(
    preferredShell,
    allowNonExecutablePath
  );
  if (resolvedPreferredShell) {
    return resolvedPreferredShell;
  }

  const fallbackShells = ["/bin/bash", "/usr/bin/bash", "/bin/zsh", "/usr/bin/zsh", "/bin/sh", "/usr/bin/sh"];
  for (const shellPath of fallbackShells) {
    if (isExecutablePath(shellPath)) {
      return shellPath;
    }
  }

  return "/bin/sh";
}

function resolveShellPath(
  shellPath: string | undefined,
  allowNonExecutablePath: boolean
): string | null {
  if (!shellPath) {
    return null;
  }

  if (allowNonExecutablePath) {
    return shellPath;
  }

  if (isExecutablePath(shellPath)) {
    return shellPath;
  }

  if (!shellPath.includes("/")) {
    return ExecutableResolver.resolveFromPath(shellPath);
  }

  return null;
}

function isExecutablePath(shellPath: string): boolean {
  if (!existsSync(shellPath)) {
    return false;
  }

  try {
    accessSync(shellPath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function getShellArgs(shellPath: string): string[] {
  const shellName = basename(shellPath).toLowerCase();

  switch (shellName) {
    case "nu":
    case "fish":
      return ["-l", "-c"];
    case "bash":
    case "zsh":
    case "sh":
    case "dash":
    case "ksh":
    case "ash":
      return ["-lc"];
    default:
      return ["-c"];
  }
}