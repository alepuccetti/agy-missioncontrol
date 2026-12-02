"""Tests for the Antigravity Mission Control stdio MCP App server."""

from __future__ import annotations

import io
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from typer.testing import CliRunner

from agymissioncontrol.cli import app
from agymissioncontrol.quota.ledger import record_quota_snapshots
from agymissioncontrol.quota.locks import list_shared_model_locks, set_shared_model_lock
from agymissioncontrol.quota.models import QuotaSnapshotRecord
from agymissioncontrol.registry import SessionState, SessionStatus, init_registry, register_session
from agymissioncontrol.ui.mcp_server import (
    DEFAULT_PROTOCOL_VERSION,
    MCP_APP_MIME_TYPE,
    MCP_APP_URI,
    MissionControlMCPServer,
)


def _rpc(
    method: str,
    params: dict[str, object] | None = None,
    *,
    req_id: int | str | None = 1,
) -> dict[str, object]:
    payload: dict[str, object] = {"jsonrpc": "2.0", "method": method}
    if req_id is not None:
        payload["id"] = req_id
    if params is not None:
        payload["params"] = params
    return payload


def test_mcp_initialize_handshake_and_notifications() -> None:
    server = MissionControlMCPServer()

    init_resp = server.handle_message(
        _rpc(
            "initialize",
            {
                "protocolVersion": "2025-11-25",
                "clientInfo": {"name": "antigravity", "version": "1.0.0"},
            },
            req_id=1,
        )
    )
    assert init_resp is not None
    assert init_resp["id"] == 1
    result = init_resp["result"]
    assert result["protocolVersion"] == "2025-11-25"
    assert result["capabilities"]["tools"] == {"listChanged": False}
    assert result["capabilities"]["resources"] == {"subscribe": False, "listChanged": False}
    assert result["serverInfo"]["name"] == "agymissioncontrol"
    assert result["serverInfo"]["title"] == "Mission Control"
    assert result["serverInfo"]["icons"][0]["src"].startswith("data:image/svg+xml;base64,")

    fallback_resp = server.handle_message(
        _rpc("initialize", {"protocolVersion": "1999-01-01"}, req_id=2)
    )
    assert fallback_resp is not None
    assert fallback_resp["result"]["protocolVersion"] == DEFAULT_PROTOCOL_VERSION

    assert server.handle_message(_rpc("notifications/initialized", req_id=None)) is None
    assert (
        server.handle_message(_rpc("notifications/cancelled", {"requestId": 99}, req_id=None))
        is None
    )

    ping_resp = server.handle_message(_rpc("ping", req_id=3))
    assert ping_resp == {"jsonrpc": "2.0", "id": 3, "result": {}}


def test_mcp_tools_list_entrypoints_and_app_only_visibility() -> None:
    server = MissionControlMCPServer()
    resp = server.handle_message(_rpc("tools/list", req_id=10))
    assert resp is not None
    tools = {tool["name"]: tool for tool in resp["result"]["tools"]}

    open_tool = tools["open_dashboard"]
    assert open_tool["_meta"]["ui"]["resourceUri"] == MCP_APP_URI
    assert open_tool["_meta"]["ui/resourceUri"] == MCP_APP_URI
    assert open_tool["icons"][0]["mimeType"] == "image/svg+xml"
    entrypoints = open_tool["_meta"]["com.google.antigravity/ui"]["entrypoints"]
    assert {"type": "global", "title": "Mission Control"} in entrypoints
    assert {"type": "aux_pane", "title": "Mission Control"} in entrypoints
    assert open_tool["inputSchema"].get("required", []) == []

    for app_only_name in (
        "get_cockpit_snapshot",
        "wake_gate_session",
        "stop_gate_session",
        "clear_model_lock",
    ):
        assert tools[app_only_name]["_meta"] == {"ui": {"visibility": ["app"]}}


