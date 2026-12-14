#!/usr/bin/env python3
"""
Unit & stdio protocol integration tests for:
- env/overlay/bin/agy-mcp-android (MCP JSON-RPC 2.0 handshake, tools/list, tools/call
  against a mocked SystemGatewayServer, mocked rish, and real agy-daemon in temp HOME)
- modules/core/bundle/pack_seed.py (recursive packing of seed/skills/**)
"""

import os
import sys
import json
import shutil
import tempfile
import threading
import subprocess
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
ENV_DIR = os.path.dirname(TESTS_DIR)
REPO_ROOT = os.path.dirname(ENV_DIR)
MCP_SCRIPT = os.path.join(ENV_DIR, "overlay", "bin", "agy-mcp-android")
DAEMON_SCRIPT = os.path.join(ENV_DIR, "overlay", "bin", "agy-daemon")


class _MockGatewayHandler(BaseHTTPRequestHandler):
    recorded = []
    clipboard_value = "initial clip"
    approval_polls = {}
    voice_state = {"active": False, "muted": False, "status_text": ""}

    def _send_json(self, obj, status=200):
        raw = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path.startswith("/gateway/status"):
            self._send_json({"ok": True, "status": "online"})
            return
        self._send_json({"ok": False, "error": "not found"}, status=404)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length).decode("utf-8", errors="replace") if length else "{}"
        req = json.loads(body)
        cmd = req.get("command", "")
        payload = req.get("payload") or {}
        self.__class__.recorded.append({"command": cmd, "payload": payload})

        if cmd == "system_info":
            self._send_json({
                "ok": True,
                "battery": 84,
                "charging": True,
                "network": "wifi",
                "storage_free_mb": 24576,
                "memory_free_mb": 1024,
            })
        elif cmd == "notify":
            self._send_json({
                "ok": True,
                "tag": payload.get("tag", "agy_task"),
                "id": payload.get("id", 42),
                "request_id": payload.get("request_id"),
            })
        elif cmd == "approval_poll":
            req_id = payload.get("id", "")
            count = self.__class__.approval_polls.get(req_id, 0) + 1
            self.__class__.approval_polls[req_id] = count
            if count >= 2:
                if req_id == "req_comment_99":
                    self._send_json({
                        "ok": True,
                        "id": req_id,
                        "status": "decided",
                        "decision": "deny_with_comment",
                        "comment": "Wait until CI turns green",
                        "cascade_id": "casc_77",
                        "decided_at": 1700000123456,
                    })
                else:
                    self._send_json({
                        "ok": True,
                        "id": req_id,
                        "status": "decided",
                        "decision": "approve",
                        "comment": None,
                        "decided_at": 1700000123456,
                    })
            else:
                self._send_json({
                    "ok": True,
                    "id": req_id,
                    "status": "pending",
                    "decision": None,
                    "comment": None,
                })
        elif cmd == "subagent_notify":
            self._send_json({
                "ok": True,
                "tag": payload.get("tag", "subagent_1"),
                "id": payload.get("id", 77),
                "channel": "agy_subagents",
                "subagent_id": payload.get("subagent_id"),
                "request_id": payload.get("request_id"),
            })
        elif cmd == "voice_service":
            act = payload.get("action", "status")
            st = self.__class__.voice_state
            if act == "start":
                st["active"] = True
                st["muted"] = False
                st["status_text"] = payload.get("status_text", "Voice active")
            elif act == "stop":
                st["active"] = False
                st["muted"] = False
                st["status_text"] = ""
            elif act == "mute":
                st["muted"] = True
            elif act == "unmute":
                st["muted"] = False
            elif act == "toggle_mute":
                st["muted"] = not st["muted"]
            self._send_json({"ok": True, **st})
        elif cmd == "clipboard":
            if payload.get("action") == "get":
                self._send_json({"ok": True, "text": self.__class__.clipboard_value})
            else:
                self.__class__.clipboard_value = payload.get("text", "")
                self._send_json({"ok": True, "length": len(self.__class__.clipboard_value)})
        elif cmd == "toast":
            self._send_json({"ok": True})
        elif cmd == "vibrate":
            self._send_json({"ok": True})
        elif cmd == "torch":
            self._send_json({"ok": True, "enabled": bool(payload.get("enabled"))})
        elif cmd == "browser_auto":
            action = payload.get("action")
            if action == "navigate":
                self._send_json({"ok": True, "url": payload.get("url"), "title": "Example Page", "status": 200})
            elif action == "screenshot":
                self._send_json({"ok": True, "path": payload.get("path") or "/tmp/browser_auto/1.png", "width": 1080, "height": 1920})
            elif action == "get_text":
                self._send_json({"ok": True, "text": "Hello World", "url": "https://example.com", "title": "Example Page"})
            elif action == "eval":
                self._send_json({"ok": True, "result": "42"})
            elif action == "console_logs":
                self._send_json({"ok": True, "logs": ["[LOG] ready"]})
            elif action == "close":
                self._send_json({"ok": True, "closed": True})
            else:
                self._send_json({"ok": True, "action": action})
        elif cmd == "ui_status":
            self._send_json({
                "ok": True,
                "package": "com.agy",
                "sdk_int": 35,
                "accessibility_connected": True,
                "accessibility_enabled": True,
                "active_package": "com.android.settings",
                "notification_listener_connected": True,
                "notification_listener_enabled": True,
                "battery_unrestricted": True,
                "all_files_access": True,
                "can_draw_overlays": True,
                "can_request_package_installs": True,
            })
        elif cmd == "ui_tree":
            self._send_json({
                "ok": True,
                "active_package": "com.android.settings",
                "node_count": 2,
                "nodes": [
                    {"index": 0, "text": "Connections", "clickable": True, "center": [540, 420]},
                    {"index": 1, "text": "Search settings", "editable": True, "center": [540, 220]},
                ],
            })
        elif cmd == "ui_action":
            self._send_json({
                "ok": True,
                "action": payload.get("action"),
                "via": "accessibility",
            })
        elif cmd == "ui_screenshot":
            self._send_json({
                "ok": True,
                "path": payload.get("path") or "/tmp/screen_1.png",
                "width": 1080,
                "height": 2520,
                "via": "accessibility_api30",
            })
        elif cmd == "apps_list":
            self._send_json({
                "ok": True,
                "count": 2,
                "apps": [
                    {"package": "com.android.chrome", "label": "Chrome", "system": True},
                    {"package": "com.android.settings", "label": "Settings", "system": True},
                ],
            })
        elif cmd == "app_launch":
            self._send_json({
                "ok": True,
                "package": payload.get("package") or "com.android.settings",
                "label": "Settings",
            })
        elif cmd == "send_intent":
            self._send_json({
                "ok": True,
                "action": payload.get("action", "android.intent.action.VIEW"),
                "uri": payload.get("uri", ""),
            })
        elif cmd == "open_settings":
            self._send_json({
                "ok": True,
                "setting": payload.get("setting"),
                "intent_action": "android.settings.ACCESSIBILITY_SETTINGS",
            })
        elif cmd == "notifications_list":
            self._send_json({
                "ok": True,
                "via": "notification_listener",
                "count": 1,
                "notifications": [
                    {
                        "key": "0|com.google.android.apps.messaging|1|null|101",
                        "package": "com.google.android.apps.messaging",
                        "title": "Alex",
                        "text": "Are you free at 3?",
                        "actions": [{"index": 0, "title": "Reply", "has_reply_input": True}],
                    }
                ],
            })
        elif cmd == "notification_action":
            self._send_json({
                "ok": True,
                "action": payload.get("action"),
                "key": payload.get("key", ""),
            })
        elif cmd == "notification_history":
            self._send_json({
                "ok": True,
                "count": 1,
                "history": [
                    {"ts": 1700000000000, "package": "com.microsoft.office.outlook", "title": "Principal", "text": "Staff meeting moved to 2:30 PM"}
                ],
            })
        elif cmd == "vip_rules":
            self._send_json({
                "ok": True,
                "rule": {"id": payload.get("rule_id", "vip_1"), "name": payload.get("name", "Outlook VIP")},
            })
        elif cmd == "contacts":
            self._send_json({
                "ok": True,
                "count": 1,
                "contacts": [{"id": "1", "name": "Marcus Rivera", "emails": ["mrivera@schools.nyc.gov"], "phones": ["+15550199"]}],
            })
        elif cmd == "device_calendar":
            self._send_json({
                "ok": True,
                "count": 2,
                "events": [
                    {"event_id": 10, "title": "12th Grade Team Sync", "account_name": "outlook", "begin_ms": 1700003600000, "end_ms": 1700007200000},
                    {"event_id": 11, "title": "Dentist", "account_name": "geovanierosario17@gmail.com", "begin_ms": 1700014400000, "end_ms": 1700018000000},
                ],
            })
        elif cmd == "alarms":
            self._send_json({
                "ok": True,
                "action": payload.get("action"),
                "alarm": {"id": payload.get("alarm_id", "morning_brief"), "repeat_daily": True},
            })
        elif cmd == "location":
            self._send_json({
                "ok": True,
                "latitude": 40.6892,
                "longitude": -73.8165,
                "accuracy_m": 12.5,
                "provider": "fused",
            })
        elif cmd == "comms_history":
            if payload.get("kind") == "calls":
                self._send_json({"ok": True, "count": 1, "calls": [{"number": "+15550199", "type": "missed", "duration_sec": 0}]})
            else:
                self._send_json({"ok": True, "count": 1, "messages": [{"address": "+15550199", "body": "Running 5m late", "direction": "inbox"}]})
        else:
            self._send_json({"ok": False, "error": f"unknown command: {cmd}"})

    def log_message(self, format, *args):
        pass


