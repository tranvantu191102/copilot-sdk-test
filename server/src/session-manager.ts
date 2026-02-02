/**
 * Session Manager - Manages Copilot sessions and handles communication with the SDK
 */

import { CopilotClient, CopilotSession, type SessionEvent } from "@github/copilot-sdk";
import type {
  CreateSessionParams,
  CreateSessionResult,
  SendMessageParams,
  SendMessageResult,
  SessionEventNotification,
} from "./types.js";

export type EventCallback = (notification: SessionEventNotification) => void;

interface ManagedSession {
  session: CopilotSession;
  eventCallbacks: Set<EventCallback>;
}

export class SessionManager {
  private client: CopilotClient | null = null;
  private sessions: Map<string, ManagedSession> = new Map();
  private isStarted = false;

  /**
   * Initialize the Copilot client
   */
  async start(): Promise<void> {
    if (this.isStarted) {
      return;
    }

    this.client = new CopilotClient({
      autoStart: true,
      autoRestart: true,
      logLevel: "info",
    });

    await this.client.start();
    this.isStarted = true;
    console.log("[SessionManager] Copilot client started");
  }

  /**
   * Stop the Copilot client and clean up all sessions
   */
  async stop(): Promise<void> {
    if (!this.isStarted || !this.client) {
      return;
    }

    // Destroy all sessions
    for (const [sessionId, managed] of this.sessions) {
      try {
        await managed.session.destroy();
        console.log(`[SessionManager] Session ${sessionId} destroyed`);
      } catch (error) {
        console.error(`[SessionManager] Error destroying session ${sessionId}:`, error);
      }
    }
    this.sessions.clear();

    // Stop the client
    await this.client.stop();
    this.client = null;
    this.isStarted = false;
    console.log("[SessionManager] Copilot client stopped");
  }

  /**
   * Create a new Copilot session
   */
  async createSession(
    params: CreateSessionParams,
    eventCallback?: EventCallback
  ): Promise<CreateSessionResult> {
    if (!this.client) {
      throw new Error("Copilot client not started");
    }

    const session = await this.client.createSession({
      sessionId: params.sessionId,
      model: params.model ?? "gpt-4.1",
      streaming: params.streaming ?? true,
      systemMessage: params.systemMessage,
    });

    const managedSession: ManagedSession = {
      session,
      eventCallbacks: new Set(),
    };

    if (eventCallback) {
      managedSession.eventCallbacks.add(eventCallback);
    }

    // Set up event forwarding
    session.on((event: SessionEvent) => {
      const notification: SessionEventNotification = {
        sessionId: session.sessionId,
        event: {
          id: event.id,
          type: event.type,
          timestamp: event.timestamp,
          data: event.data,
        },
      };

      // Forward to all registered callbacks
      for (const callback of managedSession.eventCallbacks) {
        try {
          callback(notification);
        } catch (error) {
          console.error("[SessionManager] Error in event callback:", error);
        }
      }
    });

    this.sessions.set(session.sessionId, managedSession);
    console.log(`[SessionManager] Session ${session.sessionId} created`);

    return {
      sessionId: session.sessionId,
      workspacePath: session.workspacePath,
    };
  }

  /**
   * Send a message to a session
   */
  async sendMessage(params: SendMessageParams): Promise<SendMessageResult> {
    const managed = this.sessions.get(params.sessionId);
    if (!managed) {
      throw new Error(`Session ${params.sessionId} not found`);
    }

    const messageId = await managed.session.send({
      prompt: params.prompt,
      attachments: params.attachments,
    });

    return { messageId };
  }

  /**
   * Send a message and wait for response
   */
  async sendMessageAndWait(
    params: SendMessageParams,
    timeout?: number
  ): Promise<{ content: string | null; messageId: string }> {
    const managed = this.sessions.get(params.sessionId);
    if (!managed) {
      throw new Error(`Session ${params.sessionId} not found`);
    }

    const response = await managed.session.sendAndWait(
      {
        prompt: params.prompt,
        attachments: params.attachments,
      },
      timeout
    );

    return {
      content: response?.data?.content ?? null,
      messageId: response?.id ?? "",
    };
  }

  /**
   * Destroy a session
   */
  async destroySession(sessionId: string): Promise<void> {
    const managed = this.sessions.get(sessionId);
    if (!managed) {
      throw new Error(`Session ${sessionId} not found`);
    }

    await managed.session.destroy();
    this.sessions.delete(sessionId);
    console.log(`[SessionManager] Session ${sessionId} destroyed`);
  }

  /**
   * Get all active sessions
   */
  getSessions(): Array<{ sessionId: string; isActive: boolean }> {
    return Array.from(this.sessions.entries()).map(([sessionId]) => ({
      sessionId,
      isActive: true,
    }));
  }

  /**
   * Register an event callback for a session
   */
  registerEventCallback(sessionId: string, callback: EventCallback): () => void {
    const managed = this.sessions.get(sessionId);
    if (!managed) {
      throw new Error(`Session ${sessionId} not found`);
    }

    managed.eventCallbacks.add(callback);

    // Return unsubscribe function
    return () => {
      managed.eventCallbacks.delete(callback);
    };
  }

  /**
   * Check if a session exists
   */
  hasSession(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  /**
   * Abort current message processing in a session
   */
  async abortSession(sessionId: string): Promise<void> {
    const managed = this.sessions.get(sessionId);
    if (!managed) {
      throw new Error(`Session ${sessionId} not found`);
    }

    await managed.session.abort();
    console.log(`[SessionManager] Session ${sessionId} aborted`);
  }
}
