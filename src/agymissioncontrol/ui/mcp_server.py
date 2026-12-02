"""Zero-dependency stdio MCP App server for the Antigravity Mission Control Cockpit."""

from __future__ import annotations

import base64
import copy
import json
import os
import sys
from pathlib import Path
from typing import Any, TextIO

import agymissioncontrol
from agymissioncontrol.quota.locks import clear_shared_model_lock, resolve_quota_group
from agymissioncontrol.registry import (
    init_registry,
    stop_all_sessions,
    stop_session,
    wake_session,
    wake_target,
)
from agymissioncontrol.ui.server import (
    build_history_payload,
    build_locks_payload,
    build_quota_status_payload,
    build_sessions_payload,
    get_static_dir,
)

MCP_APP_URI = "ui://missioncontrol/cockpit.html"
MCP_APP_MIME_TYPE = "text/html;profile=mcp-app"
DEFAULT_PROTOCOL_VERSION = "2025-06-18"
_SUPPORTED_PROTOCOL_VERSIONS = frozenset({"2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"})
_DEFAULT_HISTORY_LIMIT = 240


class _JsonRpcError(Exception):
    """Internal JSON-RPC error mapped cleanly to a JSON-RPC response error object."""

    def __init__(self, code: int, message: str, data: Any = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.data = data


TOOL_DEFINITIONS: list[dict[str, Any]] = [
    {
        "name": "open_dashboard",
        "title": "Mission Control",
        "description": (
            "Open the live Mission Control Quota Cockpit showing 5-hour/weekly model pool "
            "quotas, historical trend chart, active/sleeping gate sessions, and shared locks."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "history_limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 1000,
                    "description": "Maximum number of historical quota snapshots to include.",
                },
                "model_family": {
                    "type": "string",
                    "description": "Optional model family filter for historical trend snapshots.",
                },
            },
            "additionalProperties": False,
        },
        "_meta": {
            "ui": {"resourceUri": MCP_APP_URI},
            "ui/resourceUri": MCP_APP_URI,
            "com.google.antigravity/ui": {
                "entrypoints": [
                    {"type": "global", "title": "Mission Control"},
                    {"type": "aux_pane", "title": "Mission Control"},
                ]
            },
        },
    },
    {
        "name": "get_cockpit_snapshot",
        "title": "Get Cockpit Snapshot",
        "description": (
            "Fetch current model pool quotas, historical snapshots, registered gate sessions, "
            "and shared model locks."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "history_limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 1000,
                    "description": "Maximum number of historical quota snapshots to include.",
                },
                "model_family": {
                    "type": "string",
                    "description": "Optional model family filter for historical trend snapshots.",
                },
            },
            "additionalProperties": False,
        },
        "_meta": {"ui": {"visibility": ["app"]}},
    },
    {
        "name": "wake_gate_session",
        "title": "Wake Gate Session",
        "description": (
            "Send SIGUSR1 to wake a sleeping gate session by PID or wake all sleeping sessions."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "pid": {
                    "type": "integer",
                    "minimum": 1,
                    "description": "PID of the sleeping gate session to wake.",
                },
                "all": {
                    "type": "boolean",
                    "description": "Wake all sleeping gate sessions when true.",
                },
            },
            "additionalProperties": False,
        },
        "_meta": {"ui": {"visibility": ["app"]}},
    },
    {
        "name": "stop_gate_session",
        "title": "Stop Gate Session",
        "description": (
            "Send SIGTERM to stop a gate session by PID or stop all registered gate sessions."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "pid": {
                    "type": "integer",
                    "minimum": 1,
                    "description": "PID of the gate session to terminate.",
                },
                "all": {
                    "type": "boolean",
                    "description": "Terminate all registered gate sessions when true.",
                },
            },
            "additionalProperties": False,
        },
        "_meta": {"ui": {"visibility": ["app"]}},
    },
    {
        "name": "clear_model_lock",
        "title": "Clear Shared Model Lock",
        "description": "Clear an active cross-project shared lockout in registry.db.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "model": {
                    "type": "string",
                    "minLength": 1,
                    "description": "Model name or quota pool identifier to unlock.",
                },
            },
            "required": ["model"],
            "additionalProperties": False,
        },
        "_meta": {"ui": {"visibility": ["app"]}},
    },
]