def test_mcp_resources_list_and_read_with_override(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    server = MissionControlMCPServer()

    list_resp = server.handle_message(_rpc("resources/list", req_id=11))
    assert list_resp is not None
    resources = list_resp["result"]["resources"]
    assert len(resources) == 1
    assert resources[0]["uri"] == MCP_APP_URI
    assert resources[0]["mimeType"] == MCP_APP_MIME_TYPE
    assert resources[0]["_meta"] == {"ui": {"prefersBorder": False}}

    templates_resp = server.handle_message(_rpc("resources/templates/list", req_id=12))
    assert templates_resp == {"jsonrpc": "2.0", "id": 12, "result": {"resourceTemplates": []}}

    read_resp = server.handle_message(_rpc("resources/read", {"uri": MCP_APP_URI}, req_id=13))
    assert read_resp is not None
    content = read_resp["result"]["contents"][0]
    assert content["uri"] == MCP_APP_URI
    assert content["mimeType"] == MCP_APP_MIME_TYPE
    assert content["_meta"] == {"ui": {"prefersBorder": False}}
    assert "Mission Control Cockpit" in content["text"]

    custom_html = tmp_path / "custom-app.html"
    custom_html.write_text("<html><body>custom-cockpit</body></html>", encoding="utf-8")
    monkeypatch.setenv("AGY_MC_APP_HTML", str(custom_html))
    override_resp = server.handle_message(_rpc("resources/read", {"uri": MCP_APP_URI}, req_id=14))
    assert override_resp is not None
    assert "custom-cockpit" in override_resp["result"]["contents"][0]["text"]

    monkeypatch.setenv("AGY_MC_APP_HTML", str(tmp_path / "missing.html"))
    missing_resp = server.handle_message(_rpc("resources/read", {"uri": MCP_APP_URI}, req_id=15))
    assert missing_resp is not None
    assert missing_resp["error"]["code"] == -32603

    bad_uri_resp = server.handle_message(_rpc("resources/read", {"uri": "ui://other/x"}, req_id=16))
    assert bad_uri_resp is not None
    assert bad_uri_resp["error"]["code"] == -32602


def test_mcp_tools_call_snapshot_and_mutations(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setenv("AGY_MC_STATE_DIR", str(tmp_path / "state"))
    init_registry()
    now = datetime.now(UTC)

    record_quota_snapshots(
        [
            QuotaSnapshotRecord(
                model_family="Gemini 4 Pro",
                limit_type="five_hour",
                remaining_pct=65.0,
                reset_at=now + timedelta(hours=2),
                recorded_at=now,
            ),
            QuotaSnapshotRecord(
                model_family="Claude / GPT-OSS",
                limit_type="weekly",
                remaining_pct=0.0,
                reset_at=now + timedelta(days=3),
                recorded_at=now,
            ),
        ]
    )
    set_shared_model_lock(
        "claude-sonnet-4-6",
        locked_until=now + timedelta(minutes=45),
        reason="WEEKLY_LOCKOUT",
    )
    register_session(
        SessionState(
            pid=9001,
            project_name="alpha",
            project_dir=str(tmp_path),
            label="gate-alpha",
            model="claude-sonnet-4-6",
            quota_group="Claude / GPT-OSS",
            state=SessionStatus.SLEEPING,
            sleep_started_at=now,
            wakes_at=now + timedelta(minutes=20),
            credit_burn_usd=1.25,
            updated_at=now,
        )
    )
    monkeypatch.setattr("agymissioncontrol.registry.manager.is_pid_alive", lambda pid: pid == 9001)
    monkeypatch.setattr("agymissioncontrol.ui.mcp_server.wake_session", lambda pid: pid == 9001)
    monkeypatch.setattr("agymissioncontrol.ui.mcp_server.wake_target", lambda **_: [9001])
    monkeypatch.setattr("agymissioncontrol.ui.mcp_server.stop_session", lambda pid: pid == 9001)
    monkeypatch.setattr("agymissioncontrol.ui.mcp_server.stop_all_sessions", lambda: [9001])

    server = MissionControlMCPServer()

    open_resp = server.handle_message(
        _rpc("tools/call", {"name": "open_dashboard", "arguments": {}}, req_id=20)
    )
    assert open_resp is not None
    open_res = open_resp["result"]
    assert open_res["isError"] is False
    assert "Mission Control snapshot:" in open_res["content"][0]["text"]
    sc = open_res["structuredContent"]
    assert len(sc["pools"]) == 2
    assert len(sc["points"]) == 2
    assert len(sc["locks"]) == 1
    assert len(sc["sessions"]) == 1

    filtered_resp = server.handle_message(
        _rpc(
            "tools/call",
            {
                "name": "get_cockpit_snapshot",
                "arguments": {"history_limit": 5, "model_family": "Gemini 4 Pro"},
            },
            req_id=21,
        )
    )
    assert filtered_resp is not None
    points = filtered_resp["result"]["structuredContent"]["points"]
    assert len(points) == 1
    assert points[0]["model_family"] == "Gemini 4 Pro"

    wake_one = server.handle_message(
        _rpc("tools/call", {"name": "wake_gate_session", "arguments": {"pid": 9001}}, req_id=22)
    )
    assert wake_one is not None
    assert wake_one["result"]["structuredContent"]["action"] == {
        "type": "wake",
        "woken_pids": [9001],
        "count": 1,
    }

    wake_all_resp = server.handle_message(
        _rpc("tools/call", {"name": "wake_gate_session", "arguments": {"all": True}}, req_id=23)
    )
    assert wake_all_resp is not None
    assert wake_all_resp["result"]["structuredContent"]["action"]["count"] == 1

    stop_one = server.handle_message(
        _rpc("tools/call", {"name": "stop_gate_session", "arguments": {"pid": 9001}}, req_id=24)
    )
    assert stop_one is not None
    assert stop_one["result"]["structuredContent"]["action"] == {
        "type": "stop",
        "stopped_pids": [9001],
        "count": 1,
    }

    stop_all_resp = server.handle_message(
        _rpc("tools/call", {"name": "stop_gate_session", "arguments": {"all": True}}, req_id=25)
    )
    assert stop_all_resp is not None
    assert stop_all_resp["result"]["structuredContent"]["action"]["count"] == 1

    clear_resp = server.handle_message(
        _rpc(
            "tools/call",
            {"name": "clear_model_lock", "arguments": {"model": "claude-sonnet-4-6"}},
            req_id=26,
        )
    )
    assert clear_resp is not None
    clear_sc = clear_resp["result"]["structuredContent"]
    assert clear_sc["action"]["cleared"] is True
    assert clear_sc["locks"] == []
    assert list_shared_model_locks(include_expired=False) == []


def test_mcp_error_handling_and_stdio_serve_loop(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setenv("AGY_MC_STATE_DIR", str(tmp_path / "state"))
    server = MissionControlMCPServer()

    unknown_method = server.handle_message(_rpc("unknown/method", req_id=30))
    assert unknown_method is not None and unknown_method["error"]["code"] == -32601

    invalid_req = server.handle_message({"id": 31, "method": "ping"})
    assert invalid_req is not None and invalid_req["error"]["code"] == -32600

    for bad_call in (
        {"name": "unknown_tool", "arguments": {}},
        {"name": "wake_gate_session", "arguments": {}},
        {"name": "wake_gate_session", "arguments": {"pid": True}},
        {"name": "stop_gate_session", "arguments": {"pid": -5}},
        {"name": "clear_model_lock", "arguments": {"model": "   "}},
        {"name": "get_cockpit_snapshot", "arguments": {"history_limit": True}},
    ):
        resp = server.handle_message(_rpc("tools/call", bad_call, req_id=32))
        assert resp is not None
        assert resp["error"]["code"] == -32602

    stdin_lines = (
        "\n".join(
            [
                "{not-json",
                "[]",
                json.dumps(_rpc("initialize", {"protocolVersion": "2025-06-18"}, req_id=1)),
                json.dumps(_rpc("notifications/initialized", req_id=None)),
                json.dumps(_rpc("ping", req_id=2)),
            ]
        )
        + "\n"
    )
    stdout = io.StringIO()
    server.serve(stdin=io.StringIO(stdin_lines), stdout=stdout)

    responses = [json.loads(line) for line in stdout.getvalue().strip().splitlines()]
    assert len(responses) == 4
    assert responses[0]["error"]["code"] == -32700
    assert responses[1]["error"]["code"] == -32600
    assert responses[2]["id"] == 1
    assert responses[2]["result"]["serverInfo"]["name"] == "agymissioncontrol"
    assert responses[3] == {"jsonrpc": "2.0", "id": 2, "result": {}}


def test_cli_mcp_subcommand_invokes_server(monkeypatch: pytest.MonkeyPatch) -> None:
    called = False

    def _fake_run_mcp_server() -> None:
        nonlocal called
        called = True

    monkeypatch.setattr("agymissioncontrol.cli.run_mcp_server", _fake_run_mcp_server)
    result = CliRunner().invoke(app, ["mcp"])
    assert result.exit_code == 0
    assert called is True