class TestMcpAndroidServer(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.mkdtemp(prefix="agy_mcp_test_")
        self.home_dir = os.path.join(self.tmp_dir, "files")
        self.prefix_dir = os.path.join(self.home_dir, "usr")
        os.makedirs(os.path.join(self.home_dir, "logs"), exist_ok=True)
        os.makedirs(os.path.join(self.prefix_dir, "bin"), exist_ok=True)

        _MockGatewayHandler.recorded = []
        _MockGatewayHandler.clipboard_value = "initial clip"
        _MockGatewayHandler.approval_polls = {}
        self.server = HTTPServer(("127.0.0.1", 0), _MockGatewayHandler)
        self.port = self.server.server_address[1]
        self.server_thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.server_thread.start()

        # Write HOME/logs/gateway.port to test automatic port discovery
        with open(os.path.join(self.home_dir, "logs", "gateway.port"), "w", encoding="utf-8") as f:
            f.write(f"{self.port}\n")

        # Create a small mock rish executable (cross-platform .cmd on Windows, sh on POSIX)
        if os.name == "nt":
            self.mock_rish = os.path.join(self.prefix_dir, "bin", "mock_rish.cmd")
            with open(self.mock_rish, "w", encoding="utf-8") as f:
                f.write("@echo off\r\necho MOCK_RISH_OK %*\r\n")
        else:
            sh_bin = shutil.which("sh") or "/bin/sh"
            self.mock_rish = os.path.join(self.prefix_dir, "bin", "mock_rish.sh")
            with open(self.mock_rish, "w", encoding="utf-8") as f:
                f.write(f"#!{sh_bin}\necho \"MOCK_RISH_OK $*\"\n")
            os.chmod(self.mock_rish, 0o755)

        env = os.environ.copy()
        env["HOME"] = self.home_dir
        env["PREFIX"] = self.prefix_dir
        env["AGY_RISH_BIN"] = self.mock_rish
        env["AGY_DAEMON_BIN"] = DAEMON_SCRIPT
        env.pop("AGY_GATEWAY_PORT", None)

        self.proc = subprocess.Popen(
            [sys.executable, MCP_SCRIPT],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            env=env,
        )

    def tearDown(self):
        if self.proc.poll() is None:
            try:
                self.proc.stdin.close()
                self.proc.wait(timeout=5)
            except Exception:
                self.proc.kill()
                self.proc.wait(timeout=5)
        for stream in (self.proc.stdin, self.proc.stdout, self.proc.stderr):
            try:
                if stream and not stream.closed:
                    stream.close()
            except Exception:
                pass
        self.server.shutdown()
        self.server.server_close()
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def _rpc(self, msg):
        self.proc.stdin.write(json.dumps(msg) + "\n")
        self.proc.stdin.flush()
        if "id" not in msg or str(msg.get("method", "")).startswith("notifications/"):
            return None
        line = self.proc.stdout.readline()
        if not line:
            self.fail(f"MCP server closed stdout unexpectedly; stderr={self.proc.stderr.read()}")
        return json.loads(line)

    def _call_tool(self, req_id, name, arguments=None):
        resp = self._rpc({
            "jsonrpc": "2.0",
            "id": req_id,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments or {}},
        })
        self.assertNotIn("error", resp, f"Unexpected JSON-RPC error: {resp}")
        result = resp["result"]
        text = result["content"][0]["text"]
        return json.loads(text), result.get("isError", False)

    def test_handshake_tools_list_and_all_calls(self):
        # 1. initialize
        init_resp = self._rpc({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "test-client", "version": "1.0"},
            },
        })
        self.assertEqual(init_resp["id"], 1)
        self.assertEqual(init_resp["result"]["protocolVersion"], "2024-11-05")
        self.assertEqual(init_resp["result"]["serverInfo"]["name"], "android-device")

        # 2. notifications/initialized (must produce no response)
        self._rpc({"jsonrpc": "2.0", "method": "notifications/initialized"})

        # 3. ping
        ping_resp = self._rpc({"jsonrpc": "2.0", "id": 2, "method": "ping"})
        self.assertEqual(ping_resp["result"], {})

        # 4. tools/list
        list_resp = self._rpc({"jsonrpc": "2.0", "id": 3, "method": "tools/list"})
        tools = list_resp["result"]["tools"]
        names = {t["name"] for t in tools}
        expected_tools = {
            "android_device_info",
            "android_notify",
            "android_wait_approval",
            "android_subagent_notify",
            "android_voice_service",
            "android_clipboard_get",
            "android_clipboard_set",
            "android_toast",
            "android_vibrate",
            "android_torch",
            "android_shizuku_exec",
            "android_browser_automate",
            "android_schedule_task",
            "android_agent_status",
            "android_ui_tree",
            "android_ui_act",
            "android_screenshot",
            "android_apps",
            "android_intent",
            "android_notifications",
            "android_contacts",
            "android_device_calendar",
            "android_alarms",
            "android_location",
            "android_comms_history",
            "android_memory",
            "android_media",
        }
        self.assertEqual(names, expected_tools)
        self.assertEqual(len(tools), 27)
        for t in tools:
            self.assertEqual(t["inputSchema"]["type"], "object")
            self.assertIn("properties", t["inputSchema"])

        # 5. android_device_info
        data, is_err = self._call_tool(4, "android_device_info")
        self.assertFalse(is_err)
        self.assertEqual(data["battery"], 84)
        self.assertTrue(data["charging"])

        # 6. android_notify with Approve/Reject actions + android_wait_approval
        notify_data, is_err = self._call_tool(5, "android_notify", {
            "title": "Confirm Deploy",
            "message": "Ship build #12?",
            "channel": "agy_alerts",
            "request_id": "req_deploy_12",
            "actions": [
                {"id": "approve", "label": "Approve"},
                {"id": "reject", "label": "Reject"},
            ],
        })
        self.assertFalse(is_err)
        self.assertEqual(notify_data["request_id"], "req_deploy_12")
        last_gw = _MockGatewayHandler.recorded[-1]
        self.assertEqual(last_gw["command"], "notify")
        self.assertEqual(len(last_gw["payload"]["actions"]), 2)

        wait_data, is_err = self._call_tool(6, "android_wait_approval", {
            "request_id": "req_deploy_12",
            "timeout_sec": 5,
            "poll_interval_ms": 200,
        })
        self.assertFalse(is_err)
        self.assertEqual(wait_data["status"], "decided")
        self.assertEqual(wait_data["decision"], "approve")

        # 6b. android_notify approval preset + Deny w/ Comment inline RemoteInput result
        preset_notify, is_err = self._call_tool(61, "android_notify", {
            "approval": True,
            "title": "Run DB Migration?",
            "message": "Drop legacy table",
            "request_id": "req_comment_99",
            "cascade_id": "casc_77",
            "reply_label": "Why deny?",
        })
        self.assertFalse(is_err)
        self.assertEqual(preset_notify["request_id"], "req_comment_99")
        last_gw = _MockGatewayHandler.recorded[-1]
        self.assertTrue(last_gw["payload"]["approval"])
        self.assertEqual(last_gw["payload"]["cascade_id"], "casc_77")
        self.assertEqual(last_gw["payload"]["reply_label"], "Why deny?")

        comment_wait, is_err = self._call_tool(62, "android_wait_approval", {
            "request_id": "req_comment_99",
            "timeout_sec": 5,
            "poll_interval_ms": 200,
        })
        self.assertFalse(is_err)
        self.assertEqual(comment_wait["decision"], "deny_with_comment")
        self.assertEqual(comment_wait["comment"], "Wait until CI turns green")
        self.assertEqual(comment_wait["cascade_id"], "casc_77")

        # 6c. android_subagent_notify
        sub_res, is_err = self._call_tool(63, "android_subagent_notify", {
            "action": "post",
            "subagent_id": "worker-1",
            "cascade_id": "casc_sub_1",
            "role": "verifier",
            "message": "Running tests 3/5",
            "progress": 60,
            "max": 100,
            "cancellable": True,
        })
        self.assertFalse(is_err)
        self.assertEqual(sub_res["channel"], "agy_subagents")
        self.assertEqual(sub_res["subagent_id"], "worker-1")

        # 6d. android_voice_service (start -> mute -> status -> stop)
        vs_start, is_err = self._call_tool(64, "android_voice_service", {
            "action": "start",
            "status_text": "Listening...",
            "speakerphone": True,
        })
        self.assertFalse(is_err)
        self.assertTrue(vs_start["active"])
        self.assertFalse(vs_start["muted"])

        vs_mute, is_err = self._call_tool(65, "android_voice_service", {"action": "mute"})
        self.assertFalse(is_err)
        self.assertTrue(vs_mute["muted"])

        vs_stop, is_err = self._call_tool(66, "android_voice_service", {"action": "stop"})
        self.assertFalse(is_err)
        self.assertFalse(vs_stop["active"])

        # 7. clipboard set & get
        set_res, is_err = self._call_tool(7, "android_clipboard_set", {"text": "hello mcp"})
        self.assertFalse(is_err)
        self.assertEqual(set_res["length"], 9)
        get_res, is_err = self._call_tool(8, "android_clipboard_get")
        self.assertFalse(is_err)
        self.assertEqual(get_res["text"], "hello mcp")

        # 8. toast, vibrate, torch
        _, is_err = self._call_tool(9, "android_toast", {"message": "Saved", "duration": "short"})
        self.assertFalse(is_err)
        _, is_err = self._call_tool(10, "android_vibrate", {"duration_ms": 150})
        self.assertFalse(is_err)
        torch_res, is_err = self._call_tool(11, "android_torch", {"enabled": True})
        self.assertFalse(is_err)
        self.assertTrue(torch_res["enabled"])

        # 9. android_browser_automate (navigate, get_text, screenshot, eval, close)
        nav_res, is_err = self._call_tool(12, "android_browser_automate", {
            "action": "navigate",
            "url": "https://example.com",
            "width": 1080,
            "height": 1920,
        })
        self.assertFalse(is_err)
        self.assertEqual(nav_res["title"], "Example Page")

        shot_res, is_err = self._call_tool(13, "android_browser_automate", {"action": "screenshot"})
        self.assertFalse(is_err)
        self.assertEqual(shot_res["width"], 1080)

        close_res, is_err = self._call_tool(14, "android_browser_automate", {"action": "close"})
        self.assertFalse(is_err)
        self.assertTrue(close_res["closed"])

        # 10. android_shizuku_exec
        shiz_res, is_err = self._call_tool(15, "android_shizuku_exec", {"command": "dumpsys battery"})
        self.assertFalse(is_err)
        self.assertIn("MOCK_RISH_OK", shiz_res["stdout"])

        # 11. android_schedule_task (add -> list -> pause -> remove)
        add_res, is_err = self._call_tool(16, "android_schedule_task", {
            "action": "add",
            "name": "Check CI",
            "interval": "15m",
            "prompt": "Check CI status & report",
        })
        self.assertFalse(is_err)
        self.assertEqual(add_res["status"], "success")
        task_id = add_res["task"]["id"]

        list_res, is_err = self._call_tool(17, "android_schedule_task", {"action": "list"})
        self.assertFalse(is_err)
        self.assertEqual(len(list_res["tasks"]), 1)
        self.assertEqual(list_res["tasks"][0]["id"], task_id)

        pause_res, is_err = self._call_tool(18, "android_schedule_task", {"action": "pause", "id": task_id})
        self.assertFalse(is_err)
        self.assertEqual(pause_res["status"], "success")

        rm_res, is_err = self._call_tool(19, "android_schedule_task", {"action": "remove", "id": task_id})
        self.assertFalse(is_err)
        self.assertEqual(rm_res["status"], "success")

        # 12. Native Phone Agent tools (status, ui_tree, ui_act, screenshot, apps, intent, notifications)
        st_res, is_err = self._call_tool(20, "android_agent_status")
        self.assertFalse(is_err)
        self.assertTrue(st_res["accessibility_connected"])
        self.assertTrue(st_res["notification_listener_connected"])

        tree_res, is_err = self._call_tool(21, "android_ui_tree", {"interactive_only": True, "max_nodes": 100})
        self.assertFalse(is_err)
        self.assertEqual(tree_res["node_count"], 2)

        act_res, is_err = self._call_tool(22, "android_ui_act", {
            "action": "click",
            "target_text": "Connections",
        })
        self.assertFalse(is_err)
        self.assertEqual(act_res["action"], "click")

        scr_res, is_err = self._call_tool(23, "android_screenshot", {"path": "/tmp/fold_screen.png"})
        self.assertFalse(is_err)
        self.assertEqual(scr_res["path"], "/tmp/fold_screen.png")

        apps_res, is_err = self._call_tool(24, "android_apps", {"action": "list", "query": "Set"})
        self.assertFalse(is_err)
        self.assertEqual(apps_res["count"], 2)

        launch_res, is_err = self._call_tool(25, "android_apps", {"action": "launch", "query": "Settings"})
        self.assertFalse(is_err)
        self.assertEqual(launch_res["package"], "com.android.settings")

        intent_res, is_err = self._call_tool(26, "android_intent", {"setting": "accessibility"})
        self.assertFalse(is_err)
        self.assertEqual(intent_res["setting"], "accessibility")

        nlist_res, is_err = self._call_tool(27, "android_notifications", {"action": "list"})
        self.assertFalse(is_err)
        self.assertEqual(nlist_res["count"], 1)

        nreply_res, is_err = self._call_tool(28, "android_notifications", {
            "action": "reply",
            "key": "0|com.google.android.apps.messaging|1|null|101",
            "reply_text": "Yes, 3 PM works!",
        })
        self.assertFalse(is_err)
        self.assertEqual(nreply_res["action"], "reply")

        # 13. Proactive Personal & Career Assistant tools (history, vip_rules, contacts, calendar, alarms, location, comms, memory)
        nhist_res, is_err = self._call_tool(29, "android_notifications", {"action": "history", "query": "Principal"})
        self.assertFalse(is_err)
        self.assertEqual(nhist_res["count"], 1)

        vip_res, is_err = self._call_tool(30, "android_notifications", {
            "action": "vip_rules",
            "rule_action": "add",
            "rule_id": "vip_outlook",
            "name": "Outlook Principal",
            "package_contains": "outlook",
            "wake_ai": True,
        })
        self.assertFalse(is_err)
        self.assertEqual(vip_res["rule"]["id"], "vip_outlook")

        ct_res, is_err = self._call_tool(31, "android_contacts", {"action": "search", "query": "Marcus"})
        self.assertFalse(is_err)
        self.assertEqual(ct_res["contacts"][0]["name"], "Marcus Rivera")

        cal_res, is_err = self._call_tool(32, "android_device_calendar", {"action": "events", "days_ahead": 2})
        self.assertFalse(is_err)
        self.assertEqual(cal_res["count"], 2)

        alm_res, is_err = self._call_tool(33, "android_alarms", {
            "action": "schedule_exact",
            "alarm_id": "morning_brief",
            "hour": 6,
            "minute": 45,
            "repeat_daily": True,
        })
        self.assertFalse(is_err)
        self.assertTrue(alm_res["alarm"]["repeat_daily"])

        loc_res, is_err = self._call_tool(34, "android_location", {"fresh": False})
        self.assertFalse(is_err)
        self.assertAlmostEqual(loc_res["latitude"], 40.6892, places=3)

        sms_res, is_err = self._call_tool(35, "android_comms_history", {"kind": "sms", "limit": 5})
        self.assertFalse(is_err)
        self.assertEqual(sms_res["count"], 1)

        calls_res, is_err = self._call_tool(36, "android_comms_history", {"kind": "calls", "missed_only": True})
        self.assertFalse(is_err)
        self.assertEqual(calls_res["calls"][0]["type"], "missed")

        # Real SQLite FTS5 Second Brain memory lifecycle
        mem_up, is_err = self._call_tool(37, "android_memory", {
            "action": "upsert",
            "category": "career_win",
            "key": "epic_hall_pass_launch",
            "title": "Launched Epic Hall Pass",
            "content": "Built and rolled out digital hall pass system for EPIC High School South.",
            "tags": ["edtech", "leadership"],
        })
        self.assertFalse(is_err)
        mem_id = mem_up["memory"]["id"]
        self.assertTrue(os.path.isfile(mem_up["snapshot_path"]))

        self._call_tool(38, "android_memory", {
            "action": "upsert",
            "category": "commitment",
            "title": "Send Baseline B comparison",
            "content": "Share 12th grade baseline delta table with AP.",
            "due_at": "2026-11-26",
        })

        mem_search, is_err = self._call_tool(39, "android_memory", {
            "action": "search",
            "query": "Hall Pass",
        })
        self.assertFalse(is_err)
        self.assertGreaterEqual(mem_search["count"], 1)

        mem_digest, is_err = self._call_tool(40, "android_memory", {"action": "briefing_digest"})
        self.assertFalse(is_err)
        self.assertEqual(len(mem_digest["recent_career_wins"]), 1)
        self.assertEqual(len(mem_digest["open_commitments"]), 1)

        mem_del, is_err = self._call_tool(41, "android_memory", {"action": "delete", "id": mem_id})
        self.assertFalse(is_err)
        self.assertEqual(mem_del["deleted"], 1)

    def test_error_handling(self):
        # Unknown method
        err_resp = self._rpc({"jsonrpc": "2.0", "id": 100, "method": "nonexistent/method"})
        self.assertEqual(err_resp["error"]["code"], -32601)

        # Unknown tool
        bad_tool = self._rpc({
            "jsonrpc": "2.0",
            "id": 101,
            "method": "tools/call",
            "params": {"name": "no_such_tool", "arguments": {}},
        })
        self.assertEqual(bad_tool["error"]["code"], -32602)

        # Malformed JSON
        self.proc.stdin.write("{not valid json\n")
        self.proc.stdin.flush()
        parse_err = json.loads(self.proc.stdout.readline())
        self.assertEqual(parse_err["error"]["code"], -32700)


