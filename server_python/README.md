# Copilot Server (Python)

A JSON-RPC WebSocket server that communicates with clients and uses the GitHub Copilot SDK (Python) to interact with the Copilot CLI.

## Prerequisites

- Python 3.10+
- GitHub Copilot CLI installed and authenticated (`copilot --version`)

## Installation

```bash
# Create virtual environment
python -m venv venv

# Activate virtual environment
# Windows:
venv\Scripts\activate
# Linux/macOS:
source venv/bin/activate

# Install dependencies
pip install websockets github-copilot-sdk
```

## Running the Server

```bash
python server.py
```

The server runs on port `3002` by default (to avoid conflict with Node.js server on 3001).
Set the `PORT` environment variable to change it:

```bash
PORT=3003 python server.py
```

## JSON-RPC API

Connect to the WebSocket server at `ws://localhost:3002` and send JSON-RPC 2.0 messages.

### Methods

#### `session.create`

Create a new Copilot session.

**Parameters:**
```json
{
  "sessionId": "optional-custom-id",
  "model": "gpt-4.1",
  "streaming": true,
  "systemMessage": {
    "mode": "append",
    "content": "Additional instructions"
  }
}
```

**Response:**
```json
{
  "sessionId": "generated-or-custom-id",
  "workspacePath": "/path/to/session/workspace"
}
```

#### `session.send`

Send a message to a session (non-blocking).

**Parameters:**
```json
{
  "sessionId": "session-id",
  "prompt": "Your message",
  "attachments": [
    { "type": "file", "path": "/path/to/file.py" }
  ]
}
```

**Response:**
```json
{
  "messageId": "message-id"
}
```

#### `session.sendAndWait`

Send a message and wait for the complete response.

**Parameters:**
```json
{
  "sessionId": "session-id",
  "prompt": "Your message",
  "timeout": 60.0
}
```

**Response:**
```json
{
  "content": "Assistant's response",
  "messageId": "message-id"
}
```

#### `session.destroy`

Destroy a session and free resources.

**Parameters:**
```json
{
  "sessionId": "session-id"
}
```

#### `session.list`

List all active sessions.

**Response:**
```json
{
  "sessions": [
    { "sessionId": "session-1", "isActive": true }
  ]
}
```

#### `session.subscribe`

Subscribe to events from a session.

**Parameters:**
```json
{
  "sessionId": "session-id"
}
```

#### `session.unsubscribe`

Unsubscribe from session events.

**Parameters:**
```json
{
  "sessionId": "session-id"
}
```

#### `session.abort`

Abort the current message processing in a session.

**Parameters:**
```json
{
  "sessionId": "session-id"
}
```

#### `ping`

Check server connectivity.

**Response:**
```json
{
  "pong": true,
  "timestamp": 1706889600.0
}
```

### Notifications

The server sends notifications for session events:

**Method:** `session.event`

**Params:**
```json
{
  "sessionId": "session-id",
  "event": {
    "id": "event-id",
    "type": "assistant.message_delta",
    "timestamp": "2026-02-02T12:00:00.000Z",
    "data": {
      "deltaContent": "streaming content..."
    }
  }
}
```

### Event Types

- `session.start` - Session started
- `session.idle` - Session is idle (processing complete)
- `session.error` - An error occurred
- `assistant.message` - Final assistant response
- `assistant.message_delta` - Streaming response chunk
- `tool.execution_start` - Tool execution started
- `tool.execution_end` - Tool execution completed

## Example Client Usage (Python)

```python
import asyncio
import json
import websockets

async def main():
    uri = "ws://localhost:3002"
    
    async with websockets.connect(uri) as ws:
        # Create a session
        await ws.send(json.dumps({
            "jsonrpc": "2.0",
            "method": "session.create",
            "params": {"model": "gpt-4.1", "streaming": True},
            "id": 1
        }))
        
        response = json.loads(await ws.recv())
        session_id = response["result"]["sessionId"]
        print(f"Session created: {session_id}")
        
        # Send a message
        await ws.send(json.dumps({
            "jsonrpc": "2.0",
            "method": "session.send",
            "params": {"sessionId": session_id, "prompt": "Hello!"},
            "id": 2
        }))
        
        # Listen for events
        while True:
            message = json.loads(await ws.recv())
            
            if "method" in message and message["method"] == "session.event":
                event = message["params"]["event"]
                if event["type"] == "assistant.message_delta":
                    print(event["data"].get("deltaContent", ""), end="", flush=True)
                elif event["type"] == "session.idle":
                    print("\n[Done]")
                    break

asyncio.run(main())
```

## Error Codes

| Code | Name | Description |
|------|------|-------------|
| -32700 | Parse Error | Invalid JSON |
| -32600 | Invalid Request | Invalid JSON-RPC request |
| -32601 | Method Not Found | Unknown method |
| -32602 | Invalid Params | Invalid method parameters |
| -32603 | Internal Error | Internal server error |
| -32000 | Session Not Found | Session ID not found |
| -32001 | Session Error | Error in session operation |
| -32002 | Copilot Error | Error from Copilot SDK |

## Differences from Node.js Server

- Default port: 3002 (vs 3001 for Node.js)
- Uses Python's `asyncio` and `websockets` library
- Uses `github-copilot-sdk` Python package
