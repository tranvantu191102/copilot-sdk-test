/**
 * Copilot Server - Main entry point
 *
 * A JSON-RPC WebSocket server that communicates with clients
 * and uses the Copilot SDK to interact with the Copilot CLI.
 */

import { JsonRpcServer } from "./jsonrpc-server.js";

const PORT = parseInt(process.env.PORT ?? "3001", 10);

async function main(): Promise<void> {
  const server = new JsonRpcServer(PORT);

  // Handle graceful shutdown
  const shutdown = async (signal: string) => {
    console.log(`\n[Main] Received ${signal}, shutting down...`);
    await server.stop();
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  try {
    await server.start();
    console.log(`[Main] Server started successfully on port ${PORT}`);
    console.log("[Main] Press Ctrl+C to stop");
  } catch (error) {
    console.error("[Main] Failed to start server:", error);
    process.exit(1);
  }
}

main();
