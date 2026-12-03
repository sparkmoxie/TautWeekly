#!/usr/bin/env python3
"""Exercise Manager search, config save, and normal Windows renderer together."""

from __future__ import annotations

import argparse
import contextlib
import http.cookiejar
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import HTTPCookieProcessor, Request, build_opener


ROOT = Path(__file__).resolve().parents[1]
MOVIE = "9007199254740993"
SHOW = "9007199254740995"
SEASON = "9007199254740996"
EPISODE = "9007199254740997"
SELECTION_FIELDS = ("ratingKey", "serverId", "sectionId", "type", "guid")
REVIEW = "Watch <this> & compare.\nThe second line is plain text."


@contextlib.contextmanager
def service(args: list[str], log: Path, *, env=None):
    with log.open("wb") as output:
        process = subprocess.Popen(
            args, stdout=output, stderr=subprocess.STDOUT, env=env,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        try:
            yield process
        except Exception:
            if log.exists():
                print(log.read_text(encoding="utf-8", errors="replace")[-3000:], file=sys.stderr)
            raise
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=10)


def eventually(check, process, limit: int):
    deadline = time.monotonic() + limit
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"Fixture process stopped with exit status {process.returncode}")
        result = check()
        if result is not None:
            return result
        time.sleep(0.15)
    raise TimeoutError(f"Fixture did not reach the expected state within {limit} seconds")


