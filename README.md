# Copilot Chat (Streaming JSON-RPC)

A simple single-page AI chat UI inspired by Google Chat. The client streams assistant responses token-by-token via JSON-RPC over WebSocket. The server proxies requests to the GitHub Copilot SDK.

## High-level Architecture (Text Diagram)

```
Client (React + Tailwind)
  → WebSocket connection to ws://localhost:3001
    → Server (Node + TypeScript + JSON-RPC)
      → GitHub Copilot SDK (streaming)
    ← JSON-RPC notifications with streaming chunks
  ← UI merges chunks into last assistant message
```

## Folder Structure

```
├── client/                    # React frontend
│   └── src/
│       ├── components/chat/   # ChatPage, MessageList, MessageBubble, ChatInput
│       ├── components/ui/     # button, textarea (shadcn-style)
│       └── lib/utils.ts       # cn helper
├── server/                    # Node.js backend (port 3001)
│   └── src/
│       ├── index.ts           # Entry point
│       ├── jsonrpc-server.ts  # WebSocket JSON-RPC server
│       ├── session-manager.ts # Copilot SDK session management
│       └── types.ts           # TypeScript types
├── server_python/             # Python backend (port 3002)
│   ├── server.py              # Entry point
│   ├── jsonrpc_server.py      # WebSocket JSON-RPC server
│   ├── session_manager.py     # Copilot SDK session management
│   └── rpc_types.py           # Type definitions
├── copilot_sdk/               # Copilot SDK reference docs (Node.js)
└── copilot_sdk_python/        # Copilot SDK reference docs (Python)
```

## Quick Start

### Prerequisites

- Node.js 18+ (for Node.js server)
- Python 3.10+ (for Python server)
- GitHub Copilot CLI installed and authenticated (`copilot --version`)

### Server (Node.js)

```bash
cd server
npm install
npm run dev
```

Server runs on `ws://localhost:3001`

### Server (Python)

```bash
cd server_python
pip install -r requirements.txt
python server.py
```

Server runs on `ws://localhost:3002`

### Client

```bash
cd client
npm install
npm run dev
```

Client runs on `http://localhost:5173`

## JSON-RPC Format (WebSocket)

### Create Session

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "session.create",
  "params": { "model": "gpt-4.1", "streaming": true }
}
```

### Send Message

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "session.send",
  "params": { "sessionId": "abc123", "prompt": "Hello!" }
}
```

### Streaming Event Notification

```json
{
  "jsonrpc": "2.0",
  "method": "session.event",
  "params": {
    "sessionId": "abc123",
    "event": {
      "type": "assistant.message_delta",
      "data": { "deltaContent": "Hello" }
    }
  }
}
```

## Streaming Lifecycle

1. Client connects to WebSocket server at `ws://localhost:3001`
2. Client creates a session via `session.create` method
3. Client sends messages via `session.send` method
4. Server streams `session.event` notifications with `assistant.message_delta` events
5. When processing completes, server sends `session.idle` event
6. Client can destroy session via `session.destroy` when done

## Server API Reference

See [server/README.md](server/README.md) for complete JSON-RPC API documentation.

## GitHub Copilot SDK Usage

The server uses the `@github/copilot-sdk` package to communicate with the Copilot CLI. The SDK manages:

- Session lifecycle (create, destroy, resume)
- Message sending with streaming support
- Event handling for responses and tool executions

To authenticate, ensure the Copilot CLI is installed and authenticated:

```bash
copilot --version
copilot auth login
```
