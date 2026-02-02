# Copilot Server

A JSON-RPC WebSocket server that communicates with clients and uses the GitHub Copilot SDK to interact with the Copilot CLI.

## Prerequisites

- Node.js 18+
- GitHub Copilot CLI installed and authenticated (`copilot --version`)

## Installation

```bash
npm install
```

## Running the Server

### Development Mode (with auto-reload)

```bash
npm run dev
```

### Production Mode

```bash
npm start
```

The server runs on port `3001` by default. Set the `PORT` environment variable to change it.

## JSON-RPC API

Connect to the WebSocket server at `ws://localhost:3001` and send JSON-RPC 2.0 messages.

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
    { "type": "file", "path": "/path/to/file.ts" }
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
  "timeout": 60000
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
  "timestamp": 1706889600000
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

## Example Client Usage (JavaScript)

```javascript
const ws = new WebSocket('ws://localhost:3001');

ws.onopen = () => {
  // Create a session
  ws.send(JSON.stringify({
    jsonrpc: '2.0',
    method: 'session.create',
    params: { model: 'gpt-4.1', streaming: true },
    id: 1
  }));
};

ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  
  if (message.id) {
    // This is a response to our request
    console.log('Response:', message.result);
    
    if (message.result?.sessionId) {
      // Send a message to the session
      ws.send(JSON.stringify({
        jsonrpc: '2.0',
        method: 'session.send',
        params: {
          sessionId: message.result.sessionId,
          prompt: 'Hello, Copilot!'
        },
        id: 2
      }));
    }
  } else if (message.method === 'session.event') {
    // This is a notification
    const { event } = message.params;
    if (event.type === 'assistant.message_delta') {
      process.stdout.write(event.data.deltaContent);
    } else if (event.type === 'assistant.message') {
      console.log('\nComplete:', event.data.content);
    }
  }
};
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
