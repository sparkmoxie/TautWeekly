"""Exercise the real Pick of the Week renderer with virtual Plex and SMTP."""

import argparse
from contextlib import ExitStack, contextmanager
from email import policy
from email.parser import BytesParser
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "scripts" / "test-support"
WINDOWS = os.name == "nt"
ENGINES = {
    "windows": ("platforms/windows", "powershell", False),
    "nas": ("platforms/nas-docker/app", "pwsh", True),
    "mac": ("platforms/mac-docker/app", "pwsh", True),
}
MOVIE = "9007199254740993"
SHOW = "9007199254740995"
STREET_FIGHTER = "9007199254740999"
DISPLAY_HEADING = "BEVERLY’S PICK OF THE WEEK"
ART_FIXTURES = ROOT / "docs" / "gui-preview" / "media"


@contextmanager
def service(script, ready, *flags):
    stderr = ready.with_suffix(".stderr")
    with stderr.open("wb") as errors:
        process = subprocess.Popen(
            [sys.executable, "-u", str(FIXTURES / script), "--port", "0",
             "--ready-file", str(ready), "--call-log", str(ready.with_suffix(".jsonl")), *flags],
            stderr=errors,
            stdout=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW if WINDOWS else 0,
        )
        try:
            for _ in range(600):
                if ready.is_file():
                    yield ready.read_text(encoding="utf-8").strip()
                    return
                if process.poll() is not None:
                    break
                time.sleep(0.05)
            raise RuntimeError(f"fixture did not start: {stderr.read_text()}")
        finally:
            process.terminate()
            process.wait(timeout=10)


class Features(HTMLParser):
    def __init__(self, source):
        super().__init__(convert_charrefs=True)
        self.tables = []
        self.blocks = []
        self.depth = 0
        self.current = None
        self.feed(source)

    def handle_starttag(self, tag, values):
        attr = dict(values)
        if tag == "table":
            classes = attr.get("class", "").split()
            if self.current is None and ("email-card" in classes or "design-hero-caption" in classes):
                self.depth = 1
                self.current = {"table": attr, "elements": [], "text": []}
                self.blocks.append(self.current)
                if "pick-of-the-week" in classes:
                    self.tables.append(self.current)
            elif self.current is not None:
                self.depth += 1
        if self.current is not None:
            self.current["elements"].append((tag, attr))

    def handle_endtag(self, tag):
        if tag == "table" and self.current is not None:
            self.depth -= 1
            if self.depth == 0:
                self.current = None

    def handle_data(self, data):
        if self.current is not None:
            self.current["text"].append(data)


def choice(key, media_type, section, **fields):
    config = {
        "Enabled": True, "Heading": "Beverly’s Pick of the Week",
        "ShowAutomatic": True, "Stars": 4, "Review": "Watch <this> & enjoy.\nSecond line.",
        "Selection": {"RatingKey": key, "Type": media_type, "SectionId": section,
                      "ServerId": "fixture-current", "Guid": f"plex://{media_type}/pick-{key}"},
    }
    config.update(fields)
    return config


def get_media_parts(path):
    message = BytesParser(policy=policy.default).parsebytes(path.read_bytes())
    return {part["Content-ID"].strip("<>"): part for part in message.walk() if part["Content-ID"]}, {
        part.get_content_type(): part.get_content() for part in message.walk()
        if part.get_content_type() in ("text/html", "text/plain")
    }


def inline_style(element):
    return dict(piece.strip().split(":", 1) for piece in element.get("style", "").split(";") if ":" in piece)


def has_class(element, name):
    return name in element.get("class", "").split()


def hero_footers(features):
    return [
        [attr for tag, attr in table["elements"] if tag == "td" and has_class(attr, "pick-reading")]
        for table in features.tables
    ]

def rendition_style(features, cid):
    return next(
        inline_style(attr)
        for block in features.blocks for tag, attr in block["elements"]
        if tag == "img" and attr.get("src") == "cid:" + cid
    )


def decoded_logo_pixels(png):
    program = shutil.which("magick")
    if program is None and not WINDOWS:
        program = shutil.which("convert")
    width, height = struct.unpack(">II", png[16:24])
    if program:
        channel_size = 2
        pixels = bytearray(subprocess.run(
            [program, "PNG:-", "-alpha", "on", "-depth", "16", "RGBA:-"],
            input=png, capture_output=True, check=True, timeout=15,
        ).stdout)
    elif WINDOWS:
        channel_size = 1
        with tempfile.TemporaryDirectory(prefix="tautweekly-logo-") as directory:
            path = Path(directory) / "logo.png"
            path.write_bytes(png)
            command = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$image = [System.Drawing.Bitmap]::new($env:TAUTWEEKLY_TEST_LOGO_FILE)
