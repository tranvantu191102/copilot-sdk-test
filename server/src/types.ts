/**
 * Types for JSON-RPC communication between client and server
 */

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
  id: string | number;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  result?: unknown;
  error?: JsonRpcError;
  id: string | number | null;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

// Session management types
export interface CreateSessionParams {
  sessionId?: string;
  model?: string;
  streaming?: boolean;
  systemMessage?: {
    mode: "append";
    content?: string;
  } | {
    mode: "replace";
    content: string;
  };
}

export interface CreateSessionResult {
  sessionId: string;
  workspacePath?: string;
}

export interface SendMessageParams {
  sessionId: string;
  prompt: string;
  attachments?: Array<{
    type: "file" | "directory";
    path: string;
    displayName?: string;
  }>;
}

export interface SendMessageResult {
  messageId: string;
}

export interface DestroySessionParams {
  sessionId: string;
}

export interface GetSessionsResult {
  sessions: Array<{
    sessionId: string;
    isActive: boolean;
  }>;
}

// Event types for streaming
export interface SessionEventNotification {
  sessionId: string;
  event: {
    id: string;
    type: string;
    timestamp: string;
    data: unknown;
  };
}

// Error codes for JSON-RPC
export const ErrorCodes = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  SESSION_NOT_FOUND: -32000,
  SESSION_ERROR: -32001,
  COPILOT_ERROR: -32002,
} as const;