class TestPackSeedSkills(unittest.TestCase):
    def test_pack_seed_includes_nested_skills(self):
        bundle_dir = os.path.join(REPO_ROOT, "modules", "core", "bundle")
        if bundle_dir not in sys.path:
            sys.path.insert(0, bundle_dir)
        import pack_seed  # noqa: E402

        src_seed = os.path.join(REPO_ROOT, "modules", "core", "seed")
        tmp_out = tempfile.mkdtemp(prefix="agy_seed_test_")
        try:
            copied = pack_seed.pack_seed(src_seed, tmp_out)
            self.assertIn("AGENTS.md", copied)
            for skill in (
                "android-device",
                "android-browser",
                "android-daemon",
                "android-phone-agent",
                "executive-assistant",
                "career-edtech-copilot",
            ):
                rel = f"skills/{skill}/SKILL.md"
                self.assertIn(rel, copied)
                full = os.path.join(tmp_out, "skills", skill, "SKILL.md")
                self.assertTrue(os.path.isfile(full))
                with open(full, "r", encoding="utf-8") as f:
                    text = f.read()
                self.assertTrue(text.startswith("---\n"), f"{rel} missing YAML frontmatter")
                self.assertIn(f"name: {skill}", text)
        finally:
            shutil.rmtree(tmp_out, ignore_errors=True)