RESOURCE_DEFINITIONS: list[dict[str, Any]] = [
    {
        "uri": MCP_APP_URI,
        "name": "Mission Control Quota Cockpit",
        "description": (
            "Self-contained interactive Mission Control Quota Cockpit UI for Antigravity."
        ),
        "mimeType": MCP_APP_MIME_TYPE,
        "_meta": {"ui": {"prefersBorder": False}},
    }
]


def get_mcp_app_html_path() -> Path:
    """Resolve the single-file MCP App HTML path, supporting ``AGY_MC_APP_HTML`` override."""
    override = os.environ.get("AGY_MC_APP_HTML", "").strip()
    if override:
        return Path(override)
    return get_static_dir() / "mcp" / "mcp-app.html"


def load_mcp_app_html() -> str:
    """Read the self-contained MCP App HTML resource or raise ``FileNotFoundError``."""
    html_path = get_mcp_app_html_path()
    if not html_path.is_file():
        raise FileNotFoundError(
            f"MCP App HTML bundle not found at {html_path}. Run `task ui:build` to compile it."
        )
    content = html_path.read_text(encoding="utf-8")
    if not content.strip():
        raise FileNotFoundError(f"MCP App HTML bundle at {html_path} is empty.")
    return content


def _load_mcp_icons() -> list[dict[str, Any]]:
    """Return base64-encoded Split M-Delta SVG icon metadata for MCP `serverInfo` and tools."""
    candidates = [
        get_static_dir() / "logo.svg",
        Path(__file__).resolve().parents[3] / "plugin" / "assets" / "logo.svg",
    ]
    for candidate in candidates:
        if not candidate.is_file():
            continue
        svg_text = candidate.read_text(encoding="utf-8").strip()
        if not svg_text:
            continue
        encoded = base64.b64encode(svg_text.encode("utf-8")).decode("ascii")
        return [
            {
                "src": f"data:image/svg+xml;base64,{encoded}",
                "mimeType": "image/svg+xml",
                "sizes": ["256x256", "any"],
            }
        ]
    return []


def build_cockpit_snapshot(
    history_limit: int = _DEFAULT_HISTORY_LIMIT,
    model_family: str | None = None,
) -> dict[str, Any]:
    """Aggregate pools, history points, gate sessions, and shared locks into one payload."""
    quota_status = build_quota_status_payload()
    history = build_history_payload(model_family=model_family, limit=history_limit)
    sessions = build_sessions_payload()
    locks = build_locks_payload()
    return {
        "pools": quota_status["pools"],
        "points": history["points"],
        "sessions": sessions["sessions"],
        "locks": locks["locks"],
        "updated_at": quota_status["updated_at"],
    }


def _summarize_snapshot(snapshot: dict[str, Any]) -> str:
    pools = snapshot.get("pools", [])
    sessions = snapshot.get("sessions", [])
    locks = snapshot.get("locks", [])
    active_count = sum(1 for item in sessions if item.get("state") == "ACTIVE")
    sleeping_count = sum(1 for item in sessions if item.get("state") == "SLEEPING")
    return (
        f"Mission Control snapshot: {len(pools)} pool(s), "
        f"{active_count} active / {sleeping_count} sleeping gate(s), "
        f"{len(locks)} shared lock(s)."
    )


def _parse_snapshot_args(args: dict[str, Any]) -> tuple[int, str | None]:
    raw_limit = args.get("history_limit", _DEFAULT_HISTORY_LIMIT)
    if isinstance(raw_limit, bool) or not isinstance(raw_limit, int):
        raise _JsonRpcError(-32602, "'history_limit' must be an integer between 1 and 1000.")
    raw_family = args.get("model_family")
    if raw_family is not None and not isinstance(raw_family, str):
        raise _JsonRpcError(-32602, "'model_family' must be a string when provided.")
    model_family = (
        raw_family.strip() if isinstance(raw_family, str) and raw_family.strip() else None
    )
    return raw_limit, model_family


def _parse_pid_or_all(args: dict[str, Any], *, action_name: str) -> tuple[bool, int | None]:
    raw_all = args.get("all", False)
    if not isinstance(raw_all, bool):
        raise _JsonRpcError(-32602, f"'all' for {action_name} must be a boolean.")
    raw_pid = args.get("pid")
    if raw_pid is not None:
        if isinstance(raw_pid, bool) or not isinstance(raw_pid, int) or raw_pid <= 0:
            raise _JsonRpcError(-32602, f"'pid' for {action_name} must be a positive integer.")
    if not raw_all and raw_pid is None:
        raise _JsonRpcError(-32602, f"{action_name} requires either 'pid' or 'all=true'.")
    return raw_all, raw_pid


