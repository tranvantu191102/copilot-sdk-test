"""
Copilot Server - Main entry point

A JSON-RPC WebSocket server that communicates with clients
and uses the Copilot SDK to interact with the Copilot CLI.
"""

import asyncio
import os
import signal
from typing import Optional

from jsonrpc_server import JsonRpcServer


async def main() -> None:
    port = int(os.environ.get("PORT", "3002"))
    server = JsonRpcServer(port)

    # Handle graceful shutdown
    shutdown_event = asyncio.Event()
    
    def signal_handler() -> None:
        print("\n[Main] Shutting down...")
        shutdown_event.set()

    # Set up signal handlers
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, signal_handler)
        except NotImplementedError:
            # Windows doesn't support add_signal_handler
            signal.signal(sig, lambda s, f: signal_handler())

    try:
        await server.start()
        print(f"[Main] Server started successfully on port {port}")
        print("[Main] Press Ctrl+C to stop")

        # Wait for shutdown signal
        await shutdown_event.wait()
    except Exception as e:
        print(f"[Main] Failed to start server: {e}")
        raise
    finally:
        await server.stop()


if __name__ == "__main__":
    asyncio.run(main())