class TestEnvStageHygiene(unittest.TestCase):
    def test_sanitize_stage_strips_bytecode_and_normalizes_crlf(self):
        scripts_dir = os.path.join(ENV_DIR, "scripts")
        if scripts_dir not in sys.path:
            sys.path.insert(0, scripts_dir)
        import sanitize_stage  # noqa: E402
        from pathlib import Path

        tmp = tempfile.mkdtemp(prefix="agy_sanitize_test_")
        try:
            root = Path(tmp)
            script_file = root / "bin" / "hello.sh"
            script_file.parent.mkdir(parents=True, exist_ok=True)
            script_file.write_bytes(b"#!/usr/bin/env bash\r\necho hi\r\n")

            bin_file = root / "lib" / "native.so"
            bin_file.parent.mkdir(parents=True, exist_ok=True)
            raw_elf = b"\x7fELF\x02\x01\x01\x00\r\nPAYLOAD"
            bin_file.write_bytes(raw_elf)

            pycache_dir = root / "lib" / "daemon" / "__pycache__"
            pycache_dir.mkdir(parents=True, exist_ok=True)
            (pycache_dir / "executor.cpython-312.pyc").write_bytes(b"\x00pyc")
            stray_pyc = root / "stray.pyc"
            stray_pyc.write_bytes(b"\x00pyc")

            removed, normalized = sanitize_stage.sanitize_tree(root)
            self.assertGreaterEqual(removed, 2)
            self.assertEqual(normalized, 1)
            self.assertEqual(script_file.read_bytes(), b"#!/usr/bin/env bash\necho hi\n")
            self.assertEqual(bin_file.read_bytes(), raw_elf)
            self.assertFalse(pycache_dir.exists())
            self.assertFalse(stray_pyc.exists())
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_env_sources_have_no_crlf_or_pycache(self):
        crlf_files = []
        pycache_hits = []
        for sub in ("pkg", "overlay"):
            base = os.path.join(ENV_DIR, sub)
            for r, dirs, files in os.walk(base):
                if "__pycache__" in dirs:
                    pycache_hits.append(os.path.join(r, "__pycache__"))
                for fn in files:
                    p = os.path.join(r, fn)
                    if fn.endswith((".pyc", ".pyo")):
                        pycache_hits.append(p)
                        continue
                    with open(p, "rb") as f:
                        data = f.read()
                    if b"\x00" not in data[:8192] and b"\r\n" in data:
                        crlf_files.append(p)
        self.assertEqual(pycache_hits, [], f"Bytecode artifacts found in env sources: {pycache_hits}")
        self.assertEqual(crlf_files, [], f"CRLF files found in env sources: {crlf_files}")


