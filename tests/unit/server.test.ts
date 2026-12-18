import type { AddressInfo } from "node:net";
import { createServer as createHttpServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { afterEach, beforeAll, afterAll, describe, expect, it } from "vitest";
import { createHttpApp, SERVER_NAME } from "../../src/server.js";
import type { HttpApp } from "../../src/server.js";

/**
 * Fake controller that mimics the presentation controllers' public surface
 */
class FakeController {
  static readonly TOOL_NAMES = ["fake_echo", "fake_fail", "fake_throw"];

  getTools(): any[] {
    const schema = {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    };
    return [
      { name: "fake_echo", description: "Echo text", inputSchema: schema },
      { name: "fake_fail", description: "Return a tool error", inputSchema: schema },
      { name: "fake_throw", description: "Throw an exception", inputSchema: schema },
    ];
  }

  async handleToolCall(name: string, args: any): Promise<CallToolResult> {
    switch (name) {
      case "fake_echo":
        return { content: [{ type: "text", text: `echo: ${args.text}` }] };
      case "fake_fail":
        return { content: [{ type: "text", text: "Error: failed" }], isError: true };
      default:
        throw new Error("boom");
    }
  }

  async handleTool(name: string, args: any): Promise<CallToolResult> {
    return this.handleToolCall(name, args);
  }
}

const textOf = (result: Awaited<ReturnType<Client["callTool"]>>): string =>
  (result.content as Array<{ type: string; text: string }>)[0].text;

describe.each([
  { mode: "auto" as const, expectedEra: "modern" },
  { mode: "legacy" as const, expectedEra: "legacy" },
])("MCP endpoint (versionNegotiation: $mode)", ({ mode, expectedEra }) => {
  let app: HttpApp;
  let client: Client;

  const connect = async (): Promise<Client> => {
    app = createHttpApp([new FakeController() as any]);
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
      fetch: (url, init) => app.handler.fetch(new Request(url, init)),
    });
    client = new Client({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode } });
    await client.connect(transport);
    return client;
  };

  afterEach(async () => {
    await client?.close();
    await app?.handler.close();
  });

  it("negotiates the expected protocol era", async () => {
    await connect();
    expect(client.getProtocolEra()).toBe(expectedEra);
    expect(client.getServerVersion()?.name).toBe(SERVER_NAME);
  });

  it("lists tools", async () => {
    await connect();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["fake_echo", "fake_fail", "fake_throw"]);
  });

  it("calls a tool", async () => {
    await connect();
    const result = await client.callTool({ name: "fake_echo", arguments: { text: "hi" } });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toBe("echo: hi");
  });

  it("returns tool errors as isError results", async () => {
    await connect();
    const result = await client.callTool({ name: "fake_fail", arguments: { text: "hi" } });
    expect(result.isError).toBe(true);
  });

  it("converts thrown exceptions into isError results", async () => {
    await connect();
    const result = await client.callTool({ name: "fake_throw", arguments: { text: "hi" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Error: boom");
  });

  it("validates arguments against inputSchema", async () => {
    await connect();
    const missing = await client.callTool({ name: "fake_echo", arguments: {} });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain("Invalid arguments");

    const wrongType = await client.callTool({ name: "fake_echo", arguments: { text: 42 } });
    expect(wrongType.isError).toBe(true);
  });

  it("returns an isError result for unknown tools", async () => {
    await connect();
    const result = await client.callTool({ name: "no_such_tool", arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Unknown tool");
  });
});

describe("HTTP listener", () => {
  let app: HttpApp;
  let httpServer: HttpServer;
  let baseUrl: string;

  beforeAll(async () => {
    app = createHttpApp([new FakeController() as any]);
    httpServer = createHttpServer(app.listener);
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await app.handler.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });

  it("answers /healthz", async () => {
    const response = await fetch(`${baseUrl}/healthz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  it("returns 404 for unknown paths", async () => {
    const response = await fetch(`${baseUrl}/unknown`);
    expect(response.status).toBe(404);
  });

  it("rejects an invalid Host header with 403", async () => {
    const { request } = await import("node:http");
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(
        `${baseUrl}/mcp`,
        {
          method: "POST",
          headers: {
            Host: "evil.example.com",
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    });
    expect(status).toBe(403);
  });

  it("rejects a foreign Origin header with 403", async () => {
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        Origin: "https://evil.example.com",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(403);
  });

  it("serves a real client over HTTP", async () => {
    const client = new Client(
      { name: "test", version: "1.0.0" },
      { versionNegotiation: { mode: "auto" } },
    );
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
    const result = await client.callTool({ name: "fake_echo", arguments: { text: "net" } });
    expect(textOf(result)).toBe("echo: net");
    await client.close();
  });
});
