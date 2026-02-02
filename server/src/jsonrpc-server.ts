/**
 * JSON-RPC Server with WebSocket support for Copilot SDK communication
 */

import { WebSocketServer, WebSocket } from "ws";
import { v4 as uuidv4 } from "uuid";
import { SessionManager, type EventCallback } from "./session-manager.js";
import type {
  JsonRpcRequest,
  JsonRpcResponse,
  JsonRpcNotification,
  CreateSessionParams,
  SendMessageParams,
  DestroySessionParams,
  ErrorCodes,
} from "./types.js";

const ERROR_CODES = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  SESSION_NOT_FOUND: -32000,
  SESSION_ERROR: -32001,
  COPILOT_ERROR: -32002,
} as const;

interface ClientConnection {
  ws: WebSocket;
  id: string;
  sessionSubscriptions: Map<string, () => void>; // sessionId -> unsubscribe function
}

export class JsonRpcServer {
  private wss: WebSocketServer | null = null;
  private sessionManager: SessionManager;
  private clients: Map<string, ClientConnection> = new Map();
  private port: number;

  constructor(port: number = 3001) {
    this.port = port;
    this.sessionManager = new SessionManager();
  }

  /**
   * Start the JSON-RPC WebSocket server
   */
  async start(): Promise<void> {
    // Start the session manager (initializes Copilot client)
    await this.sessionManager.start();

    // Create WebSocket server
    this.wss = new WebSocketServer({ port: this.port });

    this.wss.on("connection", (ws) => {
      const clientId = uuidv4();
      const client: ClientConnection = {
        ws,
        id: clientId,
        sessionSubscriptions: new Map(),
      };
      this.clients.set(clientId, client);

      console.log(`[Server] Client ${clientId} connected`);

      ws.on("message", async (data) => {
        await this.handleMessage(client, data.toString());
      });

      ws.on("close", () => {
        this.handleClientDisconnect(client);
      });

      ws.on("error", (error) => {
        console.error(`[Server] Client ${clientId} error:`, error);
        this.handleClientDisconnect(client);
      });
    });

    console.log(`[Server] JSON-RPC WebSocket server listening on port ${this.port}`);
  }

  /**
   * Stop the server
   */
  async stop(): Promise<void> {
    // Close all client connections
    for (const client of this.clients.values()) {
      client.ws.close();
    }
    this.clients.clear();

    // Close WebSocket server
    if (this.wss) {
      await new Promise<void>((resolve) => {
        this.wss!.close(() => resolve());
      });
      this.wss = null;
    }

    // Stop session manager
    await this.sessionManager.stop();

    console.log("[Server] Server stopped");
  }

  /**
   * Handle incoming WebSocket message
   */
  private async handleMessage(client: ClientConnection, data: string): Promise<void> {
    let request: JsonRpcRequest;
    let requestId: string | number | null = null;

    try {
      const parsed = JSON.parse(data) as Record<string, unknown>;
      requestId = (parsed.id as string | number) ?? null;
      request = parsed as unknown as JsonRpcRequest;
    } catch {
      this.sendError(client.ws, null, ERROR_CODES.PARSE_ERROR, "Parse error");
      return;
    }

    // Validate JSON-RPC request
    if (!this.isValidRequest(request)) {
      this.sendError(client.ws, requestId, ERROR_CODES.INVALID_REQUEST, "Invalid request");
      return;
    }

    try {
      const result = await this.handleMethod(client, request.method, request.params);
      this.sendResult(client.ws, request.id, result);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      const code = this.getErrorCode(error);
      this.sendError(client.ws, request.id, code, message);
    }
  }

  /**
   * Route method calls to appropriate handlers
   */
  private async handleMethod(
    client: ClientConnection,
    method: string,
    params: unknown
  ): Promise<unknown> {
    switch (method) {
      case "session.create":
        return this.handleCreateSession(client, params as CreateSessionParams);

      case "session.send":
        return this.handleSendMessage(params as SendMessageParams);

      case "session.sendAndWait":
        return this.handleSendMessageAndWait(params as SendMessageParams & { timeout?: number });

      case "session.destroy":
        return this.handleDestroySession(client, params as DestroySessionParams);

      case "session.list":
        return this.handleListSessions();

      case "session.subscribe":
        return this.handleSubscribe(client, params as { sessionId: string });

      case "session.unsubscribe":
        return this.handleUnsubscribe(client, params as { sessionId: string });

      case "session.abort":
        return this.handleAbortSession(params as { sessionId: string });

      case "ping":
        return { pong: true, timestamp: Date.now() };

      default:
        throw new MethodNotFoundError(`Method not found: ${method}`);
    }
  }

  /**
   * Handle session.create method
   */
  private async handleCreateSession(
    client: ClientConnection,
    params: CreateSessionParams
  ): Promise<unknown> {
    // Create event callback that sends notifications to this client
    const eventCallback: EventCallback = (notification) => {
      this.sendNotification(client.ws, "session.event", notification);
    };

    const result = await this.sessionManager.createSession(params, eventCallback);

    // Track the subscription
    const unsubscribe = this.sessionManager.registerEventCallback(result.sessionId, eventCallback);
    client.sessionSubscriptions.set(result.sessionId, unsubscribe);

    return result;
  }