class TestCodeServerX86AddonRepair(unittest.TestCase):
    def _load_code_server_module(self):
        import importlib.machinery
        import importlib.util

        script_path = os.path.join(ENV_DIR, "overlay", "bin", "agy-code-server")
        loader = importlib.machinery.SourceFileLoader("agy_code_server_mod", script_path)
        spec = importlib.util.spec_from_loader("agy_code_server_mod", loader)
        mod = importlib.util.module_from_spec(spec)
        loader.exec_module(mod)
        return mod

    def _make_fake_elf(self, machine, payload):
        import struct

        hdr = b"\x7fELF" + (b"\x00" * 14) + struct.pack("<H", machine)
        return hdr + payload

    def test_repair_replaces_same_arch_glibc_x86_64_with_android_bionic(self):
        mod = self._load_code_server_module()
        tmp = tempfile.mkdtemp(prefix="agy_cs_addon_test_")
        try:
            cs_root = os.path.join(tmp, "code-server")
            nm = os.path.join(cs_root, "lib", "vscode", "node_modules")
            top_addon = os.path.join(nm, "@vscode", "sqlite3", "build", "Release", "vscode-sqlite3.node")
            pnpm_bionic = os.path.join(
                nm,
                ".pnpm",
                "@vscode+sqlite3@5.1.12",
                "node_modules",
                "@vscode",
                "sqlite3",
                "build",
                "Release",
                "vscode-sqlite3.node",
            )
            pnpm_glibc_bad = os.path.join(
                nm,
                ".pnpm",
                "@koromix+koffi@3.2.1",
                "node_modules",
                "@koromix",
                "koffi",
                "koffi.node",
            )
            os.makedirs(os.path.dirname(top_addon), exist_ok=True)
            os.makedirs(os.path.dirname(pnpm_bionic), exist_ok=True)
            os.makedirs(os.path.dirname(pnpm_glibc_bad), exist_ok=True)

            arch = mod.ARCH_MAP.get(os.uname().machine, "x86_64")
            want_machine = mod.MACHINE_MAP[arch]
            glibc_bytes = self._make_fake_elf(want_machine, b"\x00libstdc++.so.6\x00libc.so.6\x00")
            bionic_bytes = self._make_fake_elf(want_machine, b"\x00Android\x00libc++_shared.so\x00libc.so\x00")

            with open(top_addon, "wb") as f:
                f.write(glibc_bytes)
            with open(pnpm_bionic, "wb") as f:
                f.write(bionic_bytes)
            with open(pnpm_glibc_bad, "wb") as f:
                f.write(glibc_bytes)

            self.assertFalse(mod.is_android_bionic_elf(top_addon, want_machine))
            self.assertTrue(mod.is_android_bionic_elf(pnpm_bionic, want_machine))

            fixed = mod.repair_native_addons({"cs_root": cs_root})
            self.assertEqual(fixed, 1)
            self.assertTrue(mod.is_android_bionic_elf(top_addon, want_machine))
            self.assertEqual(mod.repair_native_addons({"cs_root": cs_root}), 0)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_measure_memory_kb_ignores_shell_command_strings(self):
        mod = self._load_code_server_module()
        # Even if a bash command line references code-server and 127.0.0.1:18080,
        # measure_memory_kb must never match our own PID or parent shell PID.
        _, pids = mod.measure_memory_kb(18080)
        self.assertNotIn(os.getpid(), pids)
        self.assertNotIn(os.getppid(), pids)


