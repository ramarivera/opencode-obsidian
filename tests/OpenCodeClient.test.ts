import { afterEach, describe, expect, test } from "bun:test";
import { createServer, IncomingMessage, ServerResponse } from "http";
import { OpenCodeClient } from "../src/client/OpenCodeClient";

let activeServer: ReturnType<typeof createServer> | null = null;

afterEach(async () => {
  if (!activeServer) {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    activeServer?.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
  activeServer = null;
});

describe("OpenCodeClient", () => {
  test("createSession sends the project directory header without relying on browser fetch", async () => {
    let requestBody = "";
    let projectDirectoryHeader = "";

    activeServer = createServer((req: IncomingMessage, res: ServerResponse) => {
      projectDirectoryHeader = req.headers["x-opencode-directory"] as string;
      req.on("data", (chunk) => {
        requestBody += chunk.toString();
      });
      req.on("end", () => {
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ data: { id: "session-123" } }));
      });
    });

    const baseUrl = await listenOnRandomPort(activeServer);
    const client = new OpenCodeClient(baseUrl, `${baseUrl}/ui`, "/tmp/project-dir");

    const sessionId = await client.createSession();

    expect(sessionId).toBe("session-123");
    expect(projectDirectoryHeader).toBe("/tmp/project-dir");
    expect(JSON.parse(requestBody)).toEqual({ title: "Obsidian" });
  });

  test("sessionExists returns false for a missing session", async () => {
    activeServer = createServer((_req: IncomingMessage, res: ServerResponse) => {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "not found" }));
    });

    const baseUrl = await listenOnRandomPort(activeServer);
    const client = new OpenCodeClient(baseUrl, `${baseUrl}/ui`, "/tmp/project-dir");

    const exists = await client.sessionExists("missing-session");

    expect(exists).toBe(false);
  });
});

async function listenOnRandomPort(server: ReturnType<typeof createServer>): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => resolve());
    server.on("error", reject);
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to determine test server address");
  }

  return `http://127.0.0.1:${address.port}`;
}