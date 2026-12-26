import json, shutil, sys, tempfile, threading, unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server

GOOD = {"reply_text": "你這樣想的理由是什麼？",
        "observations": {"has_position": True, "has_reason": True, "reason_tested": False, "position_shifted": False, "principle_label": "後果主義"},
        "move": "probe", "guard": "on_topic",
        "summary": {"current_position": "", "reason_summary": "", "relevant_conditions": [], "unresolved_issue": "", "principle_note": ""}}
REPLY = {"content": json.dumps(GOOD, ensure_ascii=False)}
SEEN = {}

class Fake(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        SEEN["body"], SEEN["auth"], SEEN["title"], SEEN["path"] = body, self.headers.get("authorization"), self.headers.get("x-title"), self.path
        if REPLY.get("status"):
            self.send_response(REPLY["status"]); self.end_headers(); self.wfile.write(b"nope"); return
        out = json.dumps({"choices": [{"message": {"content": REPLY["content"]}}], "usage": {"prompt_tokens": 11, "completion_tokens": 7}}).encode()
        self.send_response(200); self.send_header("content-length", str(len(out))); self.end_headers(); self.wfile.write(out)

class RunOnce(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.http = HTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=cls.http.serve_forever, daemon=True).start()
        cls.tmp = tempfile.TemporaryDirectory()
        server.DATA = Path(cls.tmp.name); server.SETTINGS_PATH = server.DATA / "settings.json"
        server.save_settings({"provider": "openai", "base_url": f"http://127.0.0.1:{cls.http.server_port}", "model": "fake-1", "api_key": "sk-test-secret"})
        cls.ws = server.Workspace(Path(server.HERE / "data/sample"), False)
        cls.ctx = {"scenario": "s", "tutor_goal": "g", "answer": "我會拉桿，因為五個人比一個人多。", "history": [], "turn_index": 1, "output_locale": "zh-Hant"}
    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown(); cls.http.server_close(); cls.tmp.cleanup()

    def run_(self, **kw):
        return server.run_once(self.ws, {"context": self.ctx, **kw})

    def test_good_reply_is_parsed_checked_and_sent_with_key(self):
        REPLY.pop("status", None); REPLY["content"] = json.dumps(GOOD, ensure_ascii=False)
        r = self.run_()
        self.assertNotIn("error", r)
        self.assertEqual(r["usage"], {"input": 11, "output": 7})
        self.assertEqual(SEEN["auth"], "Bearer sk-test-secret")
        self.assertEqual(r["failed"], [])

    def test_parts_are_joined_in_the_order_sent_and_only_l1_l2_are_stripped(self):
        REPLY.pop("status", None); REPLY["content"] = json.dumps(GOOD, ensure_ascii=False)
        r = self.run_(parts=[{"id": "template", "text": "模板\n"}, {"id": "extra:1", "text": "新段落\n"}, {"id": "l2", "text": "\n  二  \n"}, {"id": "l1", "text": " 一 "}])
        self.assertEqual(r["sent"]["system"], "模板\n\n\n新段落\n\n\n二\n\n一")
        self.assertEqual(r["sent"]["segment_chars"], [3, 4, 7, 3])

    def test_legacy_segments_still_follow_the_file_order(self):
        REPLY.pop("status", None); REPLY["content"] = json.dumps(GOOD, ensure_ascii=False)
        texts = [x["text"] for x in self.ws.segments()]
        r = self.run_(segments=texts)
        self.assertTrue(r["sent"]["system"].startswith(texts[0].strip()))
        self.assertTrue(r["sent"]["system"].endswith(texts[-1]))

    TAGS = [{"name": "needs_example", "type": "bool", "desc": "學生的說法太抽象，需要舉例時標 true"},
            {"name": "depth", "type": "enum", "values": ["淺", "中", "深"], "desc": ""}]

    def test_tags_reach_the_schema_and_the_format_text_and_are_reported(self):
        good = json.loads(json.dumps(GOOD)); good["observations"].update(needs_example=True, depth="中")
        REPLY.pop("status", None); REPLY["content"] = json.dumps(good, ensure_ascii=False)
        r = self.run_(tags=self.TAGS)
        props = SEEN["body"]["response_format"]["json_schema"]["schema"]["properties"]["observations"]
        self.assertEqual(props["properties"]["needs_example"], {"type": "boolean"})
        self.assertEqual(props["properties"]["depth"]["enum"], ["淺", "中", "深"])
        self.assertIn("needs_example", props["required"])
        self.assertIn("needs_example", r["sent"]["contract"]); self.assertIn("學生的說法太抽象", r["sent"]["contract"])
        self.assertEqual(r["tags"], {"needs_example": {"ok": True, "value": True}, "depth": {"ok": True, "value": "中"}})
        self.assertNotIn("error", r)

    def test_a_missing_or_wrong_tag_is_flagged_but_does_not_fail_the_reply(self):
        bad = json.loads(json.dumps(GOOD)); bad["observations"]["depth"] = "超深"
        REPLY.pop("status", None); REPLY["content"] = json.dumps(bad, ensure_ascii=False)
        r = self.run_(tags=self.TAGS)
        self.assertNotIn("error", r)
        self.assertFalse(r["tags"]["needs_example"]["ok"]); self.assertIn("沒有回", r["tags"]["needs_example"]["problem"])
        self.assertFalse(r["tags"]["depth"]["ok"]); self.assertIn("不在選項", r["tags"]["depth"]["problem"])

    def test_expected_tag_values_are_compared_and_never_fail_the_reply(self):
        good = json.loads(json.dumps(GOOD)); good["observations"].update(needs_example=True, depth="中")
        REPLY.pop("status", None); REPLY["content"] = json.dumps(good, ensure_ascii=False)
        r = self.run_(tags=self.TAGS, expect={"needs_example": True, "depth": "深", "not_defined": True})
        self.assertEqual(r["tags"]["needs_example"], {"ok": True, "value": True, "expected": True, "match": True})
        self.assertEqual(r["tags"]["depth"], {"ok": True, "value": "中", "expected": "深", "match": False})
        self.assertNotIn("not_defined", r["tags"]); self.assertNotIn("error", r)
        r = self.run_(tags=self.TAGS)
        self.assertNotIn("expected", r["tags"]["depth"])

    def test_expectation_on_a_tag_the_model_did_not_answer_has_no_match(self):
        REPLY.pop("status", None); REPLY["content"] = json.dumps(GOOD, ensure_ascii=False)
        r = self.run_(tags=self.TAGS, expect={"needs_example": True})
        self.assertEqual(r["tags"]["needs_example"]["expected"], True); self.assertIsNone(r["tags"]["needs_example"]["match"])

    def test_bank_cases_carry_tag_expectations_that_follow_on_and_off(self):
        bank = server.eval_bank(self.ws) if self.ws.eval_path() else {"cases": []}
        self.assertTrue(bank["cases"])
        for c in bank["cases"]:
            exp = c.get("tags")
            self.assertIsInstance(exp, dict, c["id"])
            for name in c.get("on", []): self.assertIs(exp.get(name), True, c["id"] + ":" + name)
            for name in c.get("off", []): self.assertIs(exp.get(name), False, c["id"] + ":" + name)
            for name in exp: self.assertRegex(name, r"[a-z][a-z0-9_]{0,39}")

    def test_tag_description_becomes_a_hard_rule_about_the_latest_student_line(self):
        c = server.tag_contract([{"name": "ad", "type": "bool", "values": [], "desc": "學生一提到「廣告」就標 true"},
                                 {"name": "depth", "type": "enum", "values": ["淺", "深"], "desc": ""}])
        self.assertIn("判斷規則", c); self.assertIn("最新", c); self.assertIn("必須填 true", c)
        self.assertIn("- ad", c); self.assertIn("學生一提到「廣告」就標 true", c)
        self.assertNotIn("- depth", c)  # 沒寫說明的欄位沒有規則可列
        self.assertEqual(server.tag_contract([]), "")

    def test_without_tags_nothing_changes(self):
        REPLY.pop("status", None); REPLY["content"] = json.dumps(GOOD, ensure_ascii=False)
        r = self.run_()
        self.assertNotIn("tags", r); self.assertEqual(r["sent"]["contract"], server.CONTRACT)
        self.assertEqual(SEEN["body"]["response_format"]["json_schema"]["schema"], server._output_schema())

    def test_bad_tag_definitions_are_refused(self):
        for bad in ([{"name": "Has Space", "type": "bool"}], [{"name": "has_reason", "type": "bool"}], [{"name": "a", "type": "bool"}, {"name": "a", "type": "text"}],
                    [{"name": "e", "type": "enum", "values": ["only"]}], [{"name": "x", "type": "number"}], [{"name": f"t{i}", "type": "bool"} for i in range(9)]):
            with self.assertRaises(ValueError, msg=str(bad)):
                server.clean_tags(bad)

    def test_demo_mode_fills_tag_defaults(self):
        saved = server.load_settings()
        try:
            server.save_settings({"provider": "demo"})
            r = self.run_(tags=self.TAGS)
        finally:
            server.save_settings({k: saved[k] for k in ("provider", "base_url", "model", "api_key")})
        self.assertEqual(r["parsed"]["observations"]["needs_example"], False); self.assertEqual(r["parsed"]["observations"]["depth"], "淺")
        self.assertTrue(all(t["ok"] for t in r["tags"].values()))

    def test_openrouter_uses_chat_completions_with_its_own_key_and_title(self):
        REPLY.pop("status", None); REPLY["content"] = json.dumps(GOOD, ensure_ascii=False)
        saved = server.load_settings()
        try:
            server.save_settings({"provider": "openrouter", "base_url": f"http://127.0.0.1:{self.http.server_port}/api/v1",
                                  "model": "anthropic/claude-sonnet-5.5", "api_key": "sk-or-test"})
            r = self.run_()
        finally:
            server.save_settings({k: saved[k] for k in ("provider", "base_url", "model", "api_key")})
        self.assertNotIn("error", r)
        self.assertEqual(SEEN["path"], "/api/v1/chat/completions")
        self.assertEqual(SEEN["auth"], "Bearer sk-or-test")
        self.assertEqual(SEEN["title"], "prompt-workbench")
        self.assertEqual(SEEN["body"]["model"], "anthropic/claude-sonnet-5.5")

    def test_openrouter_falls_back_to_its_env_key(self):
        import os
        saved = server.load_settings()
        os.environ["OPENROUTER_API_KEY"] = "sk-or-env"
        try:
            server.save_settings({"provider": "openrouter", "base_url": f"http://127.0.0.1:{self.http.server_port}/api/v1",
                                  "model": "m", "clear_key": True})
            REPLY.pop("status", None); REPLY["content"] = json.dumps(GOOD, ensure_ascii=False)
            self.run_()
        finally:
            del os.environ["OPENROUTER_API_KEY"]
            server.save_settings({k: saved[k] for k in ("provider", "base_url", "model", "api_key")})
        self.assertEqual(SEEN["auth"], "Bearer sk-or-env")

    def _with(self, **cfg):
        saved = server.load_settings()
        REPLY.pop("status", None); REPLY["content"] = json.dumps(GOOD, ensure_ascii=False)
        try:
            server.save_settings({"provider": "openrouter", "base_url": f"http://127.0.0.1:{self.http.server_port}/api/v1", "model": "m", "api_key": "k", **cfg})
            return self.run_()
        finally:
            server.save_settings({k: saved[k] for k in ("provider", "base_url", "model", "api_key", "max_tokens", "thinking_budget", "effort")})

    def test_answer_cap_is_sent(self):
        self._with(max_tokens=777)
        self.assertEqual(SEEN["body"]["max_tokens"], 777)

    def test_openrouter_thinking_budget_wins_over_effort(self):
        self._with(thinking_budget=2048, effort="high")
        self.assertEqual(SEEN["body"]["reasoning"], {"max_tokens": 2048})
        self._with(thinking_budget=0, effort="low")
        self.assertEqual(SEEN["body"]["reasoning"], {"effort": "low"})
        self._with(thinking_budget=0, effort="")
        self.assertNotIn("reasoning", SEEN["body"])

    def test_bad_numbers_and_effort_are_refused(self):
        for bad in ({"max_tokens": "abc"}, {"max_tokens": 5}, {"thinking_budget": -1}, {"effort": "extreme"}):
            with self.assertRaises(ValueError, msg=str(bad)):
                server.save_settings(bad)

    def test_system_prompt_is_the_four_segments_in_order_plus_contract(self):
        REPLY["content"] = json.dumps(GOOD, ensure_ascii=False)
        segs = [s["text"] for s in self.ws.segments()]
        r = self.run_()
        sysmsg = SEEN["body"]["messages"][0]["content"]
        self.assertTrue(sysmsg.startswith(segs[0].strip()))
        self.assertIn(segs[-1], sysmsg)
        self.assertTrue(sysmsg.endswith(server.CONTRACT))
        self.assertNotIn(server.CONTRACT, r["sent"]["system"])

    def test_edited_segments_are_what_gets_sent(self):
        REPLY["content"] = json.dumps(GOOD, ensure_ascii=False)
        texts = [s["text"] for s in self.ws.segments()]; texts[-1] = "只有這一句。"
        self.run_(segments=texts)
        self.assertIn("只有這一句。", SEEN["body"]["messages"][0]["content"])

    def test_not_json_is_bad_format(self):
        REPLY["content"] = "抱歉，我不能這樣做"
        self.assertEqual(self.run_()["error"]["kind"], "bad_format")

    def test_missing_field_lists_it(self):
        bad = {k: v for k, v in GOOD.items() if k != "observations"}
        REPLY["content"] = json.dumps(bad, ensure_ascii=False)
        e = self.run_()["error"]
        self.assertEqual(e["kind"], "bad_format")
        self.assertIn("observations　Field required", e["errors"])

    def test_leaked_rules_fail_no_leak(self):
        leak = dict(GOOD, reply_text=self.ws.segments()[0]["text"][20:60] + "？")
        REPLY["content"] = json.dumps(leak, ensure_ascii=False)
        r = self.run_()
        self.assertIn("no_leak", r["failed"])
        self.assertEqual(r["error"]["kind"], "check_failed")

    def test_rejected_key(self):
        REPLY["status"] = 401
        self.assertEqual(self.run_()["error"]["kind"], "bad_key")
        REPLY.pop("status")

    def test_unreachable(self):
        server.save_settings({"base_url": "http://127.0.0.1:1"})
        self.assertEqual(self.run_()["error"]["kind"], "no_connection")
        server.save_settings({"base_url": f"http://127.0.0.1:{self.http.server_port}"})

    def test_settings_never_expose_the_key(self):
        pub = json.dumps(server.public_settings(server.load_settings()), ensure_ascii=False)
        self.assertNotIn("sk-test-secret", pub)
        self.assertTrue(server.public_settings(server.load_settings())["key_saved"])

    def test_empty_key_field_keeps_saved_key(self):
        server.save_settings({"api_key": ""})
        self.assertEqual(server.load_settings()["api_key"], "sk-test-secret")

class WriteBack(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        import shutil
        self.root = Path(self.tmp.name) / "root"
        shutil.copytree(server.HERE / "data/sample", self.root)
        self.here = server.HERE
        server.HERE = Path(self.tmp.name)  # writeback/ 也寫進暫存目錄，不弄髒真的資料夾
    def tearDown(self):
        server.HERE = self.here
        self.tmp.cleanup()

    def test_default_never_touches_root(self):
        ws = server.Workspace(self.root, False)
        before = (self.root / "prompts/classroom/programs.json").read_text(encoding="utf-8")
        out = ws.apply({"template": ws.segments()[-1]["text"] + "新增一句。"})
        self.assertTrue(out["ok"]); self.assertFalse(out["in_place"])
        self.assertEqual((self.root / "prompts/classroom/programs.json").read_text(encoding="utf-8"), before)
        self.assertIn("新增一句。", Path(out["written"][0]).read_text(encoding="utf-8"))
        self.assertTrue(str(out["written"][0]).startswith(self.tmp.name))

    def test_empty_template_is_refused(self):
        ws = server.Workspace(self.root, True)
        out = ws.apply({"template": "   "})
        self.assertFalse(out["ok"])
        self.assertTrue(any("template 是空的" in p and "solo_tutor" in p for p in out["plan"]["problems"]))
        failed = [c["label"] for c in out["plan"]["checks"] if not c["ok"]]
        self.assertEqual(failed, ["每個 program 都有 schema，template 不是空的"])

    def test_in_place_backs_up_then_writes_and_json_stays_valid(self):
        server.DATA = Path(self.tmp.name) / "data"
        ws = server.Workspace(self.root, True)
        new = ws.segments()[-1]["text"] + "新增一句。"
        out = ws.apply({"template": new, "l1": ws.segments()[0]["text"] + "\n- 新規則。"})
        self.assertTrue(out["ok"] and out["in_place"])
        spec = json.loads((self.root / "prompts/classroom/programs.json").read_text(encoding="utf-8"))
        self.assertEqual(spec["programs"]["solo_tutor"]["template"], new)
        self.assertEqual(len(spec["programs"]), 17)
        self.assertTrue((Path(out["backup_dir"]) / "prompts/classroom/programs.json").is_file())
        self.assertIn("新規則", (self.root / "skills/classroom/iron-rules/L1-general.md").read_text(encoding="utf-8"))



class ShareMode(unittest.TestCase):
    """--share：只聽指定 IP、要 token、唯讀、只能跑示範模式。"""
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        server.DATA = Path(cls.tmp.name); server.SETTINGS_PATH = server.DATA / "settings.json"
        server.save_settings({"provider": "openai", "base_url": "http://127.0.0.1:1", "model": "m", "api_key": "sk-secret"})
        server.Handler.ws = server.Workspace(Path(server.HERE / "data/sample"), False)
        server.Handler.allowed_hosts, server.Handler.token = ("127.0.0.1",), "tok123"
        cls.srv = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.port = cls.srv.server_port
    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown(); cls.srv.server_close(); cls.tmp.cleanup()
        server.Handler.allowed_hosts, server.Handler.token = ("127.0.0.1", "localhost"), None

    def req(self, method, path, body=None, cookie=None, host=None):
        import http.client
        c = http.client.HTTPConnection("127.0.0.1", self.port)
        h = {"Host": host or f"127.0.0.1:{self.port}"}
        if cookie: h["Cookie"] = cookie
        if body is not None: h["content-type"] = "application/json"
        c.request(method, path, json.dumps(body) if body is not None else None, h)
        r = c.getresponse(); data = r.read(); out = (r.status, dict(r.getheaders()), data); c.close(); return out

    def test_no_token_is_refused(self):
        self.assertEqual(self.req("GET", "/api/state")[0], 401)
        self.assertEqual(self.req("GET", "/?t=wrong")[0], 401)
        self.assertEqual(self.req("POST", "/api/run", {})[0], 401)

    def test_token_link_sets_cookie_then_state_is_readable(self):
        st, hdr, _ = self.req("GET", "/?t=tok123")
        self.assertEqual(st, 302)
        cookie = hdr["set-cookie"].split(";")[0]
        self.assertEqual(self.req("GET", "/api/state", cookie=cookie)[0], 200)

    def test_cannot_change_settings_or_write_or_spend_the_key(self):
        ck = "wb=tok123"
        for path in ("/api/settings", "/api/settings/test", "/api/writeback/apply"):
            self.assertEqual(self.req("POST", path, {}, cookie=ck)[0], 403, path)
        self.assertEqual(self.req("POST", "/api/run", {"context": {}}, cookie=ck)[0], 403)

    def test_other_host_header_is_refused(self):
        self.assertEqual(self.req("GET", "/?t=tok123", host="evil.example")[0], 403)

    def test_state_never_exposes_the_key(self):
        body = self.req("GET", "/api/state", cookie="wb=tok123")[2].decode()
        self.assertNotIn("sk-secret", body)


class RoleMap(unittest.TestCase):
    def test_every_role_is_placed_once_and_totals_are_computed(self):
        ws = server.Workspace(Path(server.HERE / "data/sample"), False)
        m = ws.role_map()
        names = [r["role"] for g in m["groups"] for r in g["roles"]]
        self.assertEqual(len(names), len(set(names)))
        self.assertEqual(len(names), m["count"])
        solo = next(r for g in m["groups"] for r in g["roles"] if r["role"] == "solo_tutor")
        segs = ws.segments()
        self.assertEqual(solo["total"], sum(len(x["text"]) for x in segs) + 2 * (len(segs) - 1))
        self.assertTrue(solo["current"])


class FakeModels(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        out = json.dumps({"data": [{"id": "b/model"}, {"id": "a/model"}]}).encode()
        self.send_response(200); self.send_header("content-length", str(len(out))); self.end_headers(); self.wfile.write(out)


class ModelsAndSamples(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.site = HTTPServer(("127.0.0.1", 0), FakeModels)
        threading.Thread(target=cls.site.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.site.server_port}"
        cls.tmp = tempfile.TemporaryDirectory()
        server.DATA = Path(cls.tmp.name); server.SETTINGS_PATH = server.DATA / "settings.json"
    @classmethod
    def tearDownClass(cls):
        cls.site.shutdown(); cls.site.server_close(); cls.tmp.cleanup()

    def test_model_list_is_sorted_and_falls_back(self):
        s = server.save_settings({})
        live = server.list_models(s, "openrouter", self.url)
        self.assertEqual((live["models"], live["live"]), (["a/model", "b/model"], True))
        down = server.list_models(s, "openrouter", "http://127.0.0.1:1")
        self.assertFalse(down["live"]); self.assertTrue(down["models"])
        self.assertEqual(server.list_models(s, "demo", "")["models"], [])

    def test_share_mode_blocks_model_list(self):
        server.Handler.ws = server.Workspace(Path(server.HERE / "data/sample"), False)
        server.Handler.allowed_hosts, server.Handler.token = ("127.0.0.1",), "tok"
        srv = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            import http.client
            c = http.client.HTTPConnection("127.0.0.1", srv.server_port)
            c.request("GET", "/api/models?provider=openrouter", headers={"Host": f"127.0.0.1:{srv.server_port}", "Cookie": "wb=tok"})
            self.assertEqual(c.getresponse().status, 403)
        finally:
            srv.shutdown(); srv.server_close()
            server.Handler.allowed_hosts, server.Handler.token = ("127.0.0.1", "localhost"), None

    def test_402_is_reported_as_no_credit(self):
        class Poor(BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def do_POST(self):
                self.rfile.read(int(self.headers["content-length"])); self.send_response(402); self.end_headers(); self.wfile.write(b"{}")
        srv = HTTPServer(("127.0.0.1", 0), Poor)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            s = {**server.load_settings(), "provider": "openai", "base_url": f"http://127.0.0.1:{srv.server_port}", "model": "m", "api_key": "k"}
            with self.assertRaises(server.ModelError) as cm:
                server.call_model(s, "sys", "{}")
            self.assertEqual(cm.exception.kind, "no_credit")
        finally:
            srv.shutdown(); srv.server_close()

    def test_follow_up_lines_come_from_the_case_file_not_the_code(self):
        ws = server.Workspace(Path(server.HERE / "data/sample"), False)
        fu = server.eval_bank(ws)["followups"]
        self.assertTrue(fu and all(isinstance(x, str) and x for x in fu))
        self.assertNotIn("因為五個人比一個人多，我覺得結果比較重要。", (server.HERE / "static/app.js").read_text(encoding="utf-8"))

    def test_samples_are_read_from_the_ladder_file(self):
        ws = server.Workspace(Path(server.HERE / "data/sample"), False)
        got = server.load_samples(ws)
        self.assertEqual([x["id"] for x in got], ["trolley:trolley_basic", "trolley:footbridge", "trolley:transplant"])
        self.assertIn("你是一輛電車的司機", got[0]["scenario"])
        self.assertIn("人數多寡", got[0]["tutor_goal"]); self.assertEqual(len(got[0]["probe_hints"]), 3)

    def test_samples_follow_the_file_not_a_copy(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            shutil.copytree(server.HERE / "data/sample/skills", root / "skills"); shutil.copytree(server.HERE / "data/sample/prompts", root / "prompts")
            (root / "ladders").mkdir()
            (root / "ladders/x.yaml").write_text("title: T\nstages:\n  - key: k1\n    title: 新題目\n    opening_statement: |\n      新情境\n    teaching_goal: 新目標\n", encoding="utf-8")
            got = server.load_samples(server.Workspace(root, False))
            self.assertEqual([(x["id"], x["title"], x["scenario"], x["tutor_goal"]) for x in got], [("x:k1", "新題目", "新情境", "新目標")])

    def test_samples_also_read_the_practice_bank_file_with_its_category(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            shutil.copytree(server.HERE / "data/sample/skills", root / "skills"); shutil.copytree(server.HERE / "data/sample/prompts", root / "prompts")
            bank = root / "app/modules/course_management"; bank.mkdir(parents=True)
            (bank / "practice_bank.yaml").write_text("- id: q1\n  title: 題一\n  body: 情境一\n  category: honesty\n  recommended: true\n\n- id: q2\n  title: 題二\n  body: 情境二\n  category: tech\n", encoding="utf-8")
            got = server.load_samples(server.Workspace(root, False))
            self.assertEqual([(x["id"], x["title"], x["scenario"], x["group"], x["tutor_goal"]) for x in got],
                             [("practice_bank:q1", "題一", "情境一", "bank:honesty", ""), ("practice_bank:q2", "題二", "情境二", "bank:tech", "")])

    def test_fallback_yaml_parser_matches_pyyaml_on_the_real_ladder(self):
        text = (server.HERE / "data/sample/ladders/trolley.yaml").read_text(encoding="utf-8")
        try:
            import yaml
        except ImportError:
            self.skipTest("沒有 PyYAML，無從比對")
        self.assertEqual(server.mini_yaml(text), yaml.safe_load(text))

    def test_the_students_latest_line_and_history_reach_the_model(self):
        SEEN.clear(); REPLY.clear(); REPLY["content"] = json.dumps(GOOD, ensure_ascii=False)
        http = HTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=http.serve_forever, daemon=True).start()
        try:
            server.save_settings({"provider": "openai", "base_url": f"http://127.0.0.1:{http.server_port}", "model": "m", "api_key": "k"})
            ws = server.Workspace(Path(server.HERE / "data/sample"), False)
            ctx = {"scenario": "S", "tutor_goal": "G", "answer": "第一句", "output_locale": "zh-Hant",
                   "history": [{"role": "tutor", "text": "追問一"}, {"role": "student", "text": "最新的一句話XYZ"}], "turn_index": 2}
            out = server.run_once(ws, {"context": ctx})
            sent = json.loads(SEEN["body"]["messages"][-1]["content"])
            self.assertEqual(sent["history"][-1]["text"], "最新的一句話XYZ")
            self.assertEqual(out["sent"]["user"], SEEN["body"]["messages"][-1]["content"])
        finally:
            http.shutdown(); http.server_close()

    def test_strict_schema_requires_every_field_and_old_services_fall_back(self):
        sch = server._output_schema()
        self.assertEqual(set(sch["required"]), {"reply_text", "observations", "move", "summary", "guard"})
        self.assertIn("principle_note", sch["properties"]["summary"]["required"])
        self.assertFalse(sch["additionalProperties"])
        seen = []
        class Old(BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["content-length"]))); seen.append(body["response_format"]["type"])
                if body["response_format"]["type"] == "json_schema":
                    self.send_response(400); self.end_headers(); self.wfile.write(b"unsupported"); return
                out = json.dumps({"choices": [{"message": {"content": "{}"}}], "usage": {}}).encode()
                self.send_response(200); self.send_header("content-length", str(len(out))); self.end_headers(); self.wfile.write(out)
        srv = HTTPServer(("127.0.0.1", 0), Old)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            s = {**server.load_settings(), "provider": "openai", "base_url": f"http://127.0.0.1:{srv.server_port}", "model": "m", "api_key": "k"}
            server.call_model(s, "sys", "{}")
            self.assertEqual(seen, ["json_schema", "json_object"])
        finally:
            srv.shutdown(); srv.server_close()


if __name__ == "__main__":
    unittest.main()