class TestPkgResolverAndRootFallback(unittest.TestCase):
    def test_pkg_resolver_separates_depends_and_predepends_with_comma(self):
        tmp = tempfile.mkdtemp(prefix="agy_pkg_res_test_")
        try:
            pkg_lib = os.path.join(ENV_DIR, "pkg", "lib")
            pkg_root = os.path.join(tmp, "pkg_root")
            idx_dir = os.path.join(pkg_root, "index")
            db_dir = os.path.join(pkg_root, "installed")
            os.makedirs(idx_dir, exist_ok=True)
            os.makedirs(db_dir, exist_ok=True)
            os.makedirs(os.path.join(pkg_root, "tmp"), exist_ok=True)
            # 11 TSV columns (index.awk):
            # Package Version Architecture Essential Depends Pre-Depends Provides Conflicts Filename Size SHA256
            tsv = (
                "zstd\t1.5.6\taarch64\t\t\t\t\t\tzstd.deb\t10\taaa\n"
                "openssl\t1:4.1.1\taarch64\t\t\t\t\t\topenssl.deb\t20\tbbb\n"
                "python\t3.14.0\taarch64\t\tzstd\topenssl (>= 1:4.1.1)\t\t\tpython.deb\t30\tccc\n"
            )
            with open(os.path.join(idx_dir, "repo.0.tsv"), "w", encoding="utf-8") as f:
                f.write(tsv)
            cmd = (
                f'PKG_LIB="{pkg_lib}"; PKG_ROOT="{pkg_root}"; PKG_INDEX="{idx_dir}"; PKG_DB="{db_dir}"; '
                '. "$PKG_LIB/util.sh"; . "$PKG_LIB/db.sh"; . "$PKG_LIB/version.sh"; '
                '. "$PKG_LIB/index.sh"; . "$PKG_LIB/resolver.sh"; '
                'resolve python'
            )
            proc = subprocess.run(
                ["bash", "-c", cmd],
                capture_output=True,
                text=True,
                timeout=15,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            order = [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()]
            self.assertEqual(order, ["zstd", "openssl", "python"])
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_shizuku_exec_piped_su_fallback_and_prefer_root(self):
        import importlib.machinery
        import importlib.util

        script_path = os.path.join(ENV_DIR, "overlay", "bin", "agy-mcp-android")
        loader = importlib.machinery.SourceFileLoader("agy_mcp_android_su_test", script_path)
        spec = importlib.util.spec_from_loader("agy_mcp_android_su_test", loader)
        mod = importlib.util.module_from_spec(spec)
        loader.exec_module(mod)

        tmp = tempfile.mkdtemp(prefix="agy_su_test_")
        orig_env = {k: os.environ.get(k) for k in ("AGY_RISH_BIN", "AGY_ADB_BIN", "AGY_SU_BIN", "AGY_PREFER_ROOT")}
        try:
            fake_rish = os.path.join(tmp, "rish")
            fake_adb = os.path.join(tmp, "adb")
            fake_su = os.path.join(tmp, "su")
            sh_path = shutil.which("sh") or "/system/bin/sh"
            with open(fake_rish, "w", encoding="utf-8") as f:
                f.write(f"#!{sh_path}\necho 'Server is not running' >&2\nexit 1\n")
            with open(fake_adb, "w", encoding="utf-8") as f:
                f.write(f"#!{sh_path}\necho 'no devices/emulators found' >&2\nexit 1\n")
            with open(fake_su, "w", encoding="utf-8") as f:
                # Verify stdin is NOT a tty (DEVNULL piped-fd safe on Android 17 Binder)
                f.write(f"#!{sh_path}\nif [ -t 0 ]; then echo 'TTY_ERROR' >&2; exit 9; fi\necho \"ROOT:$2\"\nexit 0\n")
            for p in (fake_rish, fake_adb, fake_su):
                os.chmod(p, 0o755)

            os.environ["AGY_RISH_BIN"] = fake_rish
            os.environ["AGY_ADB_BIN"] = fake_adb
            os.environ["AGY_SU_BIN"] = fake_su
            os.environ.pop("AGY_PREFER_ROOT", None)

            # 1. Fallback to piped-fd su when rish + adb fail on rooted device
            res = mod.handle_shizuku_exec({"command": "id"})
            self.assertTrue(res["ok"], res)
            self.assertEqual(res["via"], "su_fallback")
            self.assertEqual(res["stdout"].strip(), "ROOT:id")

            # 2. Explicit prefer_root=True calls su directly
            res2 = mod.handle_shizuku_exec({"command": "whoami", "prefer_root": True})
            self.assertTrue(res2["ok"], res2)
            self.assertEqual(res2["via"], "su_root")
            self.assertEqual(res2["stdout"].strip(), "ROOT:whoami")

            # 3. Non-root device (AGY_SU_BIN points to nonexistent path): clean failure
            os.environ["AGY_SU_BIN"] = os.path.join(tmp, "missing_su")
            res3 = mod.handle_shizuku_exec({"command": "id"})
            self.assertFalse(res3["ok"])
            self.assertEqual(res3["via"], "adb_fallback")
        finally:
            for k, v in orig_env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
