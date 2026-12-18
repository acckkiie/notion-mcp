import { main } from "./server.js";

/**
 * Entry point for the Notion MCP server (Streamable HTTP)
 * Graceful shutdown (SIGINT / SIGTERM) is handled in main().
 */
main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
