"""
Type definitions for JSON-RPC communication
"""

from dataclasses import dataclass, field
from typing import Any, Literal, TypedDict

from typing_extensions import NotRequired


class JsonRpcRequest(TypedDict):
    jsonrpc: Literal["2.0"]
    method: str
    params: NotRequired[dict[str, Any]]
    id: int | str


class JsonRpcError(TypedDict):
    code: int
    message: str
    data: NotRequired[Any]


class JsonRpcResponse(TypedDict, total=False):
    jsonrpc: Literal["2.0"]
    result: Any
    error: JsonRpcError
    id: int | str | None


class JsonRpcNotification(TypedDict):
    jsonrpc: Literal["2.0"]
    method: str
    params: NotRequired[dict[str, Any]]


# Session management types
class CreateSessionParams(TypedDict, total=False):
    sessionId: str
    model: str
    streaming: bool
    systemMessage: dict[str, Any]


class CreateSessionResult(TypedDict):
    sessionId: str
    workspacePath: NotRequired[str | None]


class SendMessageParams(TypedDict):
    sessionId: str
    prompt: str
    attachments: NotRequired[list[dict[str, Any]]]
    timeout: NotRequired[float]


class SendMessageResult(TypedDict):
    messageId: str


class DestroySessionParams(TypedDict):
    sessionId: str


class SessionInfo(TypedDict):
    sessionId: str
    isActive: bool


class GetSessionsResult(TypedDict):
    sessions: list[SessionInfo]


class SessionEventNotification(TypedDict):
    sessionId: str
    event: dict[str, Any]


# Error codes
class ErrorCodes:
    PARSE_ERROR = -32700
    INVALID_REQUEST = -32600
    METHOD_NOT_FOUND = -32601
    INVALID_PARAMS = -32602
    INTERNAL_ERROR = -32603
    SESSION_NOT_FOUND = -32000
    SESSION_ERROR = -32001
    COPILOT_ERROR = -32002
