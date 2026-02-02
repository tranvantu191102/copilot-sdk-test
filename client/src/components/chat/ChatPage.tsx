import { useState, useEffect, useRef, useCallback } from "react";
import ChatInput from "./ChatInput";
import MessageList from "./MessageList";
import type { ChatMessage } from "./types";

const createId = () => crypto.randomUUID();

// JSON-RPC types
interface JsonRpcRequest {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
  id: number;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  result?: unknown;
  error?: { code: number; message: string };
  id: number | null;
}

interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

interface SessionEventParams {
  sessionId: string;
  event: {
    id: string;
    type: string;
    timestamp: string;
    data: Record<string, unknown>;
  };
}

export default function ChatPage() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const requestIdRef = useRef(1);
  const pendingRequestsRef = useRef<
    Map<
      number,
      {
        resolve: (result: unknown) => void;
        reject: (error: Error) => void;
      }
    >
  >(new Map());
  const currentAssistantIdRef = useRef<string | null>(null);

  // Send JSON-RPC request and wait for response
  const sendRequest = useCallback(
    (method: string, params?: unknown): Promise<unknown> => {
      return new Promise((resolve, reject) => {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          reject(new Error("WebSocket not connected"));
          return;
        }

        const id = requestIdRef.current++;
        const request: JsonRpcRequest = {
          jsonrpc: "2.0",
          method,
          params,
          id,
        };

        pendingRequestsRef.current.set(id, { resolve, reject });
        wsRef.current.send(JSON.stringify(request));
      });
    },
    [],
  );

  // Handle incoming WebSocket messages
  const handleMessage = useCallback((data: string) => {
    const message = JSON.parse(data) as JsonRpcResponse | JsonRpcNotification;

    // Check if it's a response (has id) or notification (no id)
    if ("id" in message && message.id !== null) {
      const pending = pendingRequestsRef.current.get(message.id);
      if (pending) {
        pendingRequestsRef.current.delete(message.id);
        if (message.error) {
          pending.reject(new Error(message.error.message));
        } else {
          pending.resolve(message.result);
        }
      }
    } else if ("method" in message) {
      // Handle notification
      if (message.method === "session.event") {
        const params = message.params as SessionEventParams;
        handleSessionEvent(params);
      }
    }
  }, []);

  // Handle session events (streaming, completion, etc.)
  const handleSessionEvent = useCallback((params: SessionEventParams) => {
    const { event } = params;

    switch (event.type) {
      case "assistant.message_delta": {
        const deltaContent = event.data.deltaContent as string;
        if (deltaContent && currentAssistantIdRef.current) {
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === currentAssistantIdRef.current
                ? { ...msg, content: msg.content + deltaContent }
                : msg,
            ),
          );
        }
        break;
      }
      case "assistant.message": {
        // Final message - could use this to replace content if needed
        break;
      }
      case "session.idle": {
        if (currentAssistantIdRef.current) {
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === currentAssistantIdRef.current
                ? { ...msg, streaming: false }
                : msg,
            ),
          );
          currentAssistantIdRef.current = null;
        }
        setIsStreaming(false);
        break;
      }
      case "session.error": {
        const errorMessage = event.data.message as string;
        if (currentAssistantIdRef.current) {
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === currentAssistantIdRef.current
                ? {
                    ...msg,
                    content: `Error: ${errorMessage}`,
                    streaming: false,
                  }
                : msg,
            ),
          );
          currentAssistantIdRef.current = null;
        }
        setIsStreaming(false);
        break;
      }
    }
  }, []);

  // Connect to WebSocket server
  useEffect(() => {
    const ws = new WebSocket("ws://localhost:3002");
    wsRef.current = ws;

    ws.onopen = async () => {
      console.log("WebSocket connected");
      setIsConnected(true);

      // Create a session
      try {
        const result = (await sendRequest("session.create", {
          model: "gpt-4.1",
          streaming: true,
        })) as { sessionId: string };
        setSessionId(result.sessionId);
        console.log("Session created:", result.sessionId);
      } catch (error) {
        console.error("Failed to create session:", error);
      }
    };

    ws.onmessage = (event) => {
      handleMessage(event.data);
    };

    ws.onclose = () => {
      console.log("WebSocket disconnected");
      setIsConnected(false);
      setSessionId(null);
    };

    ws.onerror = (error) => {
      console.error("WebSocket error:", error);
    };

    return () => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.close();
      }
    };
  }, [sendRequest, handleMessage]);

  const sendMessage = async (content: string) => {
    if (!sessionId) {
      console.error("No active session");
      return;
    }

    const userMessage: ChatMessage = {
      id: createId(),
      role: "user",
      content,
    };
    const assistantMessage: ChatMessage = {
      id: createId(),
      role: "assistant",
      content: "",
      streaming: true,
    };

    currentAssistantIdRef.current = assistantMessage.id;
    setMessages((prev) => [...prev, userMessage, assistantMessage]);
    setIsStreaming(true);

    try {
      await sendRequest("session.send", {
        sessionId,
        prompt: content,
      });
    } catch (error) {
      console.error("Failed to send message:", error);
      setMessages((prev) =>
        prev.map((msg) =>
          msg.id === assistantMessage.id
            ? {
                ...msg,
                content:
                  "Sorry, something went wrong while sending the message.",
                streaming: false,
              }
            : msg,
        ),
      );
      currentAssistantIdRef.current = null;
      setIsStreaming(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-5xl flex-col">
      <header className="flex items-center justify-between border-b border-border bg-white px-6 py-4 shadow-subtle">
        <div>
          <p className="text-xs uppercase tracking-widest text-slate-400">
            Copilot
          </p>
          <h1 className="text-lg font-semibold text-slate-900">Chat</h1>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <span
            className={`h-2 w-2 rounded-full ${
              isConnected ? "bg-green-400" : "bg-red-400"
            }`}
          />
          {!isConnected ? "Disconnected" : isStreaming ? "Streaming" : "Ready"}
        </div>
      </header>

      <MessageList messages={messages} />

      <div className="border-t border-border bg-base px-6 py-5">
        <ChatInput
          onSend={sendMessage}
          disabled={isStreaming || !isConnected}
        />
      </div>
    </div>
  );
}
