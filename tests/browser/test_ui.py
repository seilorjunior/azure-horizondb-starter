import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time
import unittest
import urllib.error
import urllib.request
import uuid
from urllib.parse import parse_qs
from playwright.sync_api import sync_playwright, expect, Error as PlaywrightError


AUTH_MODULE = """
export class InteractionRequiredAuthError extends Error {}
export class PublicClientApplication {
  async initialize() {}
  async loginPopup() {
    if (window.testAuthFailure) throw new Error('Sign-in was cancelled.');
    return {account: {homeAccountId: 'test-account'}};
  }
  async acquireTokenSilent() {
    if (window.testSessionExpired) throw new InteractionRequiredAuthError();
    return {accessToken: 'test-only-token'};
  }
  async clearCache() {}
}
"""


class BrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.playwright = sync_playwright().start()
        cls.engine = os.environ.get("BROWSER_ENGINE", "chromium")
        if cls.engine not in ("chromium", "firefox", "webkit"):
            raise RuntimeError("BROWSER_ENGINE must be chromium, firefox or webkit.")
        cls.browser = getattr(cls.playwright, cls.engine).launch(
            headless=True, slow_mo=250 if os.environ.get("LAB_DOCS_CAPTURE") == "true" else 0)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()

    def setUp(self):
        self.capture = os.environ.get("LAB_DOCS_CAPTURE") == "true"
        if self.capture and os.environ.get("BROWSER_BASE_URL"):
            raise RuntimeError("Documentation capture must use the owned fixture server, not an external app.")
        self.media = Path(__file__).resolve().parents[2] / "docs" / "images"
        if self.capture:
            self.media.mkdir(parents=True, exist_ok=True)
        self.context = self.browser.new_context(
            viewport={"width": 1440, "height": 1100},
            **({"record_video_dir": str(self.media),
                "record_video_size": {"width": 1280, "height": 980}} if self.capture else {}))
        self.page = self.context.new_page()
        self.notes = []
        self.fail_list = False
        self.unauthorized = False
        self.saves = 0
        self.saved_keys = {}
        self.cursors = {}
        self.reference = "11111111-1111-4111-8111-111111111111"
        # Network fixtures exist only in the browser test, never in the app.
        self.page.route("**/*@azure_msal-browser*", lambda route: route.fulfill(
            content_type="application/javascript", body=AUTH_MODULE))
        self.page.route("**/api/**", self.api)

    def tearDown(self):
        video = self.page.video if self.capture else None
        self.page.close()
        self.context.close()
        if video:
            video.save_as(self.media / "walkthrough.webm")
            video.delete()

    def api(self, route):
        request = route.request
        path = request.url.split("/api/", 1)[1]
        resource, _, query = path.partition("?")
        parameters = parse_qs(query)
        status = 200
        if path == "config":
            body = {"tenantId": self.reference, "clientId": self.reference}
        elif self.unauthorized:
            status, body = 401, {"error": "Session expired. Sign in again."}
        elif path == "me":
            body = {"displayName": "Browser fixture"}
        elif request.method == "POST":
            key = request.headers.get("idempotency-key")
            replayed = key in self.saved_keys if key else False
            note = self.commit_note(request.post_data_json, key)
            status, body = (200 if replayed else 201), note
        elif request.method == "PATCH":
            note = next(note for note in self.notes if note["id"] == path.split("/")[-1])
            if request.headers.get("if-match") != f'"{note["version"]}"':
                status, body = 409, {"error": "This note changed in another session. Load the latest version."}
            else:
                note.update(request.post_data_json)
                note["version"] += 1
                body = note
        elif request.method == "DELETE":
            note = next(note for note in self.notes if note["id"] == path.split("/")[-1])
            if request.headers.get("if-match") != f'"{note["version"]}"':
                route.fulfill(status=409, content_type="application/json",
                              body='{"error":"This note changed. Refresh before deleting."}')
                return
            self.notes = [note for note in self.notes if note["id"] != path.split("/")[-1]]
            route.fulfill(status=204)
            return
        elif resource.startswith("notes/"):
            body = next(note for note in self.notes if note["id"] == resource.split("/")[-1])
        elif self.fail_list:
            status, body = 503, {"error": "Database temporarily unavailable."}
        else:
            items = self.notes
            search = parameters.get("q", [""])[0].lower()
            state = parameters.get("status", ["all"])[0]
            items = [note for note in items if search in (note["title"] + "\n" + note["body"]).lower()
                     and (state == "all" or note["resolved"] == (state == "resolved"))]
            if "after" in parameters:
                remaining = self.cursors[parameters["after"][0]]
                items = [note for note in items if note["id"] in remaining]
            cursor = None
            if len(items) > 25:
                cursor = str(uuid.uuid4())
                self.cursors[cursor] = {note["id"] for note in items[25:]}
            body = {"items": items[:25], "nextCursor": cursor}
        route.fulfill(status=status, content_type="application/json",
                      headers={"X-Request-ID": self.reference}, body=json.dumps(body))

    def commit_note(self, value, key=None):
        if key and key in self.saved_keys:
            return next(note for note in self.notes if note["id"] == self.saved_keys[key])
        self.saves += 1
        note = dict(value, id=str(uuid.uuid4()), resolved=False, userId="fixture-owner", version=1)
        self.notes.insert(0, note)
        if key:
            self.saved_keys[key] = note["id"]
        return note

    def open(self):
        self.page.goto(os.environ.get("BROWSER_BASE_URL", "http://127.0.0.1:5173"))
        self.page.wait_for_load_state("networkidle")
        expect(self.page.get_by_role("button", name="Sign in with Microsoft Entra")).to_be_enabled()

    def sign_in(self):
        for note in self.notes:
            note.setdefault("version", 1)
        self.page.get_by_role("button", name="Sign in with Microsoft Entra").click()
        expect(self.page.get_by_text("Browser fixture", exact=True)).to_be_visible()
        expect(self.page.get_by_label("Observation title")).to_be_enabled()

    def test_create_resolve_reopen_delete_and_sign_out(self):
        self.open()
        expect(self.page.get_by_label("Observation title")).to_be_disabled()
        self.sign_in()
        self.page.get_by_label("Observation title").fill("Browser observation")
        self.page.get_by_label("Details", exact=True).fill("Browser details")
        self.page.get_by_role("button", name="Save note").click()
        expect(self.page.get_by_role("heading", name="Browser observation")).to_be_visible()
        self.assertEqual(self.saves, 1)
        if self.capture:
            self.page.screenshot(path=self.media / "field-notes.png", full_page=True)
            self.page.wait_for_timeout(2000)
        self.page.get_by_role("button", name="Resolve", exact=True).click()
        expect(self.page.get_by_role("button", name="Reopen")).to_be_visible()
        self.page.get_by_role("button", name="Reopen").click()
        expect(self.page.get_by_role("button", name="Resolve", exact=True)).to_be_visible()
        self.page.once("dialog", lambda dialog: dialog.accept())
        self.page.get_by_role("button", name="Delete", exact=True).click()
        expect(self.page.get_by_text("No notes yet.", exact=False)).to_be_visible()
        self.page.get_by_role("button", name="Sign out", exact=True).click()
        expect(self.page.get_by_label("Observation title")).to_be_disabled()
        expect(self.page.get_by_text("Not signed in", exact=True)).to_be_visible()

    def test_browser_smoke_filters_edit_and_exports_all_pages(self):
        self.notes = [{"id": str(uuid.uuid4()), "title": f"Note {i}", "body": "Private details",
                       "resolved": i % 2 == 0, "userId": "fixture-owner"} for i in range(60)]
        self.open()
        self.sign_in()
        self.page.get_by_label("Search title or details").fill("Note")
        self.page.get_by_label("Status", exact=True).select_option("resolved")
        self.page.get_by_role("button", name="Apply filters").click()
        expect(self.page.locator("#notes h3")).to_have_count(25)
        self.page.get_by_role("button", name="Load next 25").click()
        expect(self.page.locator("#notes h3")).to_have_count(30)
        self.page.get_by_role("button", name="Edit", exact=True).first.click()
        self.page.get_by_label("Observation title").fill("Note <script> **edited**")
        self.page.get_by_label("Details", exact=True).fill("Updated private details")
        self.page.get_by_role("button", name="Save changes").click()
        expect(self.page.get_by_role("heading", name="Note <script> **edited**")).to_be_visible()
        expect(self.page.locator("#notes h3")).to_have_count(30)
        self.assertEqual(self.notes[0]["version"], 2)
        for format_name in ("json", "markdown"):
            self.page.get_by_label("Export format").select_option(format_name)
            self.page.once("dialog", lambda dialog: dialog.accept())
            with self.page.expect_download() as pending:
                self.page.get_by_role("button", name="Export entire notebook").click()
            content = Path(pending.value.path()).read_text(encoding="utf-8")
            self.assertNotIn("fixture-owner", content)
            if format_name == "json":
                self.assertEqual(len(json.loads(content)["notes"]), 60)
            else:
                self.assertIn("&lt;script&gt;", content)
                self.assertNotIn("<script>", content)
            expect(self.page.locator("#notes h3")).to_have_count(30)

    def test_edit_conflict_preserves_draft_until_explicit_reload(self):
        self.notes = [{"id": str(uuid.uuid4()), "title": "Original", "body": "Original details",
                       "resolved": False, "userId": "fixture-owner"}]
        self.open()
        self.sign_in()
        self.page.get_by_role("button", name="Edit", exact=True).click()
        self.page.get_by_label("Observation title").fill("My unsaved edit")
        self.notes[0].update(title="Other tab", version=2)
        self.page.get_by_role("button", name="Save changes").click()
        expect(self.page.get_by_role("status")).to_contain_text("changed in another session")
        expect(self.page.get_by_label("Observation title")).to_have_value("My unsaved edit")
        self.page.once("dialog", lambda dialog: dialog.dismiss())
        self.page.get_by_role("button", name="Load latest note").click()
        expect(self.page.get_by_label("Observation title")).to_have_value("My unsaved edit")
        # A cancelled recovery must remain available, with no silent draft loss.
        self.page.once("dialog", lambda dialog: dialog.accept())
        self.page.get_by_role("button", name="Load latest note").click()
        expect(self.page.get_by_label("Observation title")).to_have_value("Other tab")
        self.page.get_by_label("Details", exact=True).fill("Reviewed latest version")
        self.page.get_by_role("button", name="Save changes").click()
        expect(self.page.get_by_role("status")).to_have_text("Note saved.")
        self.assertEqual(self.notes[0]["version"], 3)

    def test_filtered_toggle_restores_focus_to_adjacent_note(self):
        self.notes = [{"id": str(uuid.uuid4()), "title": f"Open note {i}", "body": "Details",
                       "resolved": False, "userId": "fixture-owner"} for i in range(2)]
        self.open()
        self.sign_in()
        self.page.get_by_label("Status", exact=True).select_option("open")
        pending = []
        self.page.route("**/api/notes?*status=open", lambda route: pending.append(route))
        self.page.get_by_role("button", name="Apply filters").click()
        toggle = self.page.get_by_role("button", name="Resolve", exact=True).first
        expect(toggle).to_be_disabled()
        self.assertEqual(len(pending), 1)
        self.api(pending[0])
        # focus() does not wait for enabled controls or the filtered list replacement.
        expect(toggle).to_be_enabled()
        toggle.focus()
        expect(toggle).to_be_focused()
        self.page.keyboard.press("Enter")
        expect(self.page.locator("#notes h3")).to_have_count(1)
        expect(self.page.get_by_role("button", name="Resolve", exact=True)).to_be_focused()
        self.page.keyboard.press("Enter")
        expect(self.page.locator("#notes h3")).to_have_count(0)
        expect(self.page.get_by_label("Observation title")).to_be_focused()

    def test_export_cancellation_and_failed_later_page_download_nothing(self):
        self.notes = [{"id": str(uuid.uuid4()), "title": f"Private note {i}", "body": "Details",
                       "resolved": False, "userId": "fixture-owner"} for i in range(26)]
        self.open()
        self.sign_in()
        downloads, reads = [], []
        self.page.on("download", lambda download: downloads.append(download))

        def fail_second_page(route):
            reads.append(route.request.url)
            if len(reads) == 2:
                route.fulfill(status=503, content_type="application/json",
                              body='{"error":"Export unavailable."}')
            else:
                self.api(route)

        self.page.route("**/api/notes*", fail_second_page)
        self.page.once("dialog", lambda dialog: dialog.dismiss())
        self.page.get_by_role("button", name="Export entire notebook").click()
        self.assertEqual(reads, [])
        self.assertEqual(downloads, [])
        self.page.once("dialog", lambda dialog: dialog.accept())
        self.page.get_by_role("button", name="Export entire notebook").click()
        expect(self.page.get_by_role("status")).to_contain_text("Export unavailable.")
        self.assertEqual(len(reads), 2)
        self.assertEqual(downloads, [])
        expect(self.page.locator("#notes h3")).to_have_count(25)

    def test_offline_refresh_retains_loaded_notes_and_draft_without_write_replay(self):
        self.notes = [{"id": str(uuid.uuid4()), "title": "Already saved", "body": "Details",
                       "resolved": False, "userId": "fixture-owner"}]
        self.open()
        self.sign_in()
        self.page.get_by_label("Observation title").fill("Unsaved offline draft")
        reads = []

        def disconnect_once(route):
            reads.append(route.request.method)
            if len(reads) == 1:
                route.abort("internetdisconnected")
            else:
                self.api(route)

        self.page.evaluate("Object.defineProperty(navigator, 'onLine', {value: false, configurable: true})")
        self.page.route("**/api/notes?*", disconnect_once)
        self.page.get_by_role("button", name="Refresh", exact=True).click()
        expect(self.page.get_by_role("status")).to_contain_text("You are offline")
        expect(self.page.get_by_label("Observation title")).to_have_value("Unsaved offline draft")
        expect(self.page.locator("#notes h3")).to_have_count(1)
        self.assertEqual(reads, ["GET"])
        self.page.evaluate("Object.defineProperty(navigator, 'onLine', {value: true, configurable: true})")
        self.page.get_by_role("button", name="Refresh notebook").click()
        expect(self.page.get_by_role("status")).to_contain_text("loaded")
        self.assertEqual(reads, ["GET", "GET"])
        self.assertEqual(self.saves, 0)

    def test_deliberate_retry_reuses_key_without_duplicate_note(self):
        self.open()
        self.sign_in()
        keys = []

        def lose_first_response(route):
            if route.request.method != "POST":
                self.api(route)
                return
            key = route.request.headers.get("idempotency-key")
            keys.append(key)
            if len(keys) == 1:
                self.commit_note(route.request.post_data_json, key)
                route.abort("connectionreset")
            else:
                self.api(route)

        self.page.route("**/api/notes", lose_first_response)
        self.page.get_by_label("Observation title").fill("Saved but disconnected")
        self.page.get_by_label("Details", exact=True).fill("One deliberate retry")
        self.page.get_by_role("button", name="Save note").click()
        expect(self.page.get_by_role("status")).to_contain_text("may have completed")
        self.assertEqual(self.saves, 1)
        self.page.get_by_role("button", name="Refresh notebook").click()
        expect(self.page.locator("#notes h3")).to_have_count(1)
        self.page.get_by_role("button", name="Save note").click()
        expect(self.page.get_by_role("status")).to_have_text("Note saved.")
        self.assertEqual(len(keys), 2)
        self.assertTrue(keys[0])
        self.assertEqual(keys[0], keys[1])
        self.assertEqual(self.saves, 1)
        expect(self.page.locator("#notes h3")).to_have_count(1)

    def test_throttle_waits_without_replaying_and_keeps_draft_editable(self):
        self.open()
        self.sign_in()
        calls = []

        def throttle(route):
            calls.append(route)
            if len(calls) == 1:
                route.fulfill(status=429, content_type="application/json",
                              headers={"Retry-After": "1"}, body='{"error":"Too many requests."}')
            else:
                self.api(route)

        self.page.route("**/api/notes?*", throttle)
        self.page.get_by_role("button", name="Refresh", exact=True).click()
        expect(self.page.get_by_role("status")).to_contain_text("Wait 1 seconds")
        expect(self.page.get_by_role("button", name="Refresh", exact=True)).to_be_disabled()
        self.page.get_by_label("Observation title").fill("Keep typing while throttled")
        expect(self.page.get_by_role("button", name="Refresh notebook")).to_be_enabled(timeout=4000)
        self.assertEqual(len(calls), 1)
        self.page.get_by_role("button", name="Refresh notebook").click()
        expect(self.page.get_by_role("status")).to_contain_text("loaded")
        expect(self.page.get_by_label("Observation title")).to_have_value("Keep typing while throttled")
        self.assertEqual(len(calls), 2)

    def test_browser_smoke_accessibility_and_mobile_layout(self):
        self.notes = [{"id": str(uuid.uuid4()), "title": "Accessible notebook", "body": "Synthetic details",
                       "resolved": False, "userId": "fixture-owner"}]
        self.open()
        axe = Path(__file__).resolve().parents[2] / "node_modules" / "axe-core" / "axe.min.js"
        self.page.add_script_tag(path=str(axe))
        for state in ("signed out", "signed in", "editing"):
            if state == "signed in":
                self.sign_in()
            elif state == "editing":
                self.page.get_by_role("button", name="Edit", exact=True).click()
            violations = self.page.evaluate("""async () => {
              const results = await axe.run(document, {runOnly: {
                type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']}});
              return results.violations.map(v => ({id: v.id, help: v.help, nodes: v.nodes.map(n => n.target)}));
            }""")
            self.assertEqual(violations, [], f"{self.engine} {state}: {violations}")
        self.page.set_viewport_size({"width": 375, "height": 812})
        self.assertTrue(self.page.evaluate(
            "document.documentElement.scrollWidth <= window.innerWidth"), "Mobile layout must not scroll horizontally.")
        expect(self.page.get_by_role("button", name="Save changes")).to_be_visible()

    def test_pagination_loading_and_correlated_failure(self):
        self.notes = [{"id": str(uuid.uuid4()), "title": f"Note {i}", "body": "Details",
                       "resolved": False, "userId": "fixture-owner"} for i in range(26)]
        self.open()
        self.sign_in()
        expect(self.page.locator("#notes h3")).to_have_count(25)
        self.page.get_by_role("button", name="Load next 25").click()
        expect(self.page.locator("#notes h3")).to_have_count(26)
        expect(self.page.get_by_role("button", name="Load next 25")).to_be_hidden()
        self.fail_list = True
        self.page.get_by_role("button", name="Refresh", exact=True).click()
        expect(self.page.get_by_role("status")).to_contain_text(self.reference)
        expect(self.page.get_by_role("button", name="Refresh", exact=True)).to_be_enabled()
        expect(self.page.locator("#notes h3")).to_have_count(26)

    def test_session_expiry_and_cancelled_sign_in_recover_without_stale_notes(self):
        self.notes = [{"id": str(uuid.uuid4()), "title": "Private previous session",
                       "body": "Details", "resolved": False, "userId": "fixture-owner"}]
        self.open()
        self.page.evaluate("window.testAuthFailure = true")
        self.page.get_by_role("button", name="Sign in with Microsoft Entra").click()
        expect(self.page.get_by_role("status")).to_contain_text("cancelled")
        self.page.evaluate("window.testAuthFailure = false")
        self.sign_in()
        self.page.evaluate("window.testSessionExpired = true")
        self.page.get_by_role("button", name="Refresh", exact=True).click()
        expect(self.page.get_by_role("status")).to_contain_text("Sign in again")
        expect(self.page.get_by_label("Observation title")).to_be_disabled()
        expect(self.page.locator("#notes h3")).to_have_count(0)
        expect(self.page.get_by_role("button", name="Sign in with Microsoft Entra")).to_be_visible()
        self.page.evaluate("window.testSessionExpired = false")
        self.sign_in()
        self.unauthorized = True
        self.page.get_by_role("button", name="Refresh", exact=True).click()
        expect(self.page.get_by_role("status")).to_contain_text(self.reference)
        expect(self.page.get_by_text("Not signed in", exact=True)).to_be_visible()

    def test_later_pages_survive_mutations_and_new_notes_stay_visible(self):
        self.notes = [{"id": str(uuid.uuid4()), "title": f"Note {i}", "body": "Details",
                       "resolved": False, "userId": "fixture-owner"} for i in range(60)]
        self.open()
        self.sign_in()
        self.page.get_by_role("button", name="Load next 25").click()
        expect(self.page.locator("#notes h3")).to_have_count(50)
        later = self.page.locator("#notes > li").filter(
            has=self.page.get_by_role("heading", name="Note 30", exact=True))
        later.get_by_role("button", name="Resolve", exact=True).click()
        expect(later.get_by_role("button", name="Reopen")).to_be_visible()
        expect(self.page.locator("#notes h3")).to_have_count(50)
        later.get_by_role("button", name="Reopen").click()
        expect(later.get_by_role("button", name="Resolve", exact=True)).to_be_visible()
        boundary = self.page.locator("#notes > li").filter(
            has=self.page.get_by_role("heading", name="Note 49", exact=True))
        self.page.once("dialog", lambda dialog: dialog.accept())
        boundary.get_by_role("button", name="Delete", exact=True).click()
        expect(self.page.locator("#notes h3")).to_have_count(49)
        self.page.get_by_label("Observation title").fill("Newest observation")
        self.page.get_by_label("Details", exact=True).fill("Keep my loaded pages")
        self.page.get_by_role("button", name="Save note").click()
        expect(self.page.locator("#notes h3").first).to_have_text("Newest observation")
        expect(self.page.locator("#notes h3")).to_have_count(50)
        self.page.get_by_role("button", name="Load next 25").click()
        expect(self.page.locator("#notes h3")).to_have_count(60)
        expect(self.page.get_by_role("button", name="Load next 25")).to_be_hidden()
        expect(self.page.get_by_role("heading", name="Note 59", exact=True)).to_be_visible()
        self.assertEqual(self.saves, 1)

    def test_keyboard_focus_tracks_resolve_reopen_and_adjacent_delete_controls(self):
        self.notes = [{"id": str(uuid.uuid4()), "title": f"Keyboard note {i}", "body": "Details",
                       "resolved": False, "userId": "fixture-owner"} for i in range(3)]
        self.open()
        self.sign_in()
        rows = self.page.locator("#notes > li")
        toggle = rows.nth(1).get_by_role("button", name="Resolve", exact=True)
        toggle.focus()
        self.page.keyboard.press("Enter")
        expect(rows.nth(1).get_by_role("button", name="Reopen")).to_be_focused()
        self.page.keyboard.press("Enter")
        expect(rows.nth(1).get_by_role("button", name="Resolve", exact=True)).to_be_focused()
        self.page.keyboard.press("Tab")
        expect(rows.nth(1).get_by_role("button", name="Delete", exact=True)).to_be_focused()
        for remaining, expected_title in [(2, "Keyboard note 2"), (1, "Keyboard note 0")]:
            self.page.once("dialog", lambda dialog: dialog.accept())
            self.page.keyboard.press("Enter")
            expect(self.page.locator("#notes h3")).to_have_count(remaining)
            row = rows.filter(has=self.page.get_by_role("heading", name=expected_title, exact=True))
            expect(row.get_by_role("button", name="Delete", exact=True)).to_be_focused()
        self.page.once("dialog", lambda dialog: dialog.accept())
        self.page.keyboard.press("Enter")
        expect(self.page.get_by_label("Observation title")).to_be_focused()
        expect(self.page.locator("#notes h3")).to_have_count(0)

    def test_failed_keyboard_action_restores_its_control_without_claiming_success(self):
        self.notes = [{"id": str(uuid.uuid4()), "title": "Keep focus on failure", "body": "Details",
                       "resolved": False, "userId": "fixture-owner"}]
        self.open()
        self.sign_in()
        self.page.route("**/api/notes/*", lambda route: route.fulfill(
            status=503, content_type="application/json", body='{"error":"Try again later."}'))
        toggle = self.page.get_by_role("button", name="Resolve", exact=True)
        toggle.focus()
        self.page.keyboard.press("Enter")
        expect(self.page.get_by_role("status")).to_contain_text("Try again later.")
        expect(toggle).to_be_focused()
        expect(self.page.get_by_role("button", name="Reopen")).to_have_count(0)

    def test_completed_action_does_not_steal_focus_moved_while_pending(self):
        self.notes = [{"id": str(uuid.uuid4()), "title": "Slow resolve", "body": "Details",
                       "resolved": False, "userId": "fixture-owner"}]
        self.open()
        self.sign_in()
        pending = []
        self.page.route("**/api/notes/*", lambda route: pending.append(route))
        toggle = self.page.get_by_role("button", name="Resolve", exact=True)
        toggle.focus()
        self.page.keyboard.press("Enter")
        expect(toggle).to_be_disabled()
        self.assertEqual(len(pending), 1)
        # Model a keyboard user moving to another focusable part of the page.
        heading = self.page.get_by_role("heading", name="Your notebook", exact=True)
        heading.evaluate("(node) => { node.tabIndex = -1; node.focus(); }")
        expect(heading).to_be_focused()
        self.api(pending[0])
        expect(self.page.get_by_role("button", name="Reopen")).to_be_enabled()
        expect(heading).to_be_focused()

    def test_unsaved_draft_requires_confirmation_and_is_discarded_only_after_sign_out(self):
        self.open()
        self.sign_in()
        self.page.get_by_label("Observation title").fill("Private unsaved draft")
        self.page.get_by_label("Details", exact=True).fill("Do not persist this in browser storage")
        self.page.once("dialog", lambda dialog: dialog.dismiss())
        self.page.get_by_role("button", name="Sign out", exact=True).click()
        expect(self.page.get_by_text("Browser fixture", exact=True)).to_be_visible()
        expect(self.page.get_by_label("Observation title")).to_have_value("Private unsaved draft")
        expect(self.page.get_by_label("Details", exact=True)).to_have_value("Do not persist this in browser storage")
        stored = self.page.evaluate("JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)])")
        self.assertNotIn("Private unsaved draft", stored)
        self.assertNotIn("Do not persist this", stored)
        self.page.once("dialog", lambda dialog: dialog.accept())
        self.page.get_by_role("button", name="Sign out", exact=True).click()
        expect(self.page.get_by_text("Not signed in", exact=True)).to_be_visible()
        expect(self.page.get_by_label("Observation title")).to_have_value("")
        expect(self.page.get_by_label("Details", exact=True)).to_have_value("")
        expect(self.page.get_by_role("button", name="Sign in with Microsoft Entra")).to_be_focused()
        self.sign_in()
        expect(self.page.get_by_label("Observation title")).to_have_value("")
        self.assertEqual(self.saves, 0)

    def test_navigation_warns_for_a_draft_but_not_after_it_is_cleared_or_saved(self):
        self.open()
        self.sign_in()
        # A partial draft must be protected even when the form is not valid to save.
        self.page.get_by_label("Details", exact=True).fill("Partial draft")
        dialogs = []

        def stay(dialog):
            dialogs.append(dialog.type)
            dialog.dismiss()

        self.page.on("dialog", stay)
        try:
            with self.assertRaises(PlaywrightError):
                self.page.reload()
        finally:
            self.page.remove_listener("dialog", stay)
        self.assertEqual(dialogs, ["beforeunload"])
        expect(self.page.get_by_label("Details", exact=True)).to_have_value("Partial draft")
        self.page.get_by_label("Details", exact=True).fill("")

        def record_warning(dialog):
            dialogs.append(dialog.type)
            dialog.accept()

        self.page.on("dialog", record_warning)
        try:
            self.page.reload()
            self.page.wait_for_load_state("networkidle")
            self.assertEqual(dialogs, ["beforeunload"], "An empty draft must not warn.")
            self.sign_in()
            self.page.get_by_label("Observation title").fill("Saved draft")
            self.page.get_by_label("Details", exact=True).fill("Persist only through the API")
            self.page.get_by_role("button", name="Save note").click()
            expect(self.page.get_by_role("heading", name="Saved draft")).to_be_visible()
            expect(self.page.get_by_label("Observation title")).to_have_value("")
            self.page.reload()
            self.page.wait_for_load_state("networkidle")
            self.assertEqual(dialogs, ["beforeunload"], "A successful save must remove the warning.")
        finally:
            self.page.remove_listener("dialog", record_warning)

    def test_session_expiry_and_failed_save_preserve_the_in_memory_draft(self):
        self.open()
        self.sign_in()
        self.page.get_by_label("Observation title").fill("Recoverable draft")
        self.page.get_by_label("Details", exact=True).fill("Keep until saved or explicitly discarded")
        self.page.route("**/api/notes", lambda route: route.fulfill(
            status=503, content_type="application/json", body='{"error":"Save unavailable."}')
            if route.request.method == "POST" else self.api(route))
        self.page.get_by_role("button", name="Save note").click()
        expect(self.page.get_by_role("status")).to_contain_text("Save unavailable.")
        expect(self.page.get_by_label("Observation title")).to_have_value("Recoverable draft")
        self.page.evaluate("window.testSessionExpired = true")
        self.page.get_by_role("button", name="Refresh", exact=True).click()
        expect(self.page.get_by_text("Not signed in", exact=True)).to_be_visible()
        expect(self.page.get_by_label("Observation title")).to_have_value("Recoverable draft")
        expect(self.page.get_by_role("button", name="Sign in with Microsoft Entra")).to_be_focused()
        self.page.evaluate("window.testSessionExpired = false")
        self.sign_in()
        expect(self.page.get_by_label("Observation title")).to_have_value("Recoverable draft")
        expect(self.page.get_by_label("Details", exact=True)).to_have_value(
            "Keep until saved or explicitly discarded")

    def test_committed_save_timeout_recovers_by_refresh_without_resubmitting(self):
        self.page.add_init_script("""
          const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
          AbortSignal.timeout = milliseconds => {
            if (!window.testTimeoutNext) return originalTimeout(milliseconds);
            window.testTimeoutNext = false;
            const controller = new AbortController();
            window.expireWrite = () => controller.abort(new DOMException('Timed out', 'TimeoutError'));
            return controller.signal;
          };
        """)
        self.open()
        self.sign_in()
        pending = []

        def drop_response(route):
            if route.request.method == "POST":
                self.commit_note(route.request.post_data_json)
                pending.append(route)
            else:
                self.api(route)

        self.page.route("**/api/notes", drop_response)
        self.page.get_by_label("Observation title").fill("Saved before timeout")
        self.page.get_by_label("Details", exact=True).fill("The response never arrived")
        self.page.evaluate("window.testTimeoutNext = true")
        self.page.get_by_role("button", name="Save note").click()
        expect(self.page.get_by_role("button", name="Save note")).to_be_disabled()
        self.assertEqual(len(pending), 1)
        self.assertEqual(self.saves, 1)
        self.page.evaluate("window.expireWrite()")
        expect(self.page.get_by_role("status")).to_contain_text(
            "may have completed; refresh before submitting again")
        expect(self.page.get_by_label("Observation title")).to_have_value("Saved before timeout")
        self.page.get_by_role("button", name="Refresh", exact=True).click()
        expect(self.page.get_by_role("heading", name="Saved before timeout")).to_be_visible()
        expect(self.page.locator("#notes h3")).to_have_count(1)
        self.assertEqual(self.saves, 1)
        pending[0].abort()

    def test_pending_save_disables_controls_and_cannot_submit_twice(self):
        self.open()
        self.sign_in()
        pending = []

        def delayed(route):
            if route.request.method == "POST":
                pending.append(route)
            else:
                self.api(route)

        self.page.route("**/api/notes", delayed)
        self.page.get_by_label("Observation title").fill("Pending note")
        self.page.get_by_label("Details", exact=True).fill("Pending details")
        self.page.get_by_role("button", name="Save note").click()
        expect(self.page.get_by_role("button", name="Save note")).to_be_disabled()
        expect(self.page.get_by_role("button", name="Refresh", exact=True)).to_be_disabled()
        self.page.get_by_role("button", name="Save note").evaluate("(button) => button.click()")
        self.assertEqual(len(pending), 1)
        self.notes = [{"id": str(uuid.uuid4()), "title": "Pending note", "body": "Pending details",
                       "resolved": False, "userId": "fixture-owner", "version": 1}]
        pending[0].fulfill(status=201, content_type="application/json", body=json.dumps(self.notes[0]))
        expect(self.page.get_by_role("heading", name="Pending note")).to_be_visible()
        expect(self.page.get_by_role("button", name="Save note")).to_be_enabled()

    def test_configuration_failure_disables_sign_in(self):
        self.page.unroute("**/api/**")
        self.page.route("**/api/**", lambda route: route.fulfill(
            status=503, content_type="application/json",
            headers={"X-Request-ID": self.reference}, body='{"error":"Configuration unavailable."}'))
        self.page.goto(os.environ.get("BROWSER_BASE_URL", "http://127.0.0.1:5173"))
        self.page.wait_for_load_state("networkidle")
        expect(self.page.get_by_role("status")).to_contain_text(self.reference)
        expect(self.page.get_by_role("button", name="Sign in with Microsoft Entra")).to_be_disabled()
        expect(self.page.get_by_role("button", name="Retry configuration")).to_be_enabled()
        self.page.unroute("**/api/**")
        self.page.route("**/api/**", self.api)
        self.page.get_by_role("button", name="Retry configuration").click()
        expect(self.page.get_by_role("button", name="Sign in with Microsoft Entra")).to_be_enabled()
        expect(self.page.get_by_role("button", name="Retry configuration")).to_be_hidden()


