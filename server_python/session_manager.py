"""
Session Manager - Manages Copilot sessions and handles communication with the SDK
"""

import asyncio
import logging
import os
from dataclasses import dataclass, field, asdict, is_dataclass
from enum import Enum
from typing import Any, Callable, Optional
from uuid import UUID

from copilot import CopilotClient
from copilot.session import CopilotSession
from copilot.generated.session_events import SessionEvent

# Set up logging
logger = logging.getLogger(__name__)


def snake_to_camel(name: str) -> str:
    """Convert snake_case to camelCase"""
    components = name.split('_')
    return components[0] + ''.join(x.title() for x in components[1:])


def make_json_serializable(obj: Any, convert_keys: bool = True) -> Any:
    """Convert an object to a JSON-serializable format with camelCase keys"""
    if obj is None:
        return None
    if isinstance(obj, (str, int, float, bool)):
        return obj
    if isinstance(obj, UUID):
        return str(obj)
    if isinstance(obj, Enum):
        return obj.value
    if isinstance(obj, dict):
        if convert_keys:
            return {snake_to_camel(k): make_json_serializable(v, convert_keys) for k, v in obj.items()}
        return {k: make_json_serializable(v, convert_keys) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [make_json_serializable(item, convert_keys) for item in obj]
    if is_dataclass(obj) and not isinstance(obj, type):
        return make_json_serializable(asdict(obj), convert_keys)
    if hasattr(obj, "__dict__"):
        return make_json_serializable(obj.__dict__, convert_keys)
    # Fallback: convert to string
    return str(obj)

from rpc_types import (
    CreateSessionParams,
    CreateSessionResult,
    SendMessageParams,
    SendMessageResult,
    SessionEventNotification,
    SessionInfo,
)

EventCallback = Callable[[SessionEventNotification], None]


@dataclass
class ManagedSession:
    session: CopilotSession
    event_callbacks: set[EventCallback] = field(default_factory=set)
    unsubscribe: Optional[Callable[[], None]] = None


class SessionManager:
    """Manages Copilot sessions and event forwarding"""

    def __init__(self):
        self._client: Optional[CopilotClient] = None
        self._sessions: dict[str, ManagedSession] = {}
        self._is_started = False

    async def start(self) -> None:
        """Initialize the Copilot client"""
        if self._is_started:
            return

        # Find the Copilot CLI path
        # Check environment variable first, then common locations
        cli_path = os.environ.get("COPILOT_CLI_PATH")
        
        if not cli_path:
            # Try VS Code's Copilot Chat extension location (Windows)
            vscode_cli_path = os.path.expandvars(
                r"%APPDATA%\Code\User\globalStorage\github.copilot-chat\copilotCli\copilot.bat"
            )
            if os.path.exists(vscode_cli_path):
                cli_path = vscode_cli_path
        
        if not cli_path:
            # Fallback to PATH
            cli_path = "copilot"

        self._client = CopilotClient({
            "cli_path": cli_path,
            "auto_start": True,
            "auto_restart": True,
            "log_level": "info",
        })

        await self._client.start()
        self._is_started = True
        logger.info("Copilot client started")

    async def stop(self) -> None:
        """Stop the Copilot client and clean up all sessions"""
        if not self._is_started or not self._client:
            return

        # Destroy all sessions
        for session_id, managed in list(self._sessions.items()):
            try:
                if managed.unsubscribe:
                    managed.unsubscribe()
                await managed.session.destroy()
                logger.info(f"Session {session_id} destroyed")
            except Exception as e:
                logger.error(f"Error destroying session {session_id}: {e}")

        self._sessions.clear()

        # Stop the client
        await self._client.stop()
        self._client = None
        self._is_started = False
        logger.info("Copilot client stopped")

    async def create_session(
        self,
        params: CreateSessionParams,
        event_callback: Optional[EventCallback] = None,
    ) -> CreateSessionResult:
        """Create a new Copilot session"""
        if not self._client:
            raise RuntimeError("Copilot client not started")

        config: dict[str, Any] = {
            "model": params.get("model", "gpt-4.1"),
            "streaming": params.get("streaming", True),
        }
        
        if "sessionId" in params:
            config["session_id"] = params["sessionId"]
        if "systemMessage" in params:
            config["system_message"] = params["systemMessage"]

        session = await self._client.create_session(config)

        managed = ManagedSession(session=session)
        
        if event_callback:
            managed.event_callbacks.add(event_callback)

        # Set up event forwarding
        def on_event(event: SessionEvent) -> None:
            # Convert event type to string (it's an Enum)
            event_type = event.type.value if isinstance(event.type, Enum) else str(event.type)
            
            logger.debug(f"Session event received: type={event_type}, id={event.id}")
            
            # Log full event data for message_delta events
            if event_type == "assistant.message_delta":
                logger.info(f"Delta event data: {event.data}")
            
            notification: SessionEventNotification = {
                "sessionId": str(session.session_id),
                "event": {
                    "id": str(event.id),
                    "type": event_type,
                    "timestamp": str(event.timestamp),
                    "data": make_json_serializable(event.data),
                },
            }
            
            for callback in list(managed.event_callbacks):
                try:
                    callback(notification)
                except Exception as e:
                    logger.error(f"Error in event callback: {e}")

        managed.unsubscribe = session.on(on_event)
        # Store session with string key for consistent lookup
        session_id_str = str(session.session_id)
        self._sessions[session_id_str] = managed
        
        logger.info(f"Session {session_id_str} created")

        return {
            "sessionId": str(session.session_id),  # Ensure it's a string
            "workspacePath": session.workspace_path,
        }

    async def send_message(self, params: SendMessageParams) -> SendMessageResult:
        """Send a message to a session"""
        session_id = params["sessionId"]
        logger.debug(f"Looking up session: {session_id}, available sessions: {list(self._sessions.keys())}")
        managed = self._sessions.get(session_id)
        if not managed:
            raise KeyError(f"Session {session_id} not found")

        message_id = await managed.session.send({
            "prompt": params["prompt"],
            "attachments": params.get("attachments"),
        })

        return {"messageId": str(message_id)}

    async def send_message_and_wait(
        self,
        params: SendMessageParams,
    ) -> dict[str, Any]:
        """Send a message and wait for response"""
        managed = self._sessions.get(params["sessionId"])
        if not managed:
            raise KeyError(f"Session {params['sessionId']} not found")

        timeout = params.get("timeout")
        response = await managed.session.send_and_wait(
            {
                "prompt": params["prompt"],
                "attachments": params.get("attachments"),
            },
            timeout=timeout,
        )

        return {
            "content": response.data.content if response and hasattr(response.data, "content") else None,
            "messageId": response.id if response else "",
        }

    async def destroy_session(self, session_id: str) -> None:
        """Destroy a session"""
        managed = self._sessions.get(session_id)
        if not managed:
            raise KeyError(f"Session {session_id} not found")

        if managed.unsubscribe:
            managed.unsubscribe()
        
        await managed.session.destroy()
        del self._sessions[session_id]
        print(f"[SessionManager] Session {session_id} destroyed")

    def get_sessions(self) -> list[SessionInfo]:
        """Get all active sessions"""
        return [
            {"sessionId": session_id, "isActive": True}
            for session_id in self._sessions
        ]

    def register_event_callback(
        self, session_id: str, callback: EventCallback
    ) -> Callable[[], None]:
        """Register an event callback for a session"""
        managed = self._sessions.get(session_id)
        if not managed:
            raise KeyError(f"Session {session_id} not found")

        managed.event_callbacks.add(callback)

        def unsubscribe():
            managed.event_callbacks.discard(callback)

        return unsubscribe

    def has_session(self, session_id: str) -> bool:
        """Check if a session exists"""
        return session_id in self._sessions

    async def abort_session(self, session_id: str) -> None:
        """Abort current message processing in a session"""
        managed = self._sessions.get(session_id)
        if not managed:
            raise KeyError(f"Session {session_id} not found")

        await managed.session.abort()
        print(f"[SessionManager] Session {session_id} aborted")
