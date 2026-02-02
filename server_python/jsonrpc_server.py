"""
JSON-RPC WebSocket Server for Copilot SDK communication
"""

import asyncio
import json
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

import websockets
from websockets.server import WebSocketServerProtocol

from session_manager import SessionManager, EventCallback, make_json_serializable
from rpc_types import (
    CreateSessionParams,
    SendMessageParams,
    DestroySessionParams,
    ErrorCodes,
    JsonRpcRequest,
    JsonRpcResponse,
    JsonRpcNotification,
    SessionEventNotification,
)

import logging

# Set up logging
logging.basicConfig(
    level=logging.DEBUG,
    format='%(asctime)s [%(levelname)s] %(message)s',
    datefmt='%H:%M:%S'
)
logger = logging.getLogger(__name__)


@dataclass
class ClientConnection:
    ws: WebSocketServerProtocol
    id: str
    session_subscriptions: dict[str, Callable[[], None]] = field(default_factory=dict)


class MethodNotFoundError(Exception):
    pass


class InvalidParamsError(Exception):
    pass


class SessionNotFoundError(Exception):
    pass


class JsonRpcServer:
    """JSON-RPC WebSocket server for Copilot SDK communication"""

    def __init__(self, port: int = 3001):
        self._port = port
        self._session_manager = SessionManager()
        self._clients: dict[str, ClientConnection] = {}
        self._server: Optional[websockets.WebSocketServer] = None

    async def start(self) -> None:
        """Start the JSON-RPC WebSocket server"""
        # Start the session manager (initializes Copilot client)
        await self._session_manager.start()

        # Create WebSocket server
        self._server = await websockets.serve(
            self._handle_connection,
            "0.0.0.0",
            self._port,
        )

        logger.info(f"JSON-RPC WebSocket server listening on port {self._port}")

    async def stop(self) -> None:
        """Stop the server"""
        # Close all client connections
        for client in list(self._clients.values()):
            await client.ws.close()
        self._clients.clear()

        # Close WebSocket server
        if self._server:
            self._server.close()
            await self._server.wait_closed()
            self._server = None

        # Stop session manager
        await self._session_manager.stop()

        logger.info("Server stopped")

    async def _handle_connection(self, ws: WebSocketServerProtocol) -> None:
        """Handle a new WebSocket connection"""
        client_id = str(uuid.uuid4())
        client = ClientConnection(ws=ws, id=client_id)
        self._clients[client_id] = client

        logger.info(f"Client {client_id} connected")

        try:
            async for message in ws:
                logger.debug(f"Received raw message: {message}")
                await self._handle_message(client, str(message))
        except websockets.exceptions.ConnectionClosed:
            pass
        finally:
            await self._handle_client_disconnect(client)

    async def _handle_message(self, client: ClientConnection, data: str) -> None:
        """Handle incoming WebSocket message"""
        request_id: Optional[int | str] = None

        try:
            parsed = json.loads(data)
            request_id = parsed.get("id")
        except json.JSONDecodeError:
            await self._send_error(client.ws, None, ErrorCodes.PARSE_ERROR, "Parse error")
            return

        # Validate JSON-RPC request
        if not self._is_valid_request(parsed):
            await self._send_error(
                client.ws, request_id, ErrorCodes.INVALID_REQUEST, "Invalid request"
            )
            return

        request: JsonRpcRequest = parsed

        try:
            logger.debug(f"Handling method: {request['method']} with params: {request.get('params')}")
            result = await self._handle_method(client, request["method"], request.get("params"))
            logger.debug(f"Method result (before serialization): {result}")
            await self._send_result(client.ws, request["id"], result)
        except Exception as e:
            message = str(e)
            code = self._get_error_code(e)
            await self._send_error(client.ws, request["id"], code, message)

    async def _handle_method(
        self,
        client: ClientConnection,
        method: str,
        params: Optional[dict[str, Any]],
    ) -> Any:
        """Route method calls to appropriate handlers"""
        params = params or {}

        if method == "session.create":
            return await self._handle_create_session(client, params)
        elif method == "session.send":
            return await self._handle_send_message(params)
        elif method == "session.sendAndWait":
            return await self._handle_send_message_and_wait(params)
        elif method == "session.destroy":
            return await self._handle_destroy_session(client, params)
        elif method == "session.list":
            return self._handle_list_sessions()
        elif method == "session.subscribe":
            return self._handle_subscribe(client, params)
        elif method == "session.unsubscribe":
            return self._handle_unsubscribe(client, params)
        elif method == "session.abort":
            return await self._handle_abort_session(params)
        elif method == "ping":
            return {"pong": True, "timestamp": asyncio.get_event_loop().time()}
        else:
            raise MethodNotFoundError(f"Method not found: {method}")

    async def _handle_create_session(
        self,
        client: ClientConnection,
        params: dict[str, Any],
    ) -> dict[str, Any]:
        """Handle session.create method"""
        # Create event callback that sends notifications to this client
        def event_callback(notification: SessionEventNotification) -> None:
            asyncio.create_task(
                self._send_notification(client.ws, "session.event", notification)
            )

        result = await self._session_manager.create_session(
            CreateSessionParams(**params),
            event_callback,
        )

        # Track the subscription
        unsubscribe = self._session_manager.register_event_callback(
            result["sessionId"], event_callback
        )
        client.session_subscriptions[result["sessionId"]] = unsubscribe

        return dict(result)

    async def _handle_send_message(self, params: dict[str, Any]) -> dict[str, Any]:
        """Handle session.send method"""
        if "sessionId" not in params:
            raise InvalidParamsError("sessionId is required")
        if "prompt" not in params:
            raise InvalidParamsError("prompt is required")

        result = await self._session_manager.send_message(SendMessageParams(**params))
        return dict(result)

    async def _handle_send_message_and_wait(self, params: dict[str, Any]) -> dict[str, Any]:
        """Handle session.sendAndWait method"""
        if "sessionId" not in params:
            raise InvalidParamsError("sessionId is required")
        if "prompt" not in params:
            raise InvalidParamsError("prompt is required")

        return await self._session_manager.send_message_and_wait(SendMessageParams(**params))

    async def _handle_destroy_session(
        self,
        client: ClientConnection,
        params: dict[str, Any],
    ) -> dict[str, Any]:
        """Handle session.destroy method"""
        session_id = params.get("sessionId")
        if not session_id:
            raise InvalidParamsError("sessionId is required")

        # Clean up client's subscription
        unsubscribe = client.session_subscriptions.pop(session_id, None)
        if unsubscribe:
            unsubscribe()

        await self._session_manager.destroy_session(session_id)
        return {"success": True}

    def _handle_list_sessions(self) -> dict[str, Any]:
        """Handle session.list method"""
        return {"sessions": self._session_manager.get_sessions()}

    def _handle_subscribe(
        self,
        client: ClientConnection,
        params: dict[str, Any],
    ) -> dict[str, Any]:
        """Handle session.subscribe method"""
        session_id = params.get("sessionId")
        if not session_id:
            raise InvalidParamsError("sessionId is required")

        if session_id in client.session_subscriptions:
            return {"success": True, "message": "Already subscribed"}

        def event_callback(notification: SessionEventNotification) -> None:
            asyncio.create_task(
                self._send_notification(client.ws, "session.event", notification)
            )

        unsubscribe = self._session_manager.register_event_callback(session_id, event_callback)
        client.session_subscriptions[session_id] = unsubscribe

        return {"success": True}

    def _handle_unsubscribe(
        self,
        client: ClientConnection,
        params: dict[str, Any],
    ) -> dict[str, Any]:
        """Handle session.unsubscribe method"""
        session_id = params.get("sessionId")
        if not session_id:
            raise InvalidParamsError("sessionId is required")

        unsubscribe = client.session_subscriptions.pop(session_id, None)
        if unsubscribe:
            unsubscribe()

        return {"success": True}

    async def _handle_abort_session(self, params: dict[str, Any]) -> dict[str, Any]:
        """Handle session.abort method"""
        session_id = params.get("sessionId")
        if not session_id:
            raise InvalidParamsError("sessionId is required")

        await self._session_manager.abort_session(session_id)
        return {"success": True}

    async def _handle_client_disconnect(self, client: ClientConnection) -> None:
        """Handle client disconnect"""
        logger.info(f"Client {client.id} disconnected")

        # Clean up all subscriptions
        for unsubscribe in client.session_subscriptions.values():
            unsubscribe()
        client.session_subscriptions.clear()

        self._clients.pop(client.id, None)

    def _is_valid_request(self, request: Any) -> bool:
        """Validate JSON-RPC request structure"""
        if not isinstance(request, dict):
            return False
        return (
            request.get("jsonrpc") == "2.0"
            and isinstance(request.get("method"), str)
            and (
                request.get("id") is None
                or isinstance(request.get("id"), (str, int))
            )
        )

    async def _send_result(
        self,
        ws: WebSocketServerProtocol,
        id: int | str,
        result: Any,
    ) -> None:
        """Send JSON-RPC result response"""
        # Ensure result is JSON serializable
        serializable_result = make_json_serializable(result)
        response: JsonRpcResponse = {
            "jsonrpc": "2.0",
            "result": serializable_result,
            "id": id,
        }
        json_response = json.dumps(response)
        logger.debug(f"Sending result: {json_response}")
        await ws.send(json_response)

    async def _send_error(
        self,
        ws: WebSocketServerProtocol,
        id: Optional[int | str],
        code: int,
        message: str,
        data: Any = None,
    ) -> None:
        """Send JSON-RPC error response"""
        response: JsonRpcResponse = {
            "jsonrpc": "2.0",
            "error": {"code": code, "message": message},
            "id": id,
        }
        if data is not None:
            response["error"]["data"] = data
        await ws.send(json.dumps(response))

    async def _send_notification(
        self,
        ws: WebSocketServerProtocol,
        method: str,
        params: Any,
    ) -> None:
        """Send JSON-RPC notification"""
        notification: JsonRpcNotification = {
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        }
        try:
            json_notification = json.dumps(notification)
            logger.debug(f"Sending notification: {json_notification[:200]}...")
            await ws.send(json_notification)
        except websockets.exceptions.ConnectionClosed:
            logger.warning("Connection closed while sending notification")

    def _get_error_code(self, error: Exception) -> int:
        """Get appropriate error code for an error"""
        if isinstance(error, MethodNotFoundError):
            return ErrorCodes.METHOD_NOT_FOUND
        if isinstance(error, InvalidParamsError):
            return ErrorCodes.INVALID_PARAMS
        if isinstance(error, (SessionNotFoundError, KeyError)):
            return ErrorCodes.SESSION_NOT_FOUND
        return ErrorCodes.INTERNAL_ERROR
