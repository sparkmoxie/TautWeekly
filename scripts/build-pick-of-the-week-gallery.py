#!/usr/bin/env python3
"""Extract the synthetic renderer's feature rows for the public email gallery."""

from __future__ import annotations

import argparse
from html.parser import HTMLParser
from itertools import accumulate
import json
from pathlib import Path
import re


ROOT = Path(__file__).resolve().parents[1]
MEDIA = ROOT / "docs/gui-preview/media"
OUTPUT = ROOT / "docs/examples/pick-feature-samples.js"
FIXTURE = "preview-all-04-normal-newsletter.html"
SAMPLES = {
    "stacked": "stacked",
    "custom-border": "custom-border",
    "quiet-stacked": "quiet-stacked",
    "replacement": "replacement",
    "quiet-no-automatic": "quiet-no-automatic",
    "disabled": "disabled",
    "unavailable": "unavailable",
}
ARTWORK = {
    "media/pick_poster_9007199254740993.jpg": "the-odyssey.jpg",
    "media/pick_banner_9007199254740993.jpg": "the-odyssey.jpg",
    "media/pick_logo_9007199254740993.png": "the-odyssey-logo.png",
    "media/pick_poster_9007199254740995.jpg": "house-of-the-dragon.jpg",
    "media/pick_banner_9007199254740995.jpg": "house-of-the-dragon.jpg",
    "posters/poster_selected-movie.jpg": "hadestown.jpg",
    "media/logo_selected-movie.png": "hadestown-logo.png",
    "posters/poster_quiet-trending-movie.jpg": "motor-city.jpg",
    "media/logo_quiet-trending-movie.png": "motor-city-logo.png",
}


class FeatureRows(HTMLParser):
    def __init__(self, source: str):
        super().__init__(convert_charrefs=False)
        self.source = source
        self.offsets = [0, *accumulate(map(len, source.splitlines(keepends=True)))]
        self.depth = 0
        self.start = 0
        self.rows = []

    def position(self):
        line, column = self.getpos()
        return self.offsets[line - 1] + column

    def handle_starttag(self, tag, attrs):
        if tag != "tr":
            return
        if self.depth:
            self.depth += 1
        elif dict(attrs).get("class") in ("design-hot-desktop", "design-hot-mobile"):
            self.start = self.position()
            self.depth = 1

    def handle_endtag(self, tag):
        if tag == "tr" and self.depth:
            self.depth -= 1
            if self.depth == 0:
                self.rows.append(self.source[self.start : self.position() + len("</tr>")])


def gallery_source(match: re.Match) -> str:
    source = match[1]
    if source.startswith("../assets/"):
        filename = source.removeprefix("../assets/")
    else:
        filename = ARTWORK.get(source)
    if not filename or Path(filename).name != filename or not (MEDIA / filename).is_file():
        raise ValueError(f"Missing approved public artwork mapping for {source!r}")
    return f'src="../gui-preview/media/{filename}"'


def render_state(path: Path) -> str:
    source = path.read_text(encoding="utf-8-sig")
    if "Virtual Viewer" not in source and "Beverly" not in source and "Virtual Plex" not in source:
        raise ValueError("Only synthetic fixture output can enter the gallery")
    parser = FeatureRows(source)
    parser.feed(source)
    parser.close()
    if parser.depth or not parser.rows:
        raise ValueError("Incomplete renderer feature rows")
    rows = "\n".join(parser.rows)
    rows = re.sub(r'\bsrc="([^"]+)"', gallery_source, rows)
    rows = rows.replace("Watch &lt;this&gt; &amp; enjoy.<br>Second line.",
                        "I came for the sea monsters and stayed for the quieter moments.")
    # Keep browser fixtures independent of the Tautulli sample server label.
    rows = rows.replace(" across My Plex ", " across Demo Server ")
    if re.search(r"https?://|file:|127\.0\.0\.1|virtual-plex-token|[A-Za-z]:\\", rows):
        raise ValueError("Gallery feature requires local public images and synthetic data")
    return rows


def generate(fixtures: Path) -> str:
    samples = {name: render_state(fixtures / directory / FIXTURE) for name, directory in SAMPLES.items()}
    if samples["disabled"] != samples["unavailable"]:
        raise ValueError("An unavailable pick must fall back to the disabled feature rows")
    del samples["unavailable"]
    return (
        "// Generated from the synthetic PowerShell renderer by scripts/build-pick-of-the-week-gallery.py.\n"
        "window.tautWeeklyPickSamples = Object.freeze(" + json.dumps(samples, indent=2, ensure_ascii=False) + ");\n"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixtures", type=Path, help="Synthetic fixture directories from test-pick-newsletter.py")
    parser.add_argument("--check", action="store_true", help="Verify the committed fragments against fresh renders")
    args = parser.parse_args()
    output = generate(args.fixtures)
    if args.check:
        if OUTPUT.read_text(encoding="utf-8") != output:
            raise SystemExit("Public Pick of the Week examples differ from the synthetic renderer")
    else:
        OUTPUT.write_text(output, encoding="utf-8", newline="\n")