$rect = [System.Drawing.Rectangle]::new(0, 0, $image.Width, $image.Height)
$data = $image.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly,
    [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
try {
    $rowLength = 4 * $image.Width
    $output = [Console]::OpenStandardOutput()
    $row = [byte[]]::new($rowLength)
    for ($y = 0; $y -lt $image.Height; $y++) {
        $source = [IntPtr]::Add($data.Scan0, $y * $data.Stride)
        [System.Runtime.InteropServices.Marshal]::Copy($source, $row, 0, $rowLength)
        $output.Write($row, 0, $rowLength)
    }
} finally {
    $image.UnlockBits($data)
    $image.Dispose()
}
"""
            # Windows returns BGRA. Since both sides use the same decoder,
            # their channel order does not affect the comparison.
            pixels = bytearray(subprocess.run(
                ["powershell", "-NoProfile", "-NonInteractive", "-Command", command],
                env=dict(os.environ, TAUTWEEKLY_TEST_LOGO_FILE=str(path)),
                capture_output=True, check=True, timeout=15,
            ).stdout)
    else:
        raise RuntimeError("ImageMagick is required to compare differently encoded logo PNGs")
    stride = channel_size * 4
    rgb_size = channel_size * 3
    assert len(pixels) == width * height * stride
    # RGB beneath fully transparent pixels does not contribute to the artwork.
    for offset in range(0, len(pixels), stride):
        if not any(pixels[offset + rgb_size:offset + stride]):
            pixels[offset:offset + rgb_size] = bytes(rgb_size)
    return pixels


def assert_pick_display(html, *, stars=4, has_review=True, mail=False, has_logo=None):
    features = Features(html)
    assert len(features.tables) == 2, "Both responsive Pick cards must render"
    desktop, mobile = features.tables
    captions = [block for block in features.blocks if has_class(block["table"], "design-hero-caption")
                and DISPLAY_HEADING in "".join(block["text"])]
    assert len(captions) == 1 and features.blocks[features.blocks.index(mobile) - 1] is captions[0]
    assert DISPLAY_HEADING in "".join(desktop["text"]) and DISPLAY_HEADING not in "".join(mobile["text"])
    src = "cid:icon_pick_clapper" if mail else "pick-clapper.gif"
    assert any(tag == "img" and attr.get("src", "").endswith(src) and attr.get("width") == "42"
               for tag, attr in desktop["elements"])
    assert any(tag == "img" and attr.get("src", "").endswith(src) and attr.get("width") == "34"
               for tag, attr in captions[0]["elements"])
    assert not any(attr.get("src", "").endswith(src) for _, attr in mobile["elements"])
    assert not any(has_class(attr, "design-desktop-logo") for _, attr in mobile["elements"])
    if has_logo is not None:
        assert any(has_class(attr, "design-desktop-logo") for _, attr in desktop["elements"]) == has_logo

    for index, (table, footers) in enumerate(zip(features.tables, hero_footers(features))):
        if not (stars or has_review):
            assert not footers
            assert all(not (has_class(attr, "pick-stars") or has_class(attr, "pick-review"))
                       for _, attr in table["elements"])
            continue
        footer, = footers
        if index == 0:
            assert footer.get("colspan") == "2"
        footer_style = inline_style(footer)
        assert footer_style["border-top"] == inline_style(table["table"])["border"]
        assert footer.get("bgcolor") == footer_style["background-color"] == "#211e18"
        rating_src = "cid:icon_pick_star" if mail else "pick-star.gif"
        filled = [attr for tag, attr in table["elements"] if tag == "img" and attr.get("src", "").endswith(rating_src)]
        empty = [attr for _, attr in table["elements"] if has_class(attr, "pick-star-empty")]
        assert len(filled) == stars and len(empty) == (5 - stars if stars else 0)
        if stars:
            assert any(has_class(attr, "pick-stars") and attr.get("aria-label") == f"Personal rating {stars} out of 5 stars"
                       for _, attr in table["elements"])
            assert f"{stars} out of 5" not in "".join(table["text"])
        reviews = [attr for _, attr in table["elements"] if has_class(attr, "pick-review")]
        assert bool(reviews) == has_review
        if has_review:
            assert len(reviews) == 1 and inline_style(reviews[0])["font-size"] == "12px"
    return features


def run_engine(engine, work, taur_url, smtp_port, state, missing, email_path, mail_archive,
               *, smoke=False, lookup_repair_only=False, display_repair_only=False,
               hero_parity_only=False, verified_hero_only=False, automatic_hero_only=False,
               app_root=None, legacy_card=False):
    relative, program, container = ENGINES[engine]
    executable = shutil.which(program)
    if executable is None:
        raise RuntimeError(f"{program} is required to test the {engine} payload")
    source = app_root if app_root is not None else ROOT / relative
    app = work / engine / "app"
    shutil.copytree(source, app)
    data = work / engine / "data" if container else app
    if container:
        shutil.copytree(app / "assets-default", data / "assets")
    output = data / "output"
    base = json.loads((app / "config.example.json").read_text(encoding="utf-8-sig"))
    # Dial the local fixture by DNS so the numeric pin must preserve the
    # original Host header. The fixture listens on IPv4 only.
    plex_url = taur_url.replace("127.0.0.1", "localhost")
    base.update({
        "TautulliUrl": taur_url, "ApiKey": "virtual-api-key",
        "PlexServerUrl": plex_url, "PlexToken": "virtual-plex-token",
        "IncludedLibraryIds": ["10", "20"], "ExcludedUserIds": [], "ExcludedEmails": [],
        "DaysBack": 7, "MaxMovies": 4, "MaxTv": 4, "SendDelaySeconds": 0,
        "CustomTextCardEnabled": True, "CustomTextCardBody": "Independent custom card.",
        "TestEmail": "recipient@example.com", "FromEmail": "sender@example.com",
        "FromName": "TautWeekly Integration", "SmtpHost": "127.0.0.1", "SmtpPort": smtp_port,
        "SmtpEnableSsl": False, "SmtpUseAuthentication": False, "SmtpTimeoutSeconds": 5,
        "TestSendDelaySeconds": 0,
    })
    if legacy_card:
        base.pop("CustomTextCardDocument", None)
    else:
        base["CustomTextCardDocument"] = {
            "version": 1,
            "paragraphs": [{"align": "center", "runs": [
                {"text": "Independent ", "bold": True},
                {"text": "custom card.", "href": "https://status.example.test/"},
            ]}],
        }

    plain_card = "Independent custom card."
    if not legacy_card:
        plain_card += " (https://status.example.test/)"

    def render(name, pick, *, user="1", scenario="active", mode="PreviewAll", libraries=None,
               direct_plex=True):
        state.write_text(scenario, encoding="ascii")
        case = work / engine / name
        case.mkdir()
        call_log = work / "tautulli.jsonl"
        call_start = call_log.stat().st_size
        config = dict(base, PickOfTheWeek=pick)
        if libraries is not None:
            config["IncludedLibraryIds"] = libraries
        if not direct_plex:
            config["PlexToken"] = "unavailable-virtual-plex-token"
        config_path = data / "config.json"
        config_path.write_text(json.dumps(config), encoding="utf-8")
        env = dict(
            os.environ, TAUTWEEKLY_DATA_DIR=str(data), TAUTWEEKLY_CONFIG=str(config_path),
            TAUTWEEKLY_TEST_PLEX_WATCH_URL=taur_url + "/watch",
            TAUTWEEKLY_TEST_PLEX_METADATA_PROVIDER_URL=taur_url + "/hosted",
        )
        args = [executable, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", str(app / "TautWeekly.ps1"), "-ConfigPath", str(config_path),
                "-Mode", mode, "-UserId", user, "-NoOpen"]
        if mode == "SendWelcome":
            args.append("-ConfirmWelcome")
        if mode != "PreviewAll":
            email_path.unlink(missing_ok=True)
        prior_mail = set(mail_archive.glob("*.eml"))
        result = subprocess.run(args, env=env, capture_output=True, timeout=240)
        (case / "stdout.txt").write_bytes(result.stdout)
        (case / "stderr.txt").write_bytes(result.stderr)
        assert result.returncode == 0, f"{engine}/{name} failed.\n{result.stdout.decode(errors='replace')}\n{result.stderr.decode(errors='replace')}"
        with call_log.open("rb") as requests:
            requests.seek(call_start)
            calls = [json.loads(line) for line in requests]
        if name.startswith(("odyssey-", "street-fighter-")):
            (case / "requests.json").write_text(json.dumps(calls), encoding="utf-8")
        assert all("x-plex-token" not in str(call["query"]).lower() for call in calls)
        pick_requests = [
            call for call in calls if call["path"] in {
                "/library/metadata/" + MOVIE, "/library/metadata/" + SHOW,
                "/library/metadata/9800",
            }
        ]
        if name in {"disabled", "blank", "excluded", "archived", "mismatched-server"}:
            assert not pick_requests, f"{engine}/{name}: selected item was queried out of scope"
        for call in pick_requests:
            assert call["has_plex_token"] and call["host"].startswith("localhost:")
        if name == "late-unavailable":
            assert len(pick_requests) == 2, "The renderer did not recheck the pick before output"
        if name == "batch-invalidation":
            assert len(pick_requests) == 3, "The renderer did not recheck the pick before the second delivery"
        if name == "cross-item-art":
            assert not any("9800" in call["request_target"] for call in calls), "Plex gave artwork for a different item"
        if name == "fallback-pick-art":
            assert not any(
                call["path"].endswith(("/thumb/2000", "/banner/2000")) or
                call["query"].get("url", "").endswith(("/thumb/2000", "/banner/2000")) or
                "9800" in call["request_target"]
                for call in calls
            ), "Conflicting Tautulli or cross-item Plex artwork hints were used"
            logo_calls = [call["path"] for call in calls if call["path"].startswith(f"/library/metadata/{MOVIE}/")]
            assert logo_calls.index(f"/library/metadata/{MOVIE}/clearLogo/2001") < logo_calls.index(f"/library/metadata/{MOVIE}/images")
        scoped_lookup = [
            call for call in calls
            if call["path"].startswith("/library/sections/") and call["path"].endswith("/all")
        ]
        if name in {
            "exact-section-absent", "exact-guid-absent", "scoped-identity-conflict",
            "scoped-title-conflict", "scoped-incomplete", "scoped-incomplete-header",
        }:
            assert scoped_lookup, f"{name}: no live library proof requested"
            for call in scoped_lookup:
                assert call["path"] == "/library/sections/10/all"
                assert call["query"]["title"] == "The Odyssey" and call["query"]["type"] == "1"
                assert call["plex_container_start"] == "0" and call["plex_container_size"] == "12"
                assert call["has_plex_token"] and call["host"].startswith("localhost:")
        elif name in {"exact-section-conflict", "exact-section-key"}:
            assert not scoped_lookup, f"{name}: exact section evidence was ignored"
        if mode == "SendTestAll":
            captured = []
            for path in sorted(set(mail_archive.glob("*.eml")) - prior_mail):
                destination = case / path.name
                shutil.copy2(path, destination)
                captured.append(get_media_parts(destination))
            return captured
        if mode != "PreviewAll":
            destination = case / "message.eml"
            shutil.copy2(email_path, destination)
            return get_media_parts(destination)
        for artifact in output.glob("preview-*.html"):
            shutil.copy2(artifact, case / artifact.name)
        if (output / "media").is_dir():
            for asset in (output / "media").glob("pick_*"):
                shutil.copy2(asset, case / asset.name)
        return (case / "preview-all-04-normal-newsletter.html").read_text(encoding="utf-8-sig")

    def automatic_border(html, clapper_mode=False):
        source = 'src="cid:icon_hot"' if clapper_mode else "hot.gif"
        hot_icon = html.index(source)
        start = html.rindex('<table class="email-card"', 0, hot_icon)
        return html[start:html.index(">", start)]

    def assert_welcome(movie):
        cids, parts = render("welcome-mime", movie, mode="SendWelcome")
        assert "icon_pick_clapper" in cids and "icon_hot" in cids
        assert "WELCOME ABOARD" in parts["text/plain"] and "The Odyssey" in parts["text/plain"]
        assert plain_card in parts["text/plain"]
        assert "border:1px solid #2b2b2b;" in automatic_border(parts["text/html"], clapper_mode=True)

    def assert_lookup_compatibility(movie):
        cases = (
            ("exact-section-key", True),
            ("exact-section-absent", True),
            ("exact-guid-absent", True),
            ("exact-section-conflict", False),
            ("scoped-identity-conflict", False),
            ("scoped-title-conflict", False),
            ("scoped-incomplete", False),
            ("scoped-incomplete-header", False),
        )
        for name, expected_pick in cases:
            missing.write_text(name, encoding="ascii")
            try:
                html = render(name, movie)
                assert len(Features(html).tables) == (2 if expected_pick else 0), f"{engine}/{name}: wrong pick state"
                assert "HOT NEW RELEASE" in html
            finally:
                missing.unlink()

        missing.write_text("png-pick-artwork", encoding="ascii")
        try:
            cids, parts = render("png-pick-artwork", movie, mode="SendTest")
            for cid in ("pick_poster", "pick_banner"):
                assert cids[cid].get_content_type() == "image/png"
                assert cids[cid].get_payload(decode=True).startswith(b"\x89PNG\r\n\x1a\n")
                assert f'src="cid:{cid}"' in parts["text/html"]
        finally:
            missing.unlink()

    def assert_artwork_parity(movie):
        for name, poster, banner, logo, stars, review in (
            ("preferred-pick-art", "hadestown.jpg", "lioness.jpg", "the-odyssey-logo.png", 5, movie["Review"]),
            ("fallback-pick-art", "the-odyssey.jpg", "spider-man-brand-new-day.jpg", "hadestown-logo.png", 1, ""),
        ):
            missing.write_text(name, encoding="ascii")
            try:
                cids, parts = render(name, dict(movie, Stars=stars, Review=review), mode="SendTest")
                features = assert_pick_display(parts["text/html"], stars=stars, has_review=bool(review), mail=True)
                assert cids["pick_poster"].get_content_type() == "image/jpeg"
                assert cids["pick_poster"].get_payload(decode=True) == (ART_FIXTURES / poster).read_bytes()
                assert cids["pick_banner"].get_content_type() == "image/jpeg"
                assert cids["pick_banner"].get_payload(decode=True) == (ART_FIXTURES / banner).read_bytes()
                assert "recipient_watched" in cids and "recipient_watched_desktop" in cids
                if name == "preferred-pick-art":
                    poster_cid = f"poster_{MOVIE}"
                    assert cids[poster_cid].get_payload(decode=True) == cids["pick_poster"].get_payload(decode=True)
                    assert cids["hero_banner"].get_payload(decode=True) == cids["pick_banner"].get_payload(decode=True)
                    assert rendition_style(features, poster_cid) == rendition_style(features, "pick_poster")
                    assert rendition_style(features, "hero_banner") == rendition_style(features, "pick_banner")
                if name == "fallback-pick-art" or engine == "windows" or shutil.which("magick") or shutil.which("identify"):
                    png = cids["pick_logo"]
                    assert png.get_content_type() == "image/png"
                    assert png.get_payload(decode=True)[:8] == b"\x89PNG\r\n\x1a\n"
                    logo_size = struct.unpack(">II", (ART_FIXTURES / logo).read_bytes()[16:24])
                    assert struct.unpack(">II", png.get_payload(decode=True)[16:24]) == logo_size
                    if name == "preferred-pick-art":
                        hero_logo = cids["hero_logo"].get_payload(decode=True)
                        pick_logo = png.get_payload(decode=True)
                        assert struct.unpack(">II", hero_logo[16:24]) == logo_size
                        assert hero_logo == pick_logo or decoded_logo_pixels(hero_logo) == decoded_logo_pixels(pick_logo)
                        assert rendition_style(features, "hero_logo") == rendition_style(features, "pick_logo")
            finally:
                missing.unlink()

    def assert_current_hero_artwork(movie, *, automatic_only=False, verified_only=False):
        def logo_lookup_summary(case_name, key):
            case = work / engine / case_name
            calls = json.loads((case / "requests.json").read_text(encoding="utf-8"))
            prefix = f"/library/metadata/{key}/"
            paths = [call["path"].removeprefix(prefix).split("/", 1)[0]
                     for call in calls if call["path"].startswith(prefix)]
            counts = [f"Plex {path}={paths.count(path)}" for path in ("clearLogos", "clearLogo", "images", "file")]
            requests = [call["query"] for call in calls]
            exports = sum(query.get("cmd") == "export_metadata" and query.get("rating_key") == key and
                          query.get("logo_level") == "9" for query in requests)
            counts.append(f"Tautulli logo exports={exports}")
            if exports:
                for command in ("get_exports_table", "download_export"):
                    counts.append(f"{command}={sum(query.get('cmd') == command for query in requests)}")
                try:
                    diagnostic_path = output / "media" / f"logo_probe_{key}.json"
                    diagnostic = json.loads(diagnostic_path.read_text(encoding="utf-8-sig"))
                except (OSError, ValueError):
                    counts.append("logo export diagnostic unavailable")
                else:
                    for phase in ("Complete", "Downloaded", "IsZip", "ArchiveRead", "LogoFound"):
                        counts.append(f"{phase}={bool(diagnostic.get(phase))}")
                    counts.append(f"archive files={len(diagnostic.get('ExportedFiles', []))}")
            return ", ".join(counts)

        def check_artwork(case_name, key, cids, parts, prefix, poster_cid, expected, *, ranked_logo):
            names = (poster_cid, f"{prefix}_banner", f"{prefix}_logo")
            mismatches = []
            context = f"{engine}/{case_name}/{prefix}"
            for cid, asset in zip(names, expected):
                if cid not in cids:
                    mismatches.append(f"missing {cid} ({asset})")
                    continue
                assert f'src="cid:{cid}"' in parts["text/html"], f"{context}: MIME part {cid} is absent from HTML"
                delivered = cids[cid].get_payload(decode=True)
                fixture = (FIXTURES / "pick-newsletter-artwork" / asset) if asset.endswith("-poster.jpg") else (ART_FIXTURES / asset)
                reference = fixture.read_bytes()
                assert cids[cid].get_content_type() == ("image/png" if asset.endswith(".png") else "image/jpeg"), f"{context}: invalid MIME type for {cid}"
                if ranked_logo and cid.endswith("_logo"):
                    # The original ranked clearLogo pipeline can re-encode
                    # the PNG. Both roles must still deliver the same logo.
                    assert delivered[:8] == b"\x89PNG\r\n\x1a\n" and delivered[16:24] == reference[16:24], f"{context}: invalid ranked logo"
                elif delivered != reference:
                    mismatches.append(f"{cid} differs from {asset}")
            if mismatches:
                evidence = logo_lookup_summary(case_name, key)
                raise AssertionError(f"{context}: {'; '.join(mismatches)}. Artwork requests: {evidence}")
            return tuple(cids[cid].get_payload(decode=True) for cid in names)

        if not automatic_only:
            root = f"/library/metadata/{MOVIE}"
            for name, selected, asset in (
                ("odyssey-native-banner", "banner/3000", "lioness.jpg"),
                ("odyssey-changed-background", "art/6000", "spider-man-brand-new-day.jpg"),
            ):
                missing.write_text(name, encoding="ascii")
                try:
                    for scenario, heading in (("active", "HOT NEW RELEASE"), ("quiet", "TRENDING THIS WEEK")):
                        case_name = f"{name}-{scenario}"
                        print(f"[CASE] Pick artwork SMTP: {engine}/{case_name}", flush=True)
                        cids, parts = render(case_name, movie, scenario=scenario, mode="SendTest")
                        assert f"{heading}: The Odyssey" in parts["text/plain"], case_name
                        assert "Beverly’s Pick of the Week: The Odyssey" in parts["text/plain"], case_name
                        expected = ("odyssey-poster.jpg", asset, "the-odyssey-logo.png")
                        check_artwork(case_name, MOVIE, cids, parts, "hero", f"poster_{MOVIE}", expected, ranked_logo=False)
                        check_artwork(case_name, MOVIE, cids, parts, "pick", "pick_poster", expected, ranked_logo=False)

                        features = assert_pick_display(parts["text/html"], mail=True, has_logo=True)
                        caption, = (index for index, block in enumerate(features.blocks)
                                    if has_class(block["table"], "design-hero-caption") and heading in "".join(block["text"]))
                        for block, cid in ((features.blocks[caption + 1], "hero_banner"),
                                           (features.tables[1], "pick_banner")):
                            banners = [attr.get("src") for tag, attr in block["elements"]
                                       if tag == "img" and has_class(attr, "design-mobile-banner")]
                            assert banners == [f"cid:{cid}"], case_name
                        calls = json.loads((work / engine / case_name / "requests.json").read_text(encoding="utf-8"))
                        assert any(call["path"] == f"{root}/{selected}" and call["has_plex_token"] for call in calls), case_name
                        assert not any(call["path"] == f"{root}/art/5000" or
                                       call["query"].get("img") == f"{root}/art/5000" for call in calls), case_name
                        if name == "odyssey-changed-background":
                            assert any(call["path"] == f"{root}/banner/3000" for call in calls), case_name
                finally:
                    missing.unlink()

            missing.write_text("odyssey-native-banner", encoding="ascii")
            try:
                case_name = "odyssey-native-banner-plex-unavailable"
                print(f"[CASE] Pick artwork SMTP: {engine}/{case_name}", flush=True)
                cids, parts = render(case_name, movie, mode="SendTest", direct_plex=False)
                assert "HOT NEW RELEASE: The Odyssey" in parts["text/plain"]
                assert not Features(parts["text/html"]).tables
                assert cids["hero_banner"].get_payload(decode=True) == (ART_FIXTURES / "hadestown.jpg").read_bytes()
            finally:
                missing.unlink()

            missing.write_text("odyssey-stale-history", encoding="ascii")
            try:
                case_name = "odyssey-stale-history-quiet"
                print(f"[CASE] Pick artwork SMTP: {engine}/{case_name}", flush=True)
                cids, parts = render(case_name, movie, scenario="quiet", mode="SendTest")
                assert "TRENDING THIS WEEK: The Odyssey" in parts["text/plain"]
                assert "Beverly’s Pick of the Week: The Odyssey" in parts["text/plain"]
                assert cids["hero_banner"].get_payload(decode=True) == (ART_FIXTURES / "hadestown.jpg").read_bytes()
                assert cids["pick_banner"].get_payload(decode=True) == (ART_FIXTURES / "lioness.jpg").read_bytes()
            finally:
                missing.unlink()

        if verified_only:
            return

        for name, scenario, key, title, backdrop, height, expected in (
            ("odyssey-hero", "active", MOVIE, "The Odyssey", "banner/5000", "420",
             ("odyssey-poster.jpg", "spider-man-brand-new-day.jpg", "the-odyssey-logo.png")),
            ("odyssey-hero", "quiet", MOVIE, "The Odyssey", "banner/5000", "420",
             ("odyssey-poster.jpg", "spider-man-brand-new-day.jpg", "the-odyssey-logo.png")),
            ("street-fighter-hero", "active", STREET_FIGHTER, "Street Fighter", "banner/1000", "420",
             ("street-fighter-poster.jpg", "lioness.jpg", "hadestown-logo.png")),
            ("odyssey-background", "active", MOVIE, "The Odyssey", "art/5000", "600",
             ("odyssey-poster.jpg", "hadestown.jpg", "the-odyssey-logo.png")),
            ("odyssey-export-logo", "active", MOVIE, "The Odyssey", "banner/5000", "420",
             ("odyssey-poster.jpg", "spider-man-brand-new-day.jpg", "the-odyssey-logo.png")),
        ):
            missing.write_text(name, encoding="ascii")
            try:
                case_name = f"{name}-{scenario}"
                print(f"[CASE] Pick artwork SMTP: {engine}/{case_name}", flush=True)
                cids, parts = render(case_name, choice(key, "movie", "10", Enabled=not automatic_only),
                                     scenario=scenario, mode="SendTest")
                heading = "TRENDING THIS WEEK" if scenario == "quiet" else "HOT NEW RELEASE"
                assert f"{heading}: {title}" in parts["text/plain"], f"{case_name}: wrong automatic hero"
                hero_poster = f"poster_{key}"
                ranked_logo = name == "street-fighter-hero"
                automatic = check_artwork(case_name, key, cids, parts, "hero", hero_poster, expected, ranked_logo=ranked_logo)
                if automatic_only:
                    assert not Features(parts["text/html"]).tables
                    continue
                assert f"Beverly’s Pick of the Week: {title}" in parts["text/plain"], f"{case_name}: configured Pick missing from SMTP"
                picked = check_artwork(case_name, key, cids, parts, "pick", "pick_poster", expected, ranked_logo=ranked_logo)
                assert automatic[:2] == picked[:2]
                assert (automatic[2] == picked[2] or
                        decoded_logo_pixels(automatic[2]) == decoded_logo_pixels(picked[2])), case_name
                features = assert_pick_display(parts["text/html"], mail=True, has_logo=True)
                assert title in "".join(features.tables[1]["text"])
                assert title not in "".join(features.tables[0]["text"])
                automatic_caption, = (index for index, block in enumerate(features.blocks)
                                      if has_class(block["table"], "design-hero-caption") and heading in "".join(block["text"]))
                assert title in "".join(features.blocks[automatic_caption + 1]["text"])
                assert title not in "".join(features.blocks[automatic_caption - 1]["text"])
                for left, right in ((hero_poster, "pick_poster"), ("hero_banner", "pick_banner"), ("hero_logo", "pick_logo")):
                    assert rendition_style(features, left) == rendition_style(features, right)
                calls = json.loads((work / engine / case_name / "requests.json").read_text(encoding="utf-8"))
                exact_path = f"/library/metadata/{key}"
                proxy = [call for call in calls if call["query"].get("cmd") == "pms_image_proxy" and
                         call["query"].get("rating_key") == key]
                assert any(call["query"].get("fallback") == "poster" and call["has_api_key"] for call in proxy)
                if name == "odyssey-background":
                    assert any(call["path"] == exact_path + "/art/3000" and call["has_plex_token"] for call in calls)
                    assert any(call["path"] == exact_path + "/thumb" and call["has_plex_token"] for call in calls)
                    assert any(call["path"] == exact_path + "/thumb/3000" and call["has_plex_token"] for call in calls)
                else:
                    assert any(call["query"].get("img") == f"{exact_path}/{backdrop}" and
                               call["query"].get("height") == height and call["query"].get("fallback") == "art" and
                               call["has_api_key"] for call in proxy)
                if name == "street-fighter-hero":
                    assert any(call["path"] == exact_path + "/clearLogo/1000" and call["has_plex_token"] for call in calls)
                elif name == "odyssey-export-logo":
                    assert any(call["path"] == exact_path + "/clearLogo/6000" and call["has_plex_token"] for call in calls)
                    assert any(call["query"].get("cmd") == "export_metadata" and call["query"].get("rating_key") == key and
                               call["query"].get("logo_level") == "9" and call["has_api_key"] for call in calls)
                    assert any(call["query"].get("cmd") == "download_export" and call["has_api_key"] for call in calls)
                else:
                    assert any(call["path"] == exact_path + "/file" and call["has_plex_token"] for call in calls)
                    assert not any(call["path"].endswith(("/thumb/2000", "/art/2000")) for call in calls)
            finally:
                missing.unlink()

        if automatic_only:
            return

        # A generic proxy response must never replace the verified native Banner.
        name = "odyssey-generic-proxy"
        missing.write_text(name, encoding="ascii")
        try:
            cids, parts = render(name, movie, mode="SendTest")
            assert "HOT NEW RELEASE: Selected Movie" in parts["text/plain"]
            features = assert_pick_display(parts["text/html"], mail=True, has_logo=True)
            banners = [attr.get("src") for tag, attr in features.tables[1]["elements"]
                       if tag == "img" and has_class(attr, "design-mobile-banner")]
            assert banners == ["cid:pick_banner"], name
            assert cids["pick_banner"].get_content_type() == "image/jpeg", name
            assert cids["pick_banner"].get_payload(decode=True) == (ART_FIXTURES / "lioness.jpg").read_bytes(), name
            calls = json.loads((work / engine / name / "requests.json").read_text(encoding="utf-8"))
            root = f"/library/metadata/{MOVIE}"
            banner_path = f"{root}/banner/5000"
            assert any(call["path"] == banner_path and call["has_plex_token"] for call in calls), name
            art_proxy = [call for call in calls if call["query"].get("cmd") == "pms_image_proxy" and
                         call["query"].get("rating_key") == MOVIE and call["query"].get("fallback") == "art"]
            assert any(call["query"].get("img") == banner_path and call["has_api_key"] for call in art_proxy)
            assert all(call["query"].get("img", "").startswith(f"{root}/banner/") for call in art_proxy), name
            assert not any(call["path"] == f"{root}/art" or call["path"].startswith(f"{root}/art/")
                           for call in calls), name
        finally:
            missing.unlink()

        name = "odyssey-missing-art"
        missing.write_text(name, encoding="ascii")
        try:
            cids, parts = render(name, movie, mode="SendTest")
            features = assert_pick_display(parts["text/html"], mail=True, has_logo=False)
            for table in features.tables:
                assert "The Odyssey" in "".join(table["text"])
                assert not any(has_class(attr, "design-mobile-banner") for _, attr in table["elements"])
            assert "HOT NEW RELEASE: Selected Movie" in parts["text/plain"]
            assert not set(cids) & {"pick_poster", "pick_banner", "pick_logo"}
            calls = json.loads((work / engine / name / "requests.json").read_text(encoding="utf-8"))
            assert any(call["path"] == f"/library/metadata/{MOVIE}/banner/4000" or
                       call["query"].get("img") == f"/library/metadata/{MOVIE}/banner/4000" for call in calls)
            assert not any("forbidden-art" in call["request_target"] or "9800" in call["request_target"] for call in calls)
            assert not any(call["path"].startswith("/photo/") for call in calls), "Plex transcode could follow the redirect"
            assert not any(call["query"].get("cmd") == "export_metadata" and call["query"].get("rating_key") == MOVIE
                           for call in calls)
        finally:
            missing.unlink()

        name = "odyssey-conflicting-identity"
        missing.write_text(name, encoding="ascii")
        try:
            cids, parts = render(name, movie, mode="SendTest")
            assert "HOT NEW RELEASE: Selected Movie" in parts["text/plain"]
            assert not set(cids) & {"pick_poster", "pick_banner", "pick_logo"}
            features = Features(parts["text/html"])
            assert not features.tables
            calls = json.loads((work / engine / name / "requests.json").read_text(encoding="utf-8"))
            path = f"/library/metadata/{MOVIE}"
            assert any(call["path"] == path and call["query"].get("includeOptionalElements") == "Rating,Image"
                       for call in calls), "Pick did not verify Plex identity"
            assert not any(call["path"].startswith(path + "/") for call in calls), "Artwork for an unverified item was queried"
            assert not any(call["query"].get("rating_key") == MOVIE and
                           call["query"].get("cmd") in {"pms_image_proxy", "export_metadata"} for call in calls)
        finally:
            missing.unlink()

    def assert_display_variants(movie):
        quiet_stacked = render("quiet-stacked", dict(movie, StackedBorderOpacity=0), scenario="quiet")
        assert "popcorn.gif" in quiet_stacked
        transparent = assert_pick_display(quiet_stacked).tables
        assert all("solid transparent" in table["table"]["style"] for table in transparent)

        custom_border = render("custom-border", dict(movie, StackedBorderColor="#B36DF1", StackedBorderOpacity=60))
        custom_tables = assert_pick_display(custom_border).tables
        assert all("rgba(179,109,241,0.6)" in table["table"]["style"] for table in custom_tables)

        for name, color, expected in (
            ("blank-stacked-border", "", "rgba(229,160,13,0.34)"),
            ("invalid-stacked-border", "blue", "rgba(229,160,13,0.34)"),
            ("saved-blue-stacked-border", "#72AEF7", "rgba(114,174,247,0.34)"),
        ):
            tables = assert_pick_display(render(name, dict(movie, StackedBorderColor=color))).tables
            assert all(expected in inline_style(table["table"])["border"] for table in tables)

        missing.touch()
        try:
            fallback = render("unavailable", dict(movie, ShowAutomatic=False))
            assert not Features(fallback).tables and "HOT NEW RELEASE" in fallback
        finally:
            missing.unlink()

    movie = choice(MOVIE, "movie", "10")
    show = choice(SHOW, "show", "20", ShowAutomatic=False, Review="", Stars=0)
    if hero_parity_only or verified_hero_only or automatic_hero_only:
        assert_current_hero_artwork(movie, automatic_only=automatic_hero_only, verified_only=verified_hero_only)
        return
    if not smoke and not display_repair_only:
        assert_lookup_compatibility(movie)
    if lookup_repair_only:
        return
    stacked = render("stacked", movie)
    card = stacked.index('class="email-card custom-text-card"')
    first_pick = stacked.index("pick-of-the-week", card)
    if legacy_card:
        assert "Independent custom card." in stacked[card:first_pick]
    else:
        assert '<strong>Independent </strong>' in stacked[card:first_pick]
        assert 'href="https://status.example.test/"' in stacked[card:first_pick]
    tables = (Features(stacked) if smoke else assert_pick_display(stacked)).tables
    assert len(tables) == 2, f"{engine}: both Pick variants are required (see {work})"
    expected_stacked = "rgba(229,160,13,0.34)"
    # Published-smoke also runs against older versions with the blue default.
    if smoke and app_root is not None and base["PickOfTheWeek"].get("StackedBorderColor", "").lower() == "#72aef7":
        expected_stacked = "rgba(114,174,247,0.34)"
    for table in tables:
        assert expected_stacked in table["table"]["style"]
        assert "94%" in table["text"] and "97%" in table["text"]
        assert "Watch <this> & enjoy." in table["text"] and "Second line." in table["text"]
        assert any(attr.get("class") == "pick-review" and "font-size:12px" in attr["style"]
                   for _, attr in table["elements"])
        assert sum(attr.get("src", "").endswith("pick-star.gif") for _, attr in table["elements"]) == 4
        assert "4 out of 5" not in "".join(table["text"])
    assert any(attr.get("class") == "recipient-watched-desktop-icon" or attr.get("src", "").endswith("watched-desktop.png")
               for _, attr in tables[0]["elements"])
    assert any(attr.get("class") == "recipient-watched-title-tail" for _, attr in tables[1]["elements"])
    assert not any(attr.get("class") == "design-desktop-logo" for _, attr in tables[1]["elements"])
    assert "HOT NEW RELEASE" in stacked
    assert "border:1px solid #e5a00d;" in automatic_border(stacked)
    replacement = render("replacement", show)
    assert "HOT NEW RELEASE" not in replacement
    replacement_features = Features(replacement) if smoke else assert_pick_display(replacement, stars=0, has_review=False, has_logo=False)
    for table in replacement_features.tables:
        assert "solid #e5a00d" in table["table"]["style"]
        assert "House of the Dragon" in table["text"] and "8.3" in table["text"]
        assert all("watched" not in attr.get("class", "") for _, attr in table["elements"])
        assert all(attr.get("class") not in ("design-desktop-logo", "pick-stars", "pick-review")
                   for _, attr in table["elements"])

    quiet = render("quiet-no-automatic", movie, scenario="quiet-no-global-history")
    assert "HOT NEW RELEASE" not in quiet and "popcorn.gif" not in quiet
    quiet_tables = (Features(quiet) if smoke else assert_pick_display(quiet)).tables
    assert len(quiet_tables) == 2 and all("solid #e5a00d" in table["table"]["style"] for table in quiet_tables)
    disabled = render("disabled", dict(movie, Enabled=False))
    assert not Features(disabled).tables and "pick-clapper.gif" not in disabled and "HOT NEW RELEASE" in disabled
    if not smoke:
        review_only = render("review-without-stars", dict(movie, Stars=0))
        assert_pick_display(review_only, stars=0)
        assert_display_variants(movie)
        assert_artwork_parity(movie)
        assert_current_hero_artwork(movie)
    if display_repair_only:
        return

    if smoke:
        assert_welcome(movie)
        batch = render("batch-stable", movie, mode="SendTestAll")
        assert len(batch) == 6
        state_markers = (
            "WELCOME ABOARD", "WELCOME ABOARD", "WELCOME ABOARD",
            "YOU CLOCKED", "QUIET IN THIS SECTOR", "STATS ARE WARMING UP",
        )
        for index, (cids, parts) in enumerate(batch):
            assert "icon_pick_clapper" in cids and "icon_pick_star" in cids and "pick_poster" in cids
            assert state_markers[index] in parts["text/html"]
            assert plain_card in parts["text/plain"] and "The Odyssey" in parts["text/plain"]
        return

    if engine == "windows" or shutil.which("magick") or shutil.which("identify"):
        assert any(attr.get("src", "").endswith(f"pick_logo_{MOVIE}.png") for _, attr in tables[0]["elements"]), "readable PNG logo missing"
    assert any(attr.get("class") == "design-mobile-banner" for _, attr in tables[1]["elements"])
    for path in (work / engine / "stacked").glob("preview-all-0[1-6]-*.html"):
        assert len(Features(path.read_text(encoding="utf-8-sig")).tables) == 2

    other_user = render("other-recipient", movie, user="2")
    assert "recipient-watched" not in str(Features(other_user).tables)

    unavailable_states = [
        ("blank", dict(movie, Selection=None), None),
        ("excluded", movie, ["20"]),
        ("archived", choice("9800", "movie", "98"), ["10", "20", "98"]),
        ("mismatched-server", dict(movie, Selection=dict(movie["Selection"], ServerId="other-server")), None),
        ("wrong-identity", dict(movie, Selection=dict(movie["Selection"], Guid="plex://movie/new-movie")), None),
    ]
    for name, config, libraries in unavailable_states:
        previous = render(name, config, libraries=libraries)
        assert not Features(previous).tables and "pick-clapper.gif" not in previous
        if libraries is None:
            assert "HOT NEW RELEASE" in previous
    missing.write_text("after-first-read", encoding="ascii")
    try:
        previous = render("late-unavailable", dict(movie, ShowAutomatic=False))
        assert not Features(previous).tables and "HOT NEW RELEASE" in previous
    finally:
        missing.unlink()
    missing.write_text("cross-item-art", encoding="ascii")
    try:
        limited = Features(render("cross-item-art", movie)).tables
        assert len(limited) == 2
        assert not any(
            "pick_poster_" in attr.get("src", "") or "pick_banner_" in attr.get("src", "")
            for table in limited for _, attr in table["elements"]
        )
    finally:
        missing.unlink()

    cids, text_parts = render("stacked-mime", movie, mode="SendTest")
    assert cids["icon_pick_clapper"].get_content_type() == "image/gif"
    assert cids["icon_pick_star"].get_content_type() == "image/gif"
    assert "pick_poster" in cids and "pick_banner" in cids and "icon_hot" in cids
    assert cids["pick_poster"].get_content_type() == "image/jpeg"
    assert_pick_display(text_parts["text/html"], mail=True)
    if "pick_logo" in cids:
        assert cids["pick_logo"].get_content_type() == "image/png"
    assert text_parts["text/html"].count('src="cid:icon_pick_star"') == 8
    assert "Beverly’s Pick of the Week" in text_parts["text/plain"]
    assert plain_card in text_parts["text/plain"]
    assert "94%" in text_parts["text/plain"] and "97%" in text_parts["text/plain"]
    assert "★★★★☆" in text_parts["text/plain"] and "4 out of 5" not in text_parts["text/plain"]
    assert text_parts["text/plain"].index("The Odyssey") < text_parts["text/plain"].index("HOT NEW RELEASE")

    cids, text_parts = render("replacement-mime", show, mode="SendTest")
    assert "icon_pick_clapper" in cids and "icon_pick_star" not in cids and "pick_logo" not in cids
    assert "hero_banner" not in cids and "HOT NEW RELEASE" not in text_parts["text/plain"]
    assert "IMDb: 8.3" in text_parts["text/plain"]
    assert_welcome(movie)
    missing.write_text("after-second-read", encoding="ascii")
    try:
        batch = render("batch-invalidation", dict(movie, ShowAutomatic=False), mode="SendTestAll")
        assert len(batch) == 6
        for index, (cids, text_parts) in enumerate(batch):
            if index == 0:
                assert "icon_pick_clapper" in cids and "The Odyssey" in text_parts["text/plain"]
            else:
                assert not any("pick_" in cid for cid in cids)
                assert "The Odyssey" not in text_parts["text/plain"] and "HOT NEW RELEASE" in text_parts["text/plain"]
    finally:
        missing.unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", action="append", choices=ENGINES, required=True)
    parser.add_argument("--app-root", type=Path, help="Verify an extracted package payload for one engine")
    parser.add_argument("--legacy-card", action="store_true", help="Use the plain custom-card format supported by older releases")
    parser.add_argument("--keep", type=Path, help="Retain fixture artifacts in a new or empty directory")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--smoke", action="store_true", help=argparse.SUPPRESS)
    selection.add_argument("--lookup-repair-only", action="store_true", help="Run the Plex lookup compatibility scenarios")
    selection.add_argument("--display-repair-only", action="store_true", help="Run the focused Pick email layout and artwork scenarios")
    selection.add_argument("--hero-parity-only", action="store_true", help="Compare The Odyssey and Street Fighter in captured SMTP")
    selection.add_argument("--verified-hero-only", action="store_true", help="Check verified Banner and selected Background parity in SMTP")
    selection.add_argument("--automatic-hero-only", action="store_true", help="Verify the established automatic artwork without a Pick")
    args = parser.parse_args()

    if args.app_root is not None:
        if len(args.engine) != 1:
            parser.error("--app-root requires exactly one --engine")
        args.app_root = args.app_root.resolve()
        assets = "assets-default" if ENGINES[args.engine[0]][2] else "assets"
        if not all((args.app_root / name).is_file() for name in ("TautWeekly.ps1", "config.example.json")) or not (args.app_root / assets).is_dir():
            parser.error("--app-root must contain the selected engine's packaged renderer, configuration example, and assets")
    if args.keep is not None:
        args.keep = args.keep.resolve()
        if args.keep.exists() and (not args.keep.is_dir() or any(args.keep.iterdir())):
            parser.error("--keep must be a new or empty directory")

    with ExitStack() as stack:
        work = args.keep or Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="tautweekly-pick-")))
        work.mkdir(parents=True, exist_ok=True)
        missing = work / "pick-unavailable"
        state = work / "scenario.txt"
        email_path = work / "picked.eml"
        mail_archive = work / "smtp-messages"
        tautulli = stack.enter_context(service(
            "fake-tautulli.py", work / "tautulli.ready", "--scenario", "active",
            "--state-file", str(state), "--pick-fixtures", "--pick-missing-file", str(missing)
        ))
        smtp = stack.enter_context(service(
            "fake-smtp.py", work / "smtp.ready", "--data-file", str(email_path), "--data-directory", str(mail_archive)
        ))
        smtp_port = int(smtp.rsplit(":", 1)[-1])
        for engine in args.engine:
            run_engine(engine, work, tautulli, smtp_port, state, missing, email_path, mail_archive,
                       smoke=args.smoke, lookup_repair_only=args.lookup_repair_only,
                       display_repair_only=args.display_repair_only, hero_parity_only=args.hero_parity_only,
                       verified_hero_only=args.verified_hero_only, automatic_hero_only=args.automatic_hero_only,
                       app_root=args.app_root, legacy_card=args.legacy_card)
            print(f"[PASS] Pick of the Week: {engine}", flush=True)
        if args.keep:
            print(f"Fixture artifacts: {work}", flush=True)


if __name__ == "__main__":
    main()