def _jsonrpc_error_response(
    request_id: Any,
    code: int,
    message: str,
    data: Any = None,
) -> dict[str, Any]:
    error: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        error["data"] = data
    return {"jsonrpc": "2.0", "id": request_id, "error": error}


class MissionControlMCPServer:
    """Minimal spec-compliant MCP stdio JSON-RPC 2.0 server for Mission Control."""

    def handle_message(self, message: dict[str, Any]) -> dict[str, Any] | None:
        """Process a single parsed JSON-RPC 2.0 message and return a response (or ``None``)."""
        has_id = "id" in message
        request_id = message.get("id")

        if message.get("jsonrpc") != "2.0" or not isinstance(message.get("method"), str):
            if not has_id:
                return None
            return _jsonrpc_error_response(request_id, -32600, "Invalid JSON-RPC 2.0 Request.")

        method = message["method"]
        raw_params = message.get("params")
        if raw_params is None:
            params: dict[str, Any] = {}
        elif isinstance(raw_params, dict):
            params = raw_params
        else:
            if not has_id:
                return None
            return _jsonrpc_error_response(request_id, -32602, "'params' must be a JSON object.")

        if not has_id:
            # Notifications (initialized, cancelled, etc.) produce no JSON-RPC response.
            return None

        try:
            result = self._dispatch(method, params)
        except _JsonRpcError as exc:
            return _jsonrpc_error_response(request_id, exc.code, exc.message, exc.data)
        except Exception as exc:  # noqa: BLE001
            return _jsonrpc_error_response(request_id, -32603, f"Internal server error: {exc}")

        return {"jsonrpc": "2.0", "id": request_id, "result": result}

    def _dispatch(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        if method == "initialize":
            return self._handle_initialize(params)
        if method == "ping":
            return {}
        if method == "tools/list":
            tools = copy.deepcopy(TOOL_DEFINITIONS)
            icons = _load_mcp_icons()
            if icons:
                for tool in tools:
                    if tool.get("name") == "open_dashboard":
                        tool["icons"] = icons
            return {"tools": tools}
        if method == "tools/call":
            return self._handle_tools_call(params)
        if method == "resources/list":
            return {"resources": copy.deepcopy(RESOURCE_DEFINITIONS)}
        if method == "resources/read":
            return self._handle_resources_read(params)
        if method == "resources/templates/list":
            return {"resourceTemplates": []}
        raise _JsonRpcError(-32601, f"Method not found: {method}")

    def _handle_initialize(self, params: dict[str, Any]) -> dict[str, Any]:
        requested_version = params.get("protocolVersion")
        protocol_version = (
            requested_version
            if isinstance(requested_version, str)
            and requested_version in _SUPPORTED_PROTOCOL_VERSIONS
            else DEFAULT_PROTOCOL_VERSION
        )
        server_info: dict[str, Any] = {
            "name": "agymissioncontrol",
            "title": "Mission Control",
            "version": agymissioncontrol.__version__,
        }
        icons = _load_mcp_icons()
        if icons:
            server_info["icons"] = icons
        return {
            "protocolVersion": protocol_version,
            "capabilities": {
                "tools": {"listChanged": False},
                "resources": {"subscribe": False, "listChanged": False},
            },
            "serverInfo": server_info,
        }

    def _handle_resources_read(self, params: dict[str, Any]) -> dict[str, Any]:
        uri = params.get("uri")
        if not isinstance(uri, str) or not uri.strip():
            raise _JsonRpcError(-32602, "'uri' is required for resources/read.")
        if uri != MCP_APP_URI:
            raise _JsonRpcError(-32602, f"Unknown resource URI: {uri}")
        try:
            html_content = load_mcp_app_html()
        except FileNotFoundError as exc:
            raise _JsonRpcError(-32603, str(exc)) from exc
        return {
            "contents": [
                {
                    "uri": MCP_APP_URI,
                    "mimeType": MCP_APP_MIME_TYPE,
                    "text": html_content,
                    "_meta": {"ui": {"prefersBorder": False}},
                }
            ]
        }

    def _handle_tools_call(self, params: dict[str, Any]) -> dict[str, Any]:
        tool_name = params.get("name")
        if not isinstance(tool_name, str) or not tool_name.strip():
            raise _JsonRpcError(-32602, "'name' is required for tools/call.")

        raw_args = params.get("arguments")
        if raw_args is None:
            args: dict[str, Any] = {}
        elif isinstance(raw_args, dict):
            args = raw_args
        else:
            raise _JsonRpcError(-32602, "'arguments' must be a JSON object.")

        if tool_name in {"open_dashboard", "get_cockpit_snapshot"}:
            history_limit, model_family = _parse_snapshot_args(args)
            snapshot = build_cockpit_snapshot(
                history_limit=history_limit,
                model_family=model_family,
            )
            return {
                "content": [{"type": "text", "text": _summarize_snapshot(snapshot)}],
                "structuredContent": snapshot,
                "isError": False,
            }

        if tool_name == "wake_gate_session":
            match_all, pid = _parse_pid_or_all(args, action_name="wake_gate_session")
            if match_all:
                woken_pids = wake_target(match_all=True)
            else:
                assert pid is not None
                woken_pids = [pid] if wake_session(pid) else []
            snapshot = build_cockpit_snapshot()
            payload = {
                **snapshot,
                "action": {
                    "type": "wake",
                    "woken_pids": woken_pids,
                    "count": len(woken_pids),
                },
            }
            summary = f"Sent SIGUSR1 to {len(woken_pids)} gate session(s): {woken_pids}."
            return {
                "content": [{"type": "text", "text": summary}],
                "structuredContent": payload,
                "isError": False,
            }

        if tool_name == "stop_gate_session":
            match_all, pid = _parse_pid_or_all(args, action_name="stop_gate_session")
            if match_all:
                stopped_pids = stop_all_sessions()
            else:
                assert pid is not None
                stopped_pids = [pid] if stop_session(pid) else []
            snapshot = build_cockpit_snapshot()
            payload = {
                **snapshot,
                "action": {
                    "type": "stop",
                    "stopped_pids": stopped_pids,
                    "count": len(stopped_pids),
                },
            }
            summary = f"Sent SIGTERM to {len(stopped_pids)} gate session(s): {stopped_pids}."
            return {
                "content": [{"type": "text", "text": summary}],
                "structuredContent": payload,
                "isError": False,
            }

        if tool_name == "clear_model_lock":
            raw_model = args.get("model")
            if not isinstance(raw_model, str) or not raw_model.strip():
                raise _JsonRpcError(
                    -32602,
                    "'model' must be a non-empty string for clear_model_lock.",
                )
            resolved_model = resolve_quota_group(raw_model.strip())
            clear_shared_model_lock(raw_model.strip())
            snapshot = build_cockpit_snapshot()
            payload = {
                **snapshot,
                "action": {
                    "type": "clear_lock",
                    "cleared": True,
                    "model": resolved_model,
                },
            }
            summary = f"Cleared shared model lock for {resolved_model}."
            return {
                "content": [{"type": "text", "text": summary}],
                "structuredContent": payload,
                "isError": False,
            }

        raise _JsonRpcError(-32602, f"Unknown tool: {tool_name}")

    def serve(self, stdin: TextIO = sys.stdin, stdout: TextIO = sys.stdout) -> None:
        """Read newline-delimited JSON-RPC 2.0 messages from ``stdin`` until EOF."""
        init_registry()
        for raw_line in stdin:
            stripped = raw_line.strip()
            if not stripped:
                continue
            try:
                parsed = json.loads(stripped)
            except json.JSONDecodeError as exc:
                self._write_response(
                    stdout,
                    _jsonrpc_error_response(None, -32700, f"Parse error: {exc}"),
                )
                continue

            if not isinstance(parsed, dict):
                self._write_response(
                    stdout,
                    _jsonrpc_error_response(
                        None,
                        -32600,
                        "Invalid Request: top-level JSON value must be an object.",
                    ),
                )
                continue

            response = self.handle_message(parsed)
            if response is not None:
                self._write_response(stdout, response)

    @staticmethod
    def _write_response(stdout: TextIO, payload: dict[str, Any]) -> None:
        stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
        stdout.flush()


def run_mcp_server() -> None:
    """Entrypoint running the stdio Mission Control MCP App server."""
    MissionControlMCPServer().serve()
