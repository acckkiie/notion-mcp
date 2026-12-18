import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http";
import { hostHeaderValidation, originValidation, toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, fromJsonSchema, Server } from "@modelcontextprotocol/server";
import type {
  CallToolResult,
  JsonSchemaType,
  McpHttpHandler,
  Tool,
} from "@modelcontextprotocol/server";
import { appConfig } from "./infrastructure/config/index.js";
import { StructuredLogger } from "./infrastructure/logging/index.js";
import { NotionClient } from "./infrastructure/clients/index.js";
import { WorkspaceIO } from "./infrastructure/utils/index.js";
import {
  PagesInteractor,
  DatabasesInteractor,
  BlocksInteractor,
  SearchInteractor,
} from "./application/interactors/index.js";
import {
  type BaseController,
  PagesController,
  DatabasesController,
  BlocksController,
  SearchController,
} from "./presentation/controllers/index.js";

export const SERVER_NAME = "notion-mcp";
export const SERVER_VERSION = "2.0.0";

const DEFAULT_ALLOWED_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

const logger = new StructuredLogger("server");

/**
 * Controller with the static TOOL_NAMES list used for dispatch
 */
type ToolController = BaseController & {
  handleTool(name: string, args: Record<string, unknown>): Promise<CallToolResult>;
};

/**
 * Build controllers with their dependencies (DI)
 */
export function createControllers(): ToolController[] {
  const notionApiKey = appConfig.get<string>("notion.apiKey");
  const requestTimeout = appConfig.get<number>("notion.requestTimeout");
  const notionClient = new NotionClient(notionApiKey, { timeoutMs: requestTimeout });
  const fileStorage = new WorkspaceIO();

  return [
    new PagesController(new PagesInteractor(notionClient, fileStorage)),
    new DatabasesController(new DatabasesInteractor(notionClient, fileStorage)),
    new BlocksController(new BlocksInteractor(notionClient, fileStorage)),
    new SearchController(new SearchInteractor(notionClient, fileStorage)),
  ];
}

function errorResult(message: string): CallToolResult {
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

/**
 * Create a server factory bound to the given controllers.
 * The factory is invoked once per HTTP request (stateless), so it must stay cheap.
 */
export function createServerFactory(controllers: ToolController[]): () => Server {
  const tools: Tool[] = controllers.flatMap((controller) => controller.getTools());
  const validators = new Map(
    tools.map((tool) => [
      tool.name,
      fromJsonSchema<Record<string, unknown>>(tool.inputSchema as JsonSchemaType),
    ]),
  );
  const owners = new Map<string, ToolController>();
  for (const controller of controllers) {
    const toolNames: readonly string[] = (controller.constructor as any).TOOL_NAMES;
    for (const name of toolNames) owners.set(name, controller);
  }

  return () => {
    const server = new Server(
      { name: SERVER_NAME, version: SERVER_VERSION },
      { capabilities: { tools: {} } },
    );

    server.setRequestHandler("tools/list", async () => {
      logger.debug("Listing available tools");
      return { tools };
    });

    server.setRequestHandler("tools/call", async (request): Promise<CallToolResult> => {
      const { name } = request.params;
      // arguments may be omitted; never mutate the request object itself
      const args: Record<string, unknown> = { ...(request.params.arguments ?? {}) };
      logger.info("Tool called", { toolName: name });

      const controller = owners.get(name);
      const validator = validators.get(name);
      if (!controller || !validator) {
        return errorResult(`Unknown tool: ${name}`);
      }

      // v2 low-level Server does not validate arguments against inputSchema
      const parsed = await validator["~standard"].validate(args);
      if (parsed.issues) {
        const message = parsed.issues.map((issue) => issue.message).join("; ");
        logger.warn("Invalid tool arguments", { toolName: name, message });
        return errorResult(`Invalid arguments: ${message}`);
      }

      try {
        return await controller.handleTool(name, args);
      } catch (error) {
        // Handler exceptions become protocol errors in v2; return a tool error instead
        logger.error("Tool execution failed", error as Error, { toolName: name });
        return errorResult(error instanceof Error ? error.message : "Unknown error");
      }
    });

    return server;
  };
}

export interface HttpAppOptions {
  /** Allowed Host / Origin hostnames (without port) */
  allowedHosts?: string[];
}

export interface HttpApp {
  listener: (req: IncomingMessage, res: ServerResponse) => void;
  handler: McpHttpHandler;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

/**
 * Create the node:http request listener.
 * - GET /healthz: liveness probe (ping was removed from the protocol)
 * - /mcp: Streamable HTTP endpoint (stateless, JSON responses) behind Host/Origin validation
 */
export function createHttpApp(
  controllers: ToolController[],
  options: HttpAppOptions = {},
): HttpApp {
  const allowedHosts = options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS;
  const handler = createMcpHandler(createServerFactory(controllers), {
    legacy: "stateless",
    responseMode: "json",
    onerror: (error) => logger.error("MCP handler error", error),
    // Route SDK diagnostics to the structured logger (debug only, to keep stderr quiet)
    logger: {
      debug: (...args: unknown[]) => logger.debug("MCP SDK", { detail: args.map(String) }),
      warn: (...args: unknown[]) => logger.debug("MCP SDK warning", { detail: args.map(String) }),
    },
  });
  const nodeHandler = toNodeHandler(handler, {
    onerror: (error) => logger.error("MCP adapter error", error),
  });
  const validateHost = hostHeaderValidation(allowedHosts);
  const validateOrigin = originValidation(allowedHosts);

  const listener = (req: IncomingMessage, res: ServerResponse): void => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;

    if (path === "/healthz") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      sendJson(res, 200, { status: "ok" });
      return;
    }

    if (path !== "/mcp") {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    if (!validateHost(req, res) || !validateOrigin(req, res)) {
      logger.warn("Rejected request by Host/Origin validation", {
        host: req.headers.host,
        origin: req.headers.origin,
      });
      return;
    }

    void nodeHandler(req, res);
  };

  return { listener, handler };
}

function parseAllowedHosts(value: string | undefined): string[] | undefined {
  const hosts = value
    ?.split(",")
    .map((host) => host.trim())
    .filter((host) => host.length > 0);
  return hosts && hosts.length > 0 ? hosts : undefined;
}

/**
 * Main function to start the MCP server
 */
export async function main(): Promise<HttpServer> {
  const logConfig = appConfig.get("logger");
  StructuredLogger.configureLogging(logConfig);

  const host = process.env.MCP_HOST || "127.0.0.1";
  const port = Number.parseInt(process.env.MCP_PORT || "8000", 10);
  const allowedHosts = parseAllowedHosts(process.env.MCP_ALLOWED_HOSTS);

  logger.info("Starting Notion MCP Server", { host, port });

  const { listener, handler } = createHttpApp(createControllers(), { allowedHosts });
  const httpServer = createHttpServer(listener);

  const shutdown = async (signal: string): Promise<void> => {
    logger.info("Shutting down", { signal });
    await handler.close();
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, host, () => resolve());
  });
  logger.info("Notion MCP Server started successfully", { host, port });
  return httpServer;
}