class Manager:
    def __init__(self, base: str):
        self.base = base
        self.http = build_opener(HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.csrf = ""

    def request(self, route, body=None, *, method=None, expected=200, as_json=True):
        headers = {"Origin": self.base}
        payload = None
        if body is not None:
            headers.update({"Content-Type": "application/json", "X-CSRF-Token": self.csrf})
            payload = json.dumps(body).encode("utf-8")
        request = Request(self.base + route, payload, headers, method=method)
        try:
            response = self.http.open(request, timeout=20)
        except HTTPError as error:
            response = error
        with response:
            data = response.read()
            if response.status != expected:
                raise AssertionError(f"{route} returned {response.status}, expected {expected}: {data[:500]!r}")
            if not as_json:
                return response.headers, data
            return json.loads(data)

    def session(self):
        try:
            self.csrf = self.request("/api/v1/auth/session")["csrfToken"]
        except URLError:
            return None
        return self.csrf

    def search(self, query):
        return self.request("/api/v1/pick/search", {"q": query})["items"]

    def save(self, *, expected=200, **values):
        editor = self.request("/api/v1/config/editor")
        edited = {field["name"]: field.get("value") for field in editor["fields"] if field["type"] != "secret"}
        edited.update(values)
        return self.request(
            "/api/v1/config", {"expectedRevision": editor["revision"], "values": edited},
            method="PUT", expected=expected,
        )

    def previews(self, user, process):
        revision = self.request("/api/v1/config/editor")["revision"]
        operation = self.request(
            "/api/v1/operations", {"expectedRevision": revision, "type": "preview-all",
                                   "userId": user, "confirmNoSend": True},
            expected=202,
        )

        def complete():
            current = self.request("/api/v1/operations/" + operation["id"])
            if current["state"] in ("queued", "running"):
                return None
            assert current["state"] == "succeeded", current
            return current["generatedPreviewIds"]

        return eventually(complete, process, 180)


def verify(root: Path, manager_exe: Path, *, reproduce_old_failure: bool = False,
           reproduce_slow_title: bool = False) -> None:
    app = root / "app"
    shutil.copytree(ROOT / "platforms/windows", app)
    ready = root / "ready"
    missing = root / "pick-missing"
    calls = root / "calls.jsonl"
    fixture = [
        sys.executable, "-u", str(ROOT / "scripts/test-support/fake-tautulli.py"),
        "--port", "0", "--scenario", "active", "--ready-file", str(ready),
        "--call-log", str(calls), "--pick-fixtures", "--pick-missing-file", str(missing),
    ]
    with service(fixture, root / "fixture.log") as fake:
        provider = eventually(lambda: ready.read_text() if ready.exists() else None, fake, 15)
        config_path = app / "config.json"
        config = json.loads((app / "config.example.json").read_text(encoding="utf-8"))
        config.pop("PickOfTheWeek")  # Upgrade from a configuration saved before the feature.
        config.update(
            TautulliUrl=provider, ApiKey="virtual-api-key",
            PlexServerUrl=provider, PlexToken="virtual-plex-token",
            IncludedLibraryIds=["10", "20"], ExcludedUserIds=[], ExcludedEmails=[],
            DeletedItemCacheEnabled=False, FooterServerName="Virtual Plex",
            FromEmail="sender@example.test", ReplyToEmail="sender@example.test", TestEmail="recipient@example.test",
            SmtpHost="127.0.0.1", SmtpPort=1, SmtpEnableSsl=False,
            SmtpUsername="", SmtpPassword="", SmtpUseAuthentication=False,
        )
        config_path.write_text(json.dumps(config), encoding="utf-8")
        manager_ready = root / "manager-ready"
        environment = {
            **os.environ, "TAUTWEEKLY_TEST_PLEX_WATCH_URL": provider + "/watch",
            "TAUTWEEKLY_PICK_INTEGRATION_ROOT": str(root),
        }
        command = [str(manager_exe), "-test.run=^TestServePickIntegration$"]
        with service(command, root / "manager.log", env=environment) as process:
            manager = Manager(eventually(lambda: manager_ready.read_text() if manager_ready.exists() else None, process, 15))
            manager.request("/api/v1/pick/search", {"q": "Odyssey"}, expected=401)
            eventually(manager.session, process, 15)
            editor = manager.request("/api/v1/config/editor")
            fields = {item["name"]: item.get("value") for item in editor["fields"]}
            assert fields["PickOfTheWeekEnabled"] is False and fields["PickOfTheWeekStack"] is True
            csrf, manager.csrf = manager.csrf, ""
            manager.request("/api/v1/pick/search", {"q": "Odyssey"}, expected=403)
            manager.csrf = csrf
            if reproduce_slow_title:
                missing.write_text("large-title-response", encoding="ascii")
                manager.request("/api/v1/pick/search", {"q": "harry potter"}, expected=503)
                missing.write_text("slow-title-library", encoding="ascii")
                started = time.monotonic()
                manager.request("/api/v1/pick/search", {"q": "odyssey"}, expected=503)
                print(f"[REPRODUCED] Plain title search rejects 32 matching rows, then a slow library causes a 503 "
                      f"after {time.monotonic() - started:.1f}s despite a healthy match")
                return

            if not reproduce_old_failure:
                for shape in ("large-title-response", "paged-title-response", "slow-title-library"):
                    missing.write_text(shape, encoding="ascii")
                    started = time.monotonic()
                    response = manager.request("/api/v1/pick/search", {"q": "harry potter"})
                    elapsed = time.monotonic() - started
                    assert len(response["items"]) == 12 and all(item["sectionId"] == "10" for item in response["items"]), shape
                    assert bool(response.get("partial")) == (shape == "slow-title-library"), shape
                    assert elapsed < 6, (shape, elapsed)
                    [item, *_] = response["items"]
                    headers, image = manager.request(item["posterUrl"], as_json=False)
                    assert headers.get_content_type() == "image/jpeg" and image.startswith(b"\xff\xd8"), shape
                    print(f"[PASS] Plex title results and artwork for {shape} ({elapsed:.2f}s search)")
                missing.write_text("failed-title-libraries", encoding="ascii")
                manager.request("/api/v1/pick/search", {"q": "harry potter"}, expected=503)

            missing.write_text("exact-guid-list", encoding="ascii")
            movie, = manager.search("Odyssey")
            assert movie["ratingKey"] == MOVIE and movie["sectionId"] == "10"
            assert movie["type"] == "movie" and movie["year"] == 2026 and movie["library"] == "Selected Movies"
            selection = {key: movie[key] for key in SELECTION_FIELDS}
            if reproduce_old_failure:
                # Released code decodes the exact item's Guid collection as
                # the scalar guid. The three callers surface different errors.
                manager.request("/api/v1/pick/search", {"q": MOVIE}, expected=503)
                manager.request(movie["posterUrl"], expected=404, as_json=False)
                manager.save(PickOfTheWeekEnabled=True, PickOfTheWeekSelection=selection, expected=422)
                assert "PickOfTheWeek" not in json.loads(config_path.read_text(encoding="utf-8-sig"))
                print("[REPRODUCED] Title search succeeds while exact ID search, poster, and save fail with Plex's Guid list")
                return

            assert [item["ratingKey"] for item in manager.search(MOVIE)] == [MOVIE]
            assert [(item["ratingKey"], item["title"]) for item in manager.search("1984")] == [
                ("1984", "The Long Way Home"), ("1985", "1984"),
            ]
            for reference in (SEASON, f"https://app.plex.tv/desktop/#!/server/fixture-current/details?key=%2Flibrary%2Fmetadata%2F{EPISODE}"):
                [show] = manager.search(reference)
                assert show["ratingKey"] == SHOW and show["type"] == "show"
            assert manager.search("https://app.plex.tv/desktop/#!/server/other/details?ratingKey=" + MOVIE) == []
            assert manager.search("https://foreign.example.invalid/library/metadata/" + MOVIE) == []
            assert manager.search("9800") == [] and manager.search("9900") == []
            assert manager.search("Private Pick") == [] and manager.search("Archived Pick") == []
            headers, image = manager.request(movie["posterUrl"], as_json=False)
            assert headers.get_content_type() == "image/jpeg" and image.startswith(b"\xff\xd8")
            assert headers["Cache-Control"] == "no-store"

            reference = f"/library/metadata/{MOVIE}"
            for shape in ("exact-section-absent", "exact-section-key", "exact-guid-absent"):
                missing.write_text(shape, encoding="ascii")
                [found] = manager.search(reference)
                assert {key: found[key] for key in SELECTION_FIELDS} == selection, shape
                manager.request(movie["posterUrl"], as_json=False)
            for shape in ("exact-section-conflict", "scoped-identity-conflict", "scoped-title-conflict"):
                missing.write_text(shape, encoding="ascii")
                assert manager.search(reference) == [], shape
                manager.request(movie["posterUrl"], expected=404, as_json=False)
                manager.save(PickOfTheWeekEnabled=True, PickOfTheWeekSelection=selection, expected=422)
            for shape in ("scoped-incomplete", "scoped-incomplete-header"):
                missing.write_text(shape, encoding="ascii")
                manager.request("/api/v1/pick/search", {"q": reference}, expected=503)
                manager.request(movie["posterUrl"], expected=404, as_json=False)
                manager.save(PickOfTheWeekEnabled=True, PickOfTheWeekSelection=selection, expected=422)
            missing.write_text("png-pick-artwork", encoding="ascii")
            headers, image = manager.request(movie["posterUrl"], as_json=False)
            assert headers.get_content_type() == "image/png" and image.startswith(b"\x89PNG\r\n\x1a\n")
            missing.write_text("cross-item-art", encoding="ascii")
            manager.request(movie["posterUrl"], expected=404, as_json=False)

            missing.write_text("exact-guid-list", encoding="ascii")
            manager.save(PickOfTheWeekEnabled=True, PickOfTheWeekSelection={**selection, "serverId": "other"}, expected=422)
            manager.save(
                PickOfTheWeekEnabled=True, PickOfTheWeekSelection=selection,
                PickOfTheWeekReview=REVIEW, PickOfTheWeekStars=4,
            )
            saved = json.loads(config_path.read_text(encoding="utf-8-sig"))["PickOfTheWeek"]
            assert saved["Selection"]["RatingKey"] == MOVIE
            assert saved["ShowAutomatic"] is True and saved["StackedBorderOpacity"] == 34
            assert saved["StackedBorderColor"] == "#E5A00D"
            assert manager.request("/api/v1/pick/selection")["item"]["ratingKey"] == MOVIE
            print("[PASS] JSON exact lookup, scoped identity proof, poster types and refusals, and saved selection")

            previews = manager.previews("1", process)
            assert len(previews) == 7, previews
            normal = (app / "output/preview-all-04-normal-newsletter.html").read_text(encoding="utf-8-sig")
            assert "pick-of-the-week" in normal and "HOT NEW RELEASE" in normal
            assert normal.index("pick-of-the-week") < normal.index("HOT NEW RELEASE")
            assert "Watch &lt;this&gt; &amp; compare." in normal and "<this>" not in normal
            assert "The second line is plain text." in normal
            assert 'rgba(229,160,13,0.34)' in normal.replace(" ", "")
            assert "pick-clapper.gif" in normal and "pick-star.gif" in normal
            assert (app / "output/preview-all-01-manual-welcome.html").is_file()
            [matching] = [preview for preview in manager.request("/api/v1/previews")["previews"]
                        if "normal-newsletter" in preview["name"]]
            _, html = manager.request("/preview/" + quote(matching["id"]), as_json=False)
            assert b"pick-of-the-week" in html
            print("[PASS] Manager invokes PreviewAll and produces a genuine stacked normal newsletter")

            missing.write_text("", encoding="ascii")
            assert manager.request("/api/v1/pick/selection")["item"] is None
            manager.previews("2", process)
            fallback = (app / "output/preview-all-04-normal-newsletter.html").read_text(encoding="utf-8-sig")
            assert "pick-clapper.gif" not in fallback and "Watch &lt;this&gt;" not in fallback
            assert "HOT NEW RELEASE" in fallback
            manager.save(PickOfTheWeekEnabled=False, PickOfTheWeekSelection=None, PickOfTheWeekStars=0)
            cleared = json.loads(config_path.read_text(encoding="utf-8-sig"))["PickOfTheWeek"]
            assert cleared["Selection"] is None and cleared["Stars"] == 0

        events = [json.loads(line) for line in calls.read_text(encoding="utf-8").splitlines()]
        sections = {event["path"] for event in events if re.fullmatch(r"/library/sections/\d+/all", event["path"])}
        assert sections == {"/library/sections/10/all", "/library/sections/20/all"}, sections
        title_requests = [event for event in events if event["query"].get("title") == "harry potter"]
        assert title_requests and all(event["plex_container_start"] == "0" and event["plex_container_size"] == "12"
                                      for event in title_requests), title_requests
        assert all("foreign.example" not in event["request_target"] for event in events)
        assert not any("/library/metadata/9800/" in event["request_target"] for event in events)
        print("[PASS] Missing selection falls back, clear saves, and search stays within eligible libraries")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manager", type=Path)
    reproduction = parser.add_mutually_exclusive_group()
    reproduction.add_argument("--reproduce-old-failure", action="store_true",
                              help="Verify the three reported symptoms against a pre-repair Manager")
    reproduction.add_argument("--reproduce-slow-title", action="store_true",
                              help="Verify plain-title failures against a pre-repair Manager")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="tautweekly-pick-test-") as temporary:
        verify(Path(temporary), args.manager.resolve(strict=True), reproduce_old_failure=args.reproduce_old_failure,
               reproduce_slow_title=args.reproduce_slow_title)