  /**
   * Handle session.send method
   */
  private async handleSendMessage(params: SendMessageParams): Promise<unknown> {
    if (!params.sessionId) {
      throw new InvalidParamsError("sessionId is required");
    }
    if (!params.prompt) {
      throw new InvalidParamsError("prompt is required");
    }

    return this.sessionManager.sendMessage(params);
  }

  /**
   * Handle session.sendAndWait method
   */
  private async handleSendMessageAndWait(
    params: SendMessageParams & { timeout?: number }
  ): Promise<unknown> {
    if (!params.sessionId) {
      throw new InvalidParamsError("sessionId is required");
    }
    if (!params.prompt) {
      throw new InvalidParamsError("prompt is required");
    }

    return this.sessionManager.sendMessageAndWait(params, params.timeout);
  }

  /**
   * Handle session.destroy method
   */
  private async handleDestroySession(
    client: ClientConnection,
    params: DestroySessionParams
  ): Promise<unknown> {
    if (!params.sessionId) {
      throw new InvalidParamsError("sessionId is required");
    }

    // Clean up client's subscription
    const unsubscribe = client.sessionSubscriptions.get(params.sessionId);
    if (unsubscribe) {
      unsubscribe();
      client.sessionSubscriptions.delete(params.sessionId);
    }

    await this.sessionManager.destroySession(params.sessionId);
    return { success: true };
  }

  /**
   * Handle session.list method
   */
  private handleListSessions(): unknown {
    return { sessions: this.sessionManager.getSessions() };
  }

  /**
   * Handle session.subscribe method
   */
  private handleSubscribe(client: ClientConnection, params: { sessionId: string }): unknown {
    if (!params.sessionId) {
      throw new InvalidParamsError("sessionId is required");
    }

    if (client.sessionSubscriptions.has(params.sessionId)) {
      return { success: true, message: "Already subscribed" };
    }

    const eventCallback: EventCallback = (notification) => {
      this.sendNotification(client.ws, "session.event", notification);
    };

    const unsubscribe = this.sessionManager.registerEventCallback(params.sessionId, eventCallback);
    client.sessionSubscriptions.set(params.sessionId, unsubscribe);

    return { success: true };
  }

  /**
   * Handle session.unsubscribe method
   */
  private handleUnsubscribe(client: ClientConnection, params: { sessionId: string }): unknown {
    if (!params.sessionId) {
      throw new InvalidParamsError("sessionId is required");
    }

    const unsubscribe = client.sessionSubscriptions.get(params.sessionId);
    if (unsubscribe) {
      unsubscribe();
      client.sessionSubscriptions.delete(params.sessionId);
    }

    return { success: true };
  }

  /**
   * Handle session.abort method
   */
  private async handleAbortSession(params: { sessionId: string }): Promise<unknown> {
    if (!params.sessionId) {
      throw new InvalidParamsError("sessionId is required");
    }

    await this.sessionManager.abortSession(params.sessionId);
    return { success: true };
  }

  /**
   * Handle client disconnect
   */
  private handleClientDisconnect(client: ClientConnection): void {
    console.log(`[Server] Client ${client.id} disconnected`);

    // Clean up all subscriptions
    for (const unsubscribe of client.sessionSubscriptions.values()) {
      unsubscribe();
    }
    client.sessionSubscriptions.clear();

    this.clients.delete(client.id);
  }

  /**
   * Validate JSON-RPC request structure
   */
  private isValidRequest(request: unknown): request is JsonRpcRequest {
    if (!request || typeof request !== "object") return false;
    const req = request as Record<string, unknown>;
    return (
      req.jsonrpc === "2.0" &&
      typeof req.method === "string" &&
      (req.id === undefined || typeof req.id === "string" || typeof req.id === "number")
    );
  }

  /**
   * Send JSON-RPC result response
   */
  private sendResult(ws: WebSocket, id: string | number, result: unknown): void {
    const response: JsonRpcResponse = {
      jsonrpc: "2.0",
      result,
      id,
    };
    ws.send(JSON.stringify(response));
  }

  /**
   * Send JSON-RPC error response
   */
  private sendError(
    ws: WebSocket,
    id: string | number | null,
    code: number,
    message: string,
    data?: unknown
  ): void {
    const response: JsonRpcResponse = {
      jsonrpc: "2.0",
      error: { code, message, data },
      id,
    };
    ws.send(JSON.stringify(response));
  }

  /**
   * Send JSON-RPC notification (no id, no response expected)
   */
  private sendNotification(ws: WebSocket, method: string, params: unknown): void {
    const notification: JsonRpcNotification = {
      jsonrpc: "2.0",
      method,
      params,
    };
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(notification));
    }
  }

  /**
   * Get appropriate error code for an error
   */
  private getErrorCode(error: unknown): number {
    if (error instanceof MethodNotFoundError) return ERROR_CODES.METHOD_NOT_FOUND;
    if (error instanceof InvalidParamsError) return ERROR_CODES.INVALID_PARAMS;
    if (error instanceof SessionNotFoundError) return ERROR_CODES.SESSION_NOT_FOUND;
    if (error instanceof Error && error.message.includes("not found")) {
      return ERROR_CODES.SESSION_NOT_FOUND;
    }
    return ERROR_CODES.INTERNAL_ERROR;
  }
}

// Custom error classes
class MethodNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MethodNotFoundError";
  }
}

class InvalidParamsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidParamsError";
  }
}

class SessionNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionNotFoundError";
  }
}