if __name__ == "__main__":
    server = None
    try:
        if not os.environ.get("BROWSER_BASE_URL"):
            with socket.socket() as port:
                # Sequential browser engines can leave the owned server's port in TIME_WAIT.
                if os.name != "nt":
                    port.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                port.bind(("127.0.0.1", 5173))
            root = Path(__file__).resolve().parents[2]
            node = shutil.which("node")
            if not node:
                raise RuntimeError("Node is required for the browser-test server.")
            server = subprocess.Popen(
                [node, str(root / "node_modules/vite/bin/vite.js"),
                 "--host", "127.0.0.1", "--port", "5173", "--strictPort"],
                cwd=root, stdout=subprocess.DEVNULL)
            for attempt in range(60):
                if server.poll() is not None:
                    raise RuntimeError("The browser-test server exited before readiness.")
                try:
                    with urllib.request.urlopen("http://127.0.0.1:5173", timeout=1):
                        break
                except urllib.error.URLError:
                    time.sleep(0.5)
            else:
                raise RuntimeError("The browser-test server did not become ready.")
        if os.environ.get("BROWSER_SMOKE_ONLY") == "true":
            selected = [name for name in unittest.defaultTestLoader.getTestCaseNames(BrowserTests)
                        if name.startswith("test_browser_smoke_")
                        or name == "test_create_resolve_reopen_delete_and_sign_out"]
            result = unittest.main(argv=[sys.argv[0], *[f"BrowserTests.{name}" for name in selected]], exit=False)
        else:
            result = unittest.main(exit=False)
        sys.exit(not result.result.wasSuccessful())
    finally:
        if server is not None:
            server.terminate()
            server.wait(timeout=15)
