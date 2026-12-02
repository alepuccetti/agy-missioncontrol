"""Tests verifying the compiled Quota Cockpit static frontend bundle."""

from __future__ import annotations

from pathlib import Path

STATIC_DIR = Path(__file__).resolve().parent.parent / "src" / "agymissioncontrol" / "ui" / "static"


def _read_bundle_texts() -> tuple[str, str, str]:
    index_html = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
    js_chunks = "\n".join(
        p.read_text(encoding="utf-8") for p in sorted((STATIC_DIR / "assets").glob("*.js"))
    )
    css_chunks = "\n".join(
        p.read_text(encoding="utf-8") for p in sorted((STATIC_DIR / "assets").glob("*.css"))
    )
    return index_html, js_chunks, css_chunks


def test_compiled_static_bundle_exists_and_assets_present() -> None:
    index_path = STATIC_DIR / "index.html"
    assets_dir = STATIC_DIR / "assets"
    assert index_path.is_file()
    assert index_path.stat().st_size > 0
    assert assets_dir.is_dir()
    assert list(assets_dir.glob("*.js")), "Expected compiled Vite JS bundle in static/assets/"
    assert list(assets_dir.glob("*.css")), "Expected compiled Vite CSS bundle in static/assets/"


def test_static_bundle_contains_alpine_endpoints_chart_and_theme() -> None:
    index_html, js_chunks, css_chunks = _read_bundle_texts()

    assert 'x-data="quotaCockpit"' in index_html
    assert "trend-chart" in index_html
    assert "Wake All" in index_html
    assert "Stop All" in index_html
    assert "Refresh Now" in index_html

    for endpoint in (
        "/api/quota/status",
        "/api/quota/history",
        "/api/sessions",
        "/api/locks",
    ):
        assert endpoint in index_html
        assert endpoint in js_chunks

    for mutation_endpoint in (
        "/api/wake/",
        "/api/wake-all",
        "/api/stop/",
        "/api/stop-all",
        "/api/locks/clear/",
    ):
        assert mutation_endpoint in js_chunks

    assert "agymissioncontrol_auto_refresh" in js_chunks
    assert "15000" in js_chunks or "15e3" in js_chunks

    for color_hex in ("#0f1117", "#1a1d27", "#2d3139"):
        assert color_hex in css_chunks.lower()

    assert 'viewBox="0 0 800 224"' in index_html
    assert "brand-mark-logo" in index_html
    assert "split-delta-mask" in index_html
    assert "legend-swatch-dashed" in css_chunks
    for series_color in ("#10b981", "#06b6d4", "#a855f7", "#ec4899", "#f59e0b", "#f43f5e"):
        assert series_color in js_chunks.lower()
    assert "claude and gpt models" in js_chunks.lower()
    assert "toLocaleTimeString" in js_chunks


def test_compiled_mcp_app_single_file_bundle() -> None:
    mcp_html_path = STATIC_DIR / "mcp" / "mcp-app.html"
    assert mcp_html_path.is_file(), "Expected compiled single-file MCP App HTML in static/mcp/"
    size_bytes = mcp_html_path.stat().st_size
    assert 0 < size_bytes < 10 * 1024 * 1024

    html = mcp_html_path.read_text(encoding="utf-8")
    assert "<script" in html
    assert "<style" in html
    assert "./assets/" not in html
    assert 'data-mcp-host="true"' in html
    assert 'x-data="quotaCockpit"' not in html
    assert "Mission Control Cockpit" in html
    assert "brand-mark-logo" in html
    assert "split-delta-mask" in html
    assert 'viewBox="0 0 800 224"' in html
    assert "legend-swatch-dashed" in html
    for series_color in ("#10b981", "#06b6d4", "#a855f7", "#ec4899", "#f59e0b", "#f43f5e"):
        assert series_color in html.lower()
    assert "claude and gpt models" in html.lower()
    assert "text-anchor" in html

    for tool_name in (
        "get_cockpit_snapshot",
        "wake_gate_session",
        "stop_gate_session",
        "clear_model_lock",
    ):
        assert tool_name in html
