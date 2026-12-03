#!/usr/bin/env python3
"""Small deterministic Tautulli/Plex HTTP double for renderer integration tests."""

from __future__ import annotations

import argparse
import binascii
from io import BytesIO
import json
import struct
import time
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from xml.etree.ElementTree import Element, SubElement, tostring
from zipfile import ZipFile


DELETED_HISTORY_SCENARIOS = (
    "deleted-history-metadata",
    "deleted-history-legacy-guid",
    "cache-deleted",
)

REPOINTED_LIBRARY_SCENARIOS = {"active", "cache-prime", "cache-deleted", "quiet-no-history", "library-conflict"}

PICK_MOVIE = "9007199254740993"
PICK_SHOW = "9007199254740995"
PICK_SEASON = "9007199254740996"
PICK_EPISODE = "9007199254740997"
STREET_FIGHTER = "9007199254740999"
ODYSSEY_LOGO_REFERENCE = "metadata://clearLogos/tv.plex.agents.movie_" + "1" * 40
ODYSSEY_LOGO_PATH = (
    f"/library/metadata/{PICK_MOVIE}/file?url=metadata%3A%2F%2FclearLogos%2Ftv%2Eplex%2Eagents%2Emovie_" + "1" * 40
)
HERO_PARITY_CASES = {
    "odyssey-hero": PICK_MOVIE,
    "street-fighter-hero": STREET_FIGHTER,
    "odyssey-background": PICK_MOVIE,
    "odyssey-changed-background": PICK_MOVIE,
    "odyssey-export-logo": PICK_MOVIE,
    "odyssey-native-banner": PICK_MOVIE,
    "odyssey-stale-history": PICK_MOVIE,
    "odyssey-generic-proxy": PICK_MOVIE,
    "odyssey-missing-art": PICK_MOVIE,
    "odyssey-conflicting-identity": PICK_MOVIE,
}
HERO_PARITY_POSTERS = {PICK_MOVIE: "odyssey-poster.jpg", STREET_FIGHTER: "street-fighter-poster.jpg"}
HERO_PARITY_BACKDROPS = {
    "odyssey-hero": ("banner/5000", "420", "spider-man-brand-new-day.jpg"),
    "odyssey-background": ("art/5000", "600", "hadestown.jpg"),
    "odyssey-export-logo": ("banner/5000", "420", "spider-man-brand-new-day.jpg"),
    "street-fighter-hero": ("banner/1000", "420", "lioness.jpg"),
}
ODYSSEY_NATIVE_BANNER_MODES = {"odyssey-native-banner", "odyssey-stale-history"}
HERO_PARITY_RECENT_MODES = set(HERO_PARITY_BACKDROPS) | ODYSSEY_NATIVE_BANNER_MODES | {"odyssey-changed-background"}
ODYSSEY_LOGO_EXPORT_ID = "64"
PICK_HERO_ARTWORK = {
    "preferred-pick-art": {
        "poster": "hadestown.jpg", "banner": "lioness.jpg", "logo": "the-odyssey-logo.png",
    },
    "fallback-pick-art": {
        "poster": "the-odyssey.jpg", "banner": "spider-man-brand-new-day.jpg", "logo": "hadestown-logo.png",
    },
}
PICK_MEDIA = {
    PICK_MOVIE: ("10", "movie", "The Odyssey", 2026, "the-odyssey.jpg"),
    STREET_FIGHTER: ("10", "movie", "Street Fighter", 2026, "motor-city.jpg"),
    PICK_SHOW: ("20", "show", "House of the Dragon", 2022, "house-of-the-dragon.jpg"),
    "1984": ("10", "movie", "The Long Way Home", 2024, "motor-city.jpg"),
    "1985": ("10", "movie", "1984", 1984, "motor-city.jpg"),
    "9800": ("98", "movie", "Archived Pick Fixture", 2020, "hadestown.jpg"),
    "9900": ("99", "movie", "Private Pick Fixture", 2020, "hadestown.jpg"),
}
PICK_LARGE_TITLE_MEDIA = {
    str(6000 + index): ("10", "movie", f"Harry Potter Archive {index:02d}", 2000 + index, "the-odyssey.jpg")
    for index in range(1, 33)
}
PICK_LARGE_TITLE_MODES = {"large-title-response", "paged-title-response", "slow-title-library", "failed-title-libraries"}


def pick_metadata(key: str) -> dict[str, object] | None:
    if key in (PICK_SEASON, PICK_EPISODE):
        return {
            "librarySectionID": "20", "ratingKey": key,
            "type": "season" if key == PICK_SEASON else "episode",
            "parentRatingKey": PICK_SHOW if key == PICK_SEASON else PICK_SEASON,
            "grandparentRatingKey": PICK_SHOW if key == PICK_EPISODE else "",
        }
    movie = PICK_MEDIA.get(key) or PICK_LARGE_TITLE_MEDIA.get(key)
    if movie is None:
        return None
    section, kind, title, year, _ = movie
    item = {
        "librarySectionID": section, "type": kind, "ratingKey": key,
        "key": f"/library/metadata/{key}", "guid": f"plex://{kind}/pick-{key}",
        "title": title, "year": year,
        "thumb": f"/library/metadata/{key}/thumb/1000",
        "art": f"/library/metadata/{key}/art/1000",
    }
    if key == PICK_MOVIE:
        item.update(
            summary="A sweeping journey home unfolds across mythic seas and impossible trials.",
            Genre=[{"tag": "Adventure"}, {"tag": "Fantasy"}],
            Rating=[
                {"image": "rottentomatoes://image.rating.ripe", "type": "critic", "value": "9.4"},
                {"image": "rottentomatoes://image.rating.upright", "type": "audience", "value": "9.7"},
            ],
        )
    if key == PICK_SHOW:
        item.update(
            summary="A dynasty faces a struggle for the Iron Throne.",
            Genre=[{"tag": "Drama"}, {"tag": "Fantasy"}],
            Rating=[{"image": "imdb://image.rating", "type": "audience", "value": "8.3"}],
        )
    return item


def parity_metadata(item, mode, forbidden):
    prefix = item["key"]
    if mode == "street-fighter-hero":
        item.update(summary="A new challenger enters the arena.", banner=f"{prefix}/banner/1000",
                    clearLogo=f"{prefix}/clearLogo/1000")
        return
    if mode == "odyssey-missing-art":
        # Keep a valid same-item request that redirects alongside candidates that
        # must never be requested, even if the fixture would return usable art.
        item.update(thumb="/library/metadata/9800/thumb/1000", art=forbidden, banner=f"{prefix}/banner/4000")
        item["Image"] = [
            {"type": "coverPoster", "url": "/library/metadata/9800/thumb/1000"},
            {"type": "background", "url": forbidden},
            {"type": "clearLogo", "url": f"{ODYSSEY_LOGO_PATH}&other=forbidden-art"},
            {"type": "clearLogo", "url": ODYSSEY_LOGO_PATH.replace(PICK_MOVIE, "9800")},
            {"type": "clearLogo", "url": f"{prefix}/file?url=http%3A%2F%2Fexample.test%2Fforbidden-art"},
            {"type": "clearLogo", "url": f"{prefix}/clearLogo/4001"},
        ]
        return
    item.pop("thumb")
    item.pop("art")
    item["Image"] = [
        {"type": "coverPoster", "url": f"{prefix}/thumb/3000"},
        {"type": "banner", "url": f"{prefix}/banner/3000"},
        {"type": "background", "url": f"{prefix}/art/3000"},
    ]
    if mode == "odyssey-changed-background":
        # Plex's selected Background changed while Tautulli still advertises a
        # working older Background. Plex also lists an unavailable Banner.
        item["art"] = f"{prefix}/art/6000"
        item["Image"][2]["url"] = item["art"]
    logo = f"{prefix}/clearLogo/6000" if mode == "odyssey-export-logo" else ODYSSEY_LOGO_PATH
    item["Image"].append({"type": "clearLogo", "url": logo})


def library_response(command: str, scenario: str, query: dict[str, str]) -> object:
    """Project one synthetic database into the distinct upstream API shapes."""
    modern = scenario in REPOINTED_LIBRARY_SCENARIOS
    live = [
        {"section_id": "10", "section_name": "Selected Movies", "section_type": "movie", "count": 1, "is_active": 1},
        {"section_id": "20", "section_name": "Selected TV", "section_type": "show", "count": 1, "is_active": 1},
        {"section_id": "99", "section_name": "Private", "section_type": "movie", "count": 1, "is_active": 1},
    ]
    if modern:
        live.extend([
            {"section_id": "98", "section_name": "Archived", "section_type": "movie", "count": 1, "is_active": 1},
            {"section_id": "97", "section_name": "Deleted", "section_type": "show", "count": 1, "is_active": 1},
        ])
    if command == "get_libraries":
        return live

    table = [
        dict(row, section_id=int(row["section_id"]), server_id="fixture-current", row_id=i,
             deleted_section=int(row["section_id"] == "97"), last_played="Private table history")
        for i, row in enumerate(live, start=1)
    ]
    if modern:
        for row in table:
            row["is_archived"] = int(row["section_id"] == 98)
        # Two old servers reused 10. Two active claims on 99 remain ambiguous.
        table.extend([
            dict(table[0], server_id="fixture-retired", row_id=6, is_active=0),
            dict(table[0], server_id="fixture-other", row_id=7, is_active=0, section_type="artist"),
            dict(table[2], server_id="fixture-other", row_id=8, section_name="Conflicting private library"),
        ])
    if query.get("include_archived") != "1":
        table = [row for row in table if not row.get("is_archived")]
    if command == "get_library_names":
        fields = ("section_id", "section_name", "section_type", "is_archived")
        return [
            {**{field: row[field] for field in fields if field in row}, "agent": "fixture.agent"}
            for row in table if not row["deleted_section"]
        ]
    if query.get("include_deleted") != "1":
        table = [row for row in table if not row["deleted_section"]]
    start = int(query.get("start", 0))
    length = int(query.get("length", 25))
    return {"draw": 1, "recordsFiltered": len(table), "recordsTotal": len(table),
            "data": table[start:] if length == -1 else table[start:start + length]}


def virtual_clear_logo_png() -> bytes:
    """Return a deterministic, decodable, bright PNG larger than 256 bytes."""
    width = 320
    height = 96
    scanlines = bytearray()
    for y in range(height):
        scanlines.append(0)
        for x in range(width):
            # A bright white/gold patterned wordmark surrogate gives the
            # renderer a realistic transparent-clearLogo decoding path.
            stripe = ((x // 8) + (y // 8)) % 3
            if x < 8 or x >= width - 8 or y < 8 or y >= height - 8:
                scanlines.extend((0, 0, 0, 0))
            elif stripe == 0:
                scanlines.extend((255, 255, 255, 255))
            elif stripe == 1:
                scanlines.extend((255, 196, 32, 255))
            else:
                scanlines.extend((244, 232, 200, 255))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + kind
            + data
            + struct.pack(">I", binascii.crc32(kind + data) & 0xFFFFFFFF)
        )

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(bytes(scanlines), 9))
        + chunk(b"IEND", b"")
    )


def media_rows(scenario: str) -> dict[str, list[dict[str, object]]]:
    now = int(time.time())
    # Quiet fallback candidates must be older than the 7-day release window
    # but inside every calendar month (28-31 days). Thirty days makes the
    # selected TV episode disappear in shorter months before the assertion.
    old = now - (14 * 86400)
    movie_added = now if scenario in ("active", "personal-many", "platform-tie", "last-platform", "rating-export-fallback", "direct-rating-optional", "direct-rating-xml-fallback", "direct-episode-rt-fallback", "cache-prime") else old
    tv_added = now if scenario in ("active", "personal-many", "tv-only", "sparse-episode-metadata", "rating-export-fallback", "direct-rating-optional", "direct-rating-xml-fallback", "direct-episode-rt-fallback", "cache-prime") else old
    rows = {
        "10": [
            {
                "section_id": "10",
                "media_type": "movie",
                "rating_key": "selected-movie",
                "title": "Selected Movie",
                "year": "2026",
                "summary": "A release from the selected movie library.",
                "added_at": movie_added,
                "rating": "8.1",
                "rating_image": "rottentomatoes://image.rating.ripe",
                "audience_rating": "9.2",
                "audience_rating_image": "rottentomatoes://image.rating.upright",
                "genres": ["Drama", "Mystery"],
            }
        ],
        "20": [
            {
                "section_id": "20",
                "media_type": "episode",
                "rating_key": "selected-episode",
                "grandparent_rating_key": "selected-show",
                "grandparent_title": "Selected Show",
                "title": "Selected Premiere",
                "year": "2026",
                "summary": "A release from the selected television library.",
                "added_at": tv_added - 60,
                "parent_media_index": 1,
                "media_index": 1,
                "rating": "8.7",
                "rating_image": "imdb://image.rating",
            }
        ],
        "99": [
            {
                "section_id": "99",
                "media_type": "movie",
                "rating_key": "private-movie",
                "title": "Private Movie",
                "year": "2026",
                "summary": "This private-library title must never reach output.",
                "added_at": now + 120,
                "rating": "9.9",
                "audience_rating": "9.9",
            }
        ],
    }

    if scenario == "optional-hero-metadata":
        rows["10"][0].pop("summary", None)
        rows["10"][0].pop("genres", None)

    if scenario == "sparse-episode-metadata":
        rows["20"][0].update(
            {
                "grandparent_summary": "Sparse show-level summary survives enrichment.",
                "grandparent_year": "2026",
                "grandparent_rating": "8.4",
                "grandparent_rating_image": "imdb://image.rating",
                "grandparent_genres": ["Science Fiction", "Drama"],
            }
        )

    # These cases isolate Plex optional/XML rating fallback. The separate
    # sparse-episode fixture proves an authentic recent-row IMDb survives
    # sparse enrichment, so do not seed an exact rating in fallback cases.
    if scenario in {
        "direct-rating-optional", "direct-rating-xml-fallback", "direct-episode-rt-fallback"
    }:
        rows["20"][0].pop("rating", None)
        rows["20"][0].pop("rating_image", None)

    if scenario in ("quiet", "quiet-no-global-history"):
        rows["10"] = [
            {
                "section_id": "10",
                "media_type": "movie",
                "rating_key": key,
                "title": title,
                "year": "2026",
                "summary": summary,
                "added_at": now - (age_days * 86400),
                "rating": rating,
                "rating_image": "rottentomatoes://image.rating.ripe",
                "audience_rating": audience_rating,
                "audience_rating_image": "rottentomatoes://image.rating.upright",
                "genres": genres,
            }
            for key, title, age_days, summary, rating, audience_rating, genres in (
                (
                    "quiet-trending-movie",
                    "Quiet Trending Movie",
                    8,
                    "A complete quiet-week hero with real metadata.",
                    "8.8",
                    "9.4",
                    ["Adventure", "Comedy"],
                ),
                (
                    "quiet-recent-movie-01",
                    "Recent Movie One",
                    9,
                    "The newest non-trending quiet-week movie.",
                    "8.4",
                    "9.0",
                    ["Drama", "Mystery"],
                ),
                (
                    "selected-movie",
                    "Selected Movie",
                    12,
                    "A release from the selected movie library.",
                    "8.1",
                    "9.2",
                    ["Drama", "Mystery"],
                ),
                (
                    "quiet-recent-movie-03",
                    "Recent Movie Three",
                    15,
                    "A third genuine recent movie.",
                    "7.9",
                    "8.7",
                    ["Science Fiction", "Adventure"],
                ),
                (
                    "quiet-recent-movie-04",
                    "Recent Movie Four",
                    20,
                    "A fourth genuine recent movie.",
                    "7.7",
                    "8.5",
                    ["Comedy", "Family"],
                ),
                (
                    "quiet-recent-movie-overflow",
                    "Recent Movie Overflow",
                    25,
                    "A real movie beyond the four-card quiet-week cap.",
                    "7.5",
                    "8.2",
                    ["Documentary"],
                ),
            )
        ]
        rows["20"] = [
            {
                "section_id": "20",
                "media_type": "episode",
                "rating_key": episode_key,
                "grandparent_rating_key": show_key,
                "grandparent_title": show_title,
                "title": episode_title,
                "year": "2026",
                "summary": summary,
                "added_at": now - (age_days * 86400),
                "parent_media_index": 1,
                "media_index": 1,
                "rating": rating,
                "rating_image": "imdb://image.rating",
                "genres": ["Drama", "Mystery"],
            }
            for (
                episode_key,
                show_key,
                show_title,
                episode_title,
                age_days,
                summary,
                rating,
            ) in (
                (
                    "selected-episode",
                    "selected-show",
                    "Selected Show",
                    "Selected Premiere",
                    8,
                    "A release from the selected television library.",
                    "8.7",
                ),
                (
                    "quiet-recent-episode-02",
                    "selected-show-recent-02",
                    "Recent Show Two",
                    "Second Premiere",
                    14,
                    "A second recent television title.",
                    "8.5",
                ),
                (
                    "quiet-recent-episode-03",
                    "selected-show-recent-03",
                    "Recent Show Three",
                    "Third Premiere",
                    21,
                    "A third recent television title.",
                    "8.3",
                ),
                (
                    "quiet-recent-episode-04",
                    "selected-show-recent-04",
                    "Recent Show Four",
                    "Fourth Premiere",
                    27,
                    "A fourth recent television title.",
                    "8.1",
                ),
                (
                    "quiet-stale-episode",
                    "selected-show-stale",
                    "Stale Show Beyond One Month",
                    "Stale Premiere",
                    40,
                    "This title is older than one month and must be excluded.",
                    "7.0",
                ),
            )
        ]
        for episode in rows["20"]:
            episode["grandparent_rating"] = episode["rating"]
            episode["grandparent_rating_image"] = "imdb://image.rating"
        # Keep the selected episode's IMDb distinct from its show's IMDb so
        # integration tests prove show cards use show-level get_metadata.
        rows["20"][1]["rating"] = "6.1"
    if scenario == "tv-only":
        # A Trending week with new TV still needs enough genuinely recent movie
        # candidates to render four movie cards after excluding the hero.
        rows["10"] = [dict(movie) for movie in media_rows("quiet")["10"][:5]]
    if scenario in DELETED_HISTORY_SCENARIOS or scenario == "cache-prime":
        if scenario == "deleted-history-legacy-guid":
            rows["10"][0]["guid"] = "com.plexapp.agents.tmdb://12345?lang=en"
            rows["20"][0]["guid"] = "com.plexapp.agents.thetvdb://999/1/2?lang=en"
        else:
            rows["10"][0]["guid"] = "plex://movie/deletedmovieguid"
            rows["20"][0]["guid"] = "plex://episode/deletedepisodeguid"
    if scenario in DELETED_HISTORY_SCENARIOS:
        for field in (
            "year",
            "summary",
            "rating",
            "rating_image",
            "audience_rating",
            "audience_rating_image",
            "genres",
        ):
            rows["10"][0].pop(field, None)
        for field in ("year", "summary", "rating", "rating_image"):
            rows["20"][0].pop(field, None)
    return rows


def quiet_metadata_for_key(rating_key: str) -> dict[str, object] | None:
    """Resolve every rich quiet fixture key without collapsing item identity."""
    rows = media_rows("quiet")
    for movie in rows["10"]:
        if str(movie.get("rating_key", "")) == rating_key:
            metadata = dict(movie)
            metadata.update(
                {
                    "media_type": "movie",
                    "banner": "",
                    "art": "",
                    "thumb": "",
                }
            )
            return metadata

    for episode in rows["20"]:
        if str(episode.get("rating_key", "")) == rating_key:
            metadata = dict(episode)
            metadata.update(
                {
                    "media_type": "episode",
                    "grandparent_title": episode.get("grandparent_title", ""),
                    "banner": "",
                    "art": "",
                    "thumb": "",
                }
            )
            return metadata
        if str(episode.get("grandparent_rating_key", "")) == rating_key:
            return {
                "rating_key": rating_key,
                "media_type": "show",
                "title": episode.get("grandparent_title", ""),
                "year": episode.get("year", ""),
                "summary": episode.get("summary", ""),
                "added_at": episode.get("added_at", 0),
                "rating": episode.get("grandparent_rating", ""),
                "rating_image": episode.get("grandparent_rating_image", ""),
                "audience_rating": "",
                "audience_rating_image": "",
                "genres": episode.get("genres", []),
                "banner": "",
                "art": "",
                "thumb": "",
            }

    return None


USERS = {
    "1": {
        "user_id": "1",
        "username": "viewer",
        "friendly_name": "Virtual Viewer",
        "email": "viewer@example.com",
        "is_active": 1,
        "deleted_user": 0,
        "do_notify": 1,
        "is_owner": 1,
        "platform": "tvOS",
    },
    "2": {
        "user_id": "2",
        "username": "champion",
        "friendly_name": "Simulated Champion",
        "email": "champion@example.com",
        "is_active": 1,
        "deleted_user": 0,
        "do_notify": 1,
        "platform": "Roku",
    },
}


def configured_users(server: ThreadingHTTPServer) -> dict[str, dict[str, object]]:
    users_file: Path | None = server.users_file  # type: ignore[attr-defined]
    if users_file is None:
        return USERS
    values = json.loads(users_file.read_text(encoding="utf-8-sig"))
    if not isinstance(values, list):
        raise ValueError("virtual users file must contain a JSON array")
    users: dict[str, dict[str, object]] = {}
    for value in values:
        if not isinstance(value, dict) or not str(value.get("user_id", "")):
            raise ValueError("virtual user requires a user_id")
        users[str(value["user_id"])] = value
    return users


def watched_history_rows(section_id: str, scenario: str) -> list[dict[str, object]]:
    """Return recipient history that predates every synthetic newsletter window."""
    if section_id != "10":
        return []
    if scenario in ("quiet", "quiet-no-global-history", "tv-only"):
        return [
            {
                "section_id": "10",
                "media_type": "movie",
                "rating_key": "quiet-trending-movie",
                "guid": "plex://movie/quiet-trending-movie",
                "title": "Quiet Trending Movie",
                "user_id": "1",
                "watched_status": 1,
                "percent_complete": 100,
                "started": 1,
            },
            {
                "section_id": "10",
                "media_type": "movie",
                "rating_key": "quiet-recent-movie-01",
                "guid": "plex://movie/quiet-recent-movie-01",
                "title": "Recent Movie One",
                "user_id": "1",
                "watched_status": 0,
                "percent_complete": 85,
                "started": 2,
            },
            {
                "section_id": "10",
                "media_type": "movie",
                "rating_key": "selected-movie",
                "guid": "plex://movie/selected-movie",
                "title": "Selected Movie",
                "user_id": "2",
                "watched_status": 1,
                "percent_complete": 100,
                "started": 3,
            },
        ]
    return [
        {
            "section_id": "10",
            "media_type": "movie",
            "rating_key": "selected-movie",
            "guid": "plex://movie/selected-movie",
            "title": "Selected Movie",
            "user_id": "1",
            "watched_status": 1,
            "percent_complete": 100,
            "started": 1,
        },
        {
            "section_id": "10",
            "media_type": "movie",
            "rating_key": "active-trending-movie",
            "guid": "plex://movie/active-trending-movie",
            "title": "Active Trending Movie",
            "user_id": "1",
            "watched_status": 1,
            "percent_complete": 100,
            "started": 2,
        },
    ]


def history_rows(section_id: str, scenario: str) -> list[dict[str, object]]:
    if scenario == "quiet-no-global-history":
        return []
    if section_id == "10":
        if scenario == "platform-tie":
            return [
                {
                    "section_id": "10",
                    "media_type": "movie",
                    "rating_key": "selected-movie",
                    "title": "Selected Movie",
                    "year": "2026",
                    "summary": "Selected-library viewing history.",
                    "rating": "8.1",
                    "audience_rating": "9.2",
                    "user_id": "1",
                    "friendly_name": "Virtual Viewer",
                    "play_duration": 7200,
                    "watched_status": 1,
                    "percent_complete": 100,
                    "group_count": 2,
                    "platform_name": "chrome",
                    "platform": "Ignored fallback",
                    "started": 100,
                },
                {
                    "section_id": "10",
                    "media_type": "clip",
                    "rating_key": "platform-tie-newer",
                    "title": "Platform tie probe",
                    "user_id": "1",
                    "friendly_name": "Virtual Viewer",
                    "play_duration": 0,
                    "watched_status": 0,
                    "percent_complete": 0,
                    "group_count": 2,
                    "platform": "Android-TV",
                    "started": 200,
                },
                {
                    "section_id": "10",
                    "media_type": "clip",
                    "rating_key": "platform-unknown",
                    "title": "Unknown platform probe",
                    "user_id": "1",
                    "friendly_name": "Virtual Viewer",
                    "play_duration": 0,
                    "watched_status": 0,
                    "percent_complete": 0,
                    "group_count": 500,
                    "platform": "<script>unsafe-platform</script>",
                    "started": 400,
                },
                {
                    "section_id": "10",
                    "media_type": "clip",
                    "rating_key": "other-user-platform",
                    "title": "Other user platform probe",
                    "user_id": "2",
                    "friendly_name": "Simulated Champion",
                    "play_duration": 0,
                    "watched_status": 0,
                    "percent_complete": 0,
                    "group_count": 999,
                    "platform": "Roku",
                    "started": 999,
                },
            ]
        if scenario == "personal-many":
            return [
                {
                    "section_id": "10",
                    "media_type": "movie",
                    "rating_key": f"personal-movie-{index:02d}",
                    "title": f"Personal Movie {index:02d}",
                    "year": "2026",
                    "summary": "Synthetic uncapped personal movie history.",
                    "rating": "8.7" if index != 10 else "",
                    "rating_image": "rottentomatoes://image.rating.ripe" if index != 10 else "",
                    "audience_rating": "9.1" if index != 10 else "",
                    "audience_rating_image": "rottentomatoes://image.rating.upright" if index != 10 else "",
                    "genres": ["Drama", "Mystery"],
                    "user_id": "1",
                    "friendly_name": "Virtual Viewer",
                    "play_duration": 30 * (13 - index),
                    "watched_status": 1,
                    "percent_complete": 100,
                    "group_count": 1,
                }
                for index in range(1, 13)
            ]
        rows = [
            {
                "section_id": "10",
                "media_type": "movie",
                "rating_key": "selected-movie",
                "title": "Selected Movie",
                "year": "2026",
                "summary": "Selected-library viewing history.",
                "rating": "8.1",
                "audience_rating": "9.2",
                "user_id": "1",
                "friendly_name": "Virtual Viewer",
                "play_duration": 7200,
                "watched_status": 1,
                "percent_complete": 100,
                "group_count": 1,
                "platform": "Chrome",
                "started": 100,
            }
        ]
        if scenario in ("cache-prime", "cache-deleted"):
            second_user_movie = {
                "section_id": "10",
                "media_type": "movie",
                "rating_key": "second-user-cache-movie",
                "guid": "plex://movie/second-user-cache-guid",
                "title": "Second User Cache Movie",
                "year": "2024",
                "summary": "Second-user metadata captured only by the all-user cache refresh.",
                "rating": "8.4",
                "rating_image": "rottentomatoes://image.rating.ripe",
                "audience_rating": "9.0",
                "audience_rating_image": "rottentomatoes://image.rating.upright",
                "genres": ["Adventure", "Family"],
                "user_id": "2",
                "friendly_name": "Simulated Champion",
                # Keep this cache-coverage probe out of unrelated aggregate
                # duration expectations while retaining a qualified watch.
                "play_duration": 0,
                "watched_status": 1,
                "percent_complete": 100,
                "group_count": 1,
                "platform": "Roku",
                "started": 180,
            }
            if scenario == "cache-deleted":
                for field in (
                    "year",
                    "summary",
                    "rating",
                    "rating_image",
                    "audience_rating",
                    "audience_rating_image",
                    "genres",
                ):
                    second_user_movie.pop(field, None)
            rows.append(second_user_movie)
        if scenario == "active":
            rows[0]["group_count"] = 4
            # A real, non-release movie leads the movie-only Trending totals.
            # A third viewer keeps Binge Champion expectations independent
            # while proving Trending uses qualified views only.
            rows.append(
                {
                    "section_id": "10",
                    "media_type": "movie",
                    "rating_key": "active-trending-movie",
                    "title": "Active Trending Movie",
                    "year": "2025",
                    "summary": "Authentic server history outside the active release shelf.",
                    "rating": "8.6",
                    "rating_image": "rottentomatoes://image.rating.ripe",
                    "audience_rating": "9.0",
                    "audience_rating_image": "rottentomatoes://image.rating.upright",
                    "genres": ["Adventure", "Science Fiction"],
                    "user_id": "3",
                    "friendly_name": "Trending Viewer",
                    "play_duration": 9000,
                    "watched_status": 1,
                    "percent_complete": 100,
                    "group_count": 4,
                    "platform": "Roku",
                    "started": 190,
                }
            )
        if scenario == "sparse-episode-metadata":
            # The first selected-viewer row contains incomplete rating halves
            # and no descriptive metadata. A later row for the same title is
            # complete, proving Get-UserStats backfills whole value/provider
            # pairs plus summary, year, and genres across authentic rows.
            rows[0].update(
                {
                    "year": "",
                    "summary": "",
                    "rating": "",
                    "rating_image": "rottentomatoes://image.rating.ripe",
                    "audience_rating": "7.7",
                    "audience_rating_image": "",
                    "genres": [],
                }
            )
            # An intervening global row supplies the opposite incomplete
            # halves. Get-GlobalTitleTotals must not manufacture a 7.6/RT or
            # 7.7/audience-RT pairing from different history rows.
            rows.append(
                {
                    "section_id": "10",
                    "media_type": "movie",
                    "rating_key": "selected-movie",
                    "title": "Selected Movie",
                    "year": "",
                    "summary": "",
                    "rating": "7.6",
                    "audience_rating_image": "rottentomatoes://image.rating.upright",
                    "user_id": "2",
                    "friendly_name": "Simulated Champion",
                    "play_duration": 300,
                    "watched_status": 0,
                    "percent_complete": 10,
                    "group_count": 1,
                    "platform": "Roku",
                    "started": 90,
                }
            )
            rows.append(
                {
                    "section_id": "10",
                    "media_type": "movie",
                    "rating_key": "selected-movie",
                    "title": "Selected Movie",
                    "year": "2026",
                    "summary": "Selected-library viewing history.",
                    "rating": "8.1",
                    "rating_image": "rottentomatoes://image.rating.ripe",
                    "audience_rating": "9.2",
                    "audience_rating_image": "rottentomatoes://image.rating.upright",
                    "genres": ["Drama", "Mystery"],
                    "user_id": "1",
                    "friendly_name": "Virtual Viewer",
                    "play_duration": 600,
                    "watched_status": 1,
                    "percent_complete": 100,
                    "group_count": 1,
                    "platform": "Chrome",
                    "started": 110,
                }
            )
        if scenario == "quiet-no-history":
            rows[0]["user_id"] = "2"
            rows[0]["friendly_name"] = "Simulated Champion"
            rows[0]["platform"] = "Roku"
            rows[0]["started"] = 200
        if scenario in DELETED_HISTORY_SCENARIOS:
            rows[0]["guid"] = (
                "com.plexapp.agents.tmdb://12345?lang=en"
                if scenario == "deleted-history-legacy-guid"
                else "plex://movie/deletedmovieguid"
            )
            for field in ("year", "summary", "rating", "audience_rating"):
                rows[0].pop(field, None)
        if scenario == "last-platform":
            rows[0]["platform"] = "Unrecognized Platform"
        if scenario == "optional-hero-metadata":
            rows[0]["play_duration"] = 14400
            rows[0]["rating_image"] = "rottentomatoes://image.rating.ripe"
            rows[0]["audience_rating_image"] = "rottentomatoes://image.rating.upright"
            rows[0]["genres"] = ["Drama", "Mystery"]

        if scenario == "quiet":
            rows[0].update(
                {
                    "rating_key": "quiet-trending-movie",
                    "title": "Quiet Trending Movie",
                    "summary": "A complete quiet-week hero with real metadata.",
                    "rating": "8.8",
                    "rating_image": "rottentomatoes://image.rating.ripe",
                    "audience_rating": "9.4",
                    "audience_rating_image": "rottentomatoes://image.rating.upright",
                    "genres": ["Adventure", "Comedy"],
                    "play_duration": 14400,
                    "group_count": 4,
                }
            )
            rows[0]["user_id"] = "2"
            rows[0]["friendly_name"] = "Simulated Champion"
            rows[0]["platform"] = "Roku"
            rows[0]["started"] = 200
            rows.append(
                {
                    "section_id": "10",
                    "media_type": "movie",
                    "rating_key": "quiet-recent-movie-01",
                    "title": "Recent Movie One",
                    "year": "2026",
                    "summary": "The newest non-trending quiet-week movie.",
                    "rating": "8.4",
                    "rating_image": "rottentomatoes://image.rating.ripe",
                    "audience_rating": "9.0",
                    "audience_rating_image": "rottentomatoes://image.rating.upright",
                    "genres": ["Drama", "Mystery"],
                    "user_id": "1",
                    "friendly_name": "Virtual Viewer",
                    "play_duration": 7200,
                    "watched_status": 1,
                    "percent_complete": 100,
                    "group_count": 2,
                    "platform": "Chrome",
                    "started": 175,
                }
            )
        return rows
    if section_id == "20":
        rows = [
            {
                "section_id": "20",
                "media_type": "episode",
                "rating_key": "champion-episode",
                "grandparent_rating_key": "selected-show",
                "grandparent_title": "Selected Show",
                "parent_title": "Season 1",
                "title": "Champion Episode",
                "year": "2026",
                "summary": "Selected-library television history.",
                "user_id": "2",
                "friendly_name": "Simulated Champion",
                "play_duration": 10800,
                "watched_status": 1,
                "percent_complete": 100,
                "group_count": 1,
                "platform": "Roku",
                "started": 200,
                "parent_media_index": 1,
                "media_index": 1,
                "rating": "8.9",
                "rating_image": "imdb://image.rating",
            }
        ]
        if scenario == "sparse-episode-metadata":
            rows.append(
                {
                    "section_id": "20",
                    "media_type": "episode",
                    "rating_key": "selected-episode",
                    "grandparent_rating_key": "selected-show",
                    "grandparent_title": "Selected Show",
                    "parent_title": "Season 1",
                    "title": "Selected Premiere",
                    "year": "2026",
                    "summary": "Authentic selected-viewer episode history.",
                    "user_id": "1",
                    "friendly_name": "Virtual Viewer",
                    "play_duration": 3600,
                    "watched_status": 1,
                    "percent_complete": 100,
                    "group_count": 1,
                    "platform": "Chrome",
                    "started": 175,
                    "parent_media_index": 1,
                    "media_index": 1,
                    "rating": "8.7",
                    "rating_image": "imdb://image.rating",
                    "grandparent_summary": "",
                    "grandparent_year": "",
                    "grandparent_rating": "",
                    "grandparent_rating_image": "imdb://image.rating",
                    "grandparent_audience_rating": "7.3",
                    "grandparent_audience_rating_image": "",
                    "grandparent_genres": [],
                }
            )
            rows.append(
                {
                    "section_id": "20",
                    "media_type": "episode",
                    "rating_key": "selected-episode-rich",
                    "grandparent_rating_key": "selected-show",
                    "grandparent_title": "Selected Show",
                    "parent_title": "Season 1",
                    "title": "Selected Followup",
                    "year": "2026",
                    "summary": "Authentic second selected-viewer episode history.",
                    "user_id": "1",
                    "friendly_name": "Virtual Viewer",
                    "play_duration": 1800,
                    "watched_status": 1,
                    "percent_complete": 100,
                    "group_count": 1,
                    "platform": "Chrome",
                    "started": 170,
                    "parent_media_index": 1,
                    "media_index": 2,
                    "rating": "8.7",
                    "rating_image": "imdb://image.rating",
                    "grandparent_summary": "Sparse show-level summary survives enrichment.",
                    "grandparent_year": "2026",
                    "grandparent_rating": "8.4",
                    "grandparent_rating_image": "imdb://image.rating",
                    "grandparent_genres": ["Science Fiction", "Drama"],
                }
            )
        if scenario == "platform-tie":
            rows.append(
                {
                    "section_id": "20",
                    "media_type": "episode",
                    "rating_key": "viewer-platform-episode",
                    "grandparent_rating_key": "selected-show",
                    "grandparent_title": "Selected Show",
                    "parent_title": "Season 1",
                    "title": "Viewer Platform Episode",
                    "year": "2026",
                    "summary": "Synthetic recipient television history.",
                    "user_id": "1",
                    "friendly_name": "Virtual Viewer",
                    "play_duration": 1800,
                    "watched_status": 1,
                    "percent_complete": 100,
                    "group_count": 1,
                    "platform": "",
                    "started": 150,
                    "parent_media_index": 1,
                    "media_index": 2,
                    "rating": "8.4",
                    "rating_image": "imdb://image.rating",
                }
            )
        if scenario == "personal-many":
            rows.extend(
                {
                    "section_id": "20",
                    "media_type": "episode",
                    "rating_key": f"personal-episode-{index:02d}",
                    "grandparent_rating_key": f"selected-show-personal-{index:02d}",
                    "grandparent_title": f"Personal Show {index:02d}",
                    "parent_title": "Season 1",
                    "title": f"Personal Episode {index:02d}",
                    "year": "2026",
                    "summary": "Synthetic uncapped personal TV history.",
                    "user_id": "1",
                    "friendly_name": "Virtual Viewer",
                    "play_duration": 120 * (12 - index),
                    "watched_status": 1,
                    "percent_complete": 100,
                    "group_count": 1,
                    "parent_media_index": 1,
                    "media_index": index,
                    "rating": "8.4" if index != 9 else "",
                    "rating_image": "imdb://image.rating" if index != 9 else "",
                }
                for index in range(1, 12)
            )
        if scenario in DELETED_HISTORY_SCENARIOS:
            deleted_episode_guid = (
                "com.plexapp.agents.thetvdb://999/1/2?lang=en"
                if scenario == "deleted-history-legacy-guid"
                else "plex://episode/deletedepisodeguid"
            )
            rows[0]["guid"] = deleted_episode_guid
            for field in ("year", "summary", "rating", "rating_image"):
                rows[0].pop(field, None)
            rows.append(
                {
                    "section_id": "20",
                    "media_type": "episode",
                    "rating_key": "viewer-deleted-episode",
                    "grandparent_rating_key": "selected-show",
                    "grandparent_title": "Selected Show",
                    "parent_title": "Season 1",
                    "title": "Viewer Deleted Episode",
                    "year": "2026",
                    "guid": deleted_episode_guid,
                    "user_id": "1",
                    "friendly_name": "Virtual Viewer",
                    "play_duration": 1800,
                    "watched_status": 1,
                    "percent_complete": 100,
                    "group_count": 1,
                    "platform": "Chrome",
                    "started": 150,
                    "parent_media_index": 1,
                    "media_index": 1,
                }
            )
        if scenario == "quiet":
            rows[0]["play_duration"] = 21600
            rows[0]["group_count"] = 7
            rows.append(
                {
                    "section_id": "20",
                    "media_type": "episode",
                    "rating_key": "quiet-recent-episode-02",
                    "grandparent_rating_key": "selected-show-recent-02",
                    "grandparent_title": "Recent Show Two",
                    "parent_title": "Season 1",
                    "title": "Second Premiere",
                    "year": "2026",
                    "summary": "A real selected-viewer television watch.",
                    "user_id": "1",
                    "friendly_name": "Virtual Viewer",
                    "play_duration": 3600,
                    "watched_status": 1,
                    "percent_complete": 100,
                    "group_count": 1,
                    "platform": "Chrome",
                    "started": 175,
                    "parent_media_index": 1,
                    "media_index": 1,
                    "rating": "6.1",
                    "rating_image": "imdb://image.rating",
                }
            )
        return rows
    return [
        {
            "section_id": "99",
            "media_type": "movie",
            "rating_key": "private-movie",
            "title": "Private Movie",
            "user_id": "2",
            "friendly_name": "Simulated Champion",
            "play_duration": 86400,
            "watched_status": 1,
            "percent_complete": 100,
            "group_count": 20,
        }
    ]


class Handler(BaseHTTPRequestHandler):
    server_version = "TautWeeklyVirtual/1.0"

    def log_message(self, _format: str, *_args: object) -> None:
        return

    def write_json(self, data: object, status: int = 200, *, headers: dict[str, str] | None = None) -> None:
        payload = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(payload)

    def write_xml(self, payload: str, status: int = 200, *, headers: dict[str, str] | None = None) -> None:
        encoded = payload.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/xml; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(encoded)

    def api_success(self, data: object) -> None:
        self.write_json({"response": {"result": "success", "message": "", "data": data}})

    def current_scenario(self) -> str:
        state_file: Path | None = self.server.state_file  # type: ignore[attr-defined]
        if state_file is not None and state_file.exists():
            value = state_file.read_text(encoding="utf-8").strip()
            if value:
                return value
        return self.server.scenario  # type: ignore[attr-defined]

    def record_call(
        self,
        method: str,
        path: str,
        query: dict[str, str],
        body: object | None = None,
    ) -> None:
        with self.server.call_log.open("a", encoding="utf-8") as handle:  # type: ignore[attr-defined]
            handle.write(
                json.dumps(
                    {
                        "method": method,
                        "path": path,
                        "request_target": self.path,
                        "query": {key: ("[redacted]" if key.lower() == "apikey" else value) for key, value in query.items()},
                        "body": body,
                        "has_plex_token": bool(self.headers.get("X-Plex-Token")),
                        "has_api_key": bool(self.headers.get("X-Api-Key")),
                        "host": self.headers.get("Host", ""),
                        "accept": self.headers.get("Accept", ""),
                        "plex_container_start": self.headers.get("X-Plex-Container-Start", ""),
                        "plex_container_size": self.headers.get("X-Plex-Container-Size", ""),
                    }
                )
                + "\n"
            )

    def hosted_match_payload(self, external_guid: str, media_type: str) -> dict[str, object]:
        if self.current_scenario() == "cache-deleted":
            return {"MediaContainer": {"Metadata": []}}
        if external_guid == "plex://movie/deletedmovieguid" and media_type == "1":
            return {
                "MediaContainer": {
                    "Metadata": [
                        {
                            "type": "movie",
                            "guid": "plex://movie/deletedmovieguid",
                            "slug": "selected-movie",
                            "title": "Selected Movie",
                            "year": "2026",
                            "summary": "Hosted history movie summary.",
                            "thumb": f"http://localhost:{self.server.server_port}/hosted/deleted-movie.jpg",  # type: ignore[attr-defined]
                            "Genre": [
                                {"tag": "History Drama"},
                                {"tag": "Mystery"},
                                {"tag": "Archive"},
                            ],
                        }
                    ]
                }
            }

        if external_guid == "plex://episode/deletedepisodeguid" and media_type == "4":
            return {
                "MediaContainer": {
                    "Metadata": [
                        {
                            "type": "episode",
                            "guid": "plex://episode/deletedepisodeguid",
                            "grandparentGuid": "plex://show/deletedshowguid",
                            "grandparentThumb": f"{self.server.base_url}/hosted/deleted-show.jpg",  # type: ignore[attr-defined]
                        }
                    ]
                }
            }

        if external_guid == "plex://show/deletedshowguid" and media_type == "2":
            return {
                "MediaContainer": {
                    "Metadata": [
                        {
                            "type": "show",
                            "guid": "plex://show/deletedshowguid",
                            "slug": "selected-show",
                            "title": "Selected Show",
                            "year": "2024",
                            "summary": "Hosted history show summary.",
                            "thumb": f"{self.server.base_url}/hosted/deleted-show.jpg",  # type: ignore[attr-defined]
                            "Genre": [{"tag": "Drama"}, {"tag": "Mystery"}],
                        }
                    ]
                }
            }

        if external_guid == "tmdb://12345" and media_type == "1":
            return {
                "MediaContainer": {
                    "Metadata": [
                        {
                            "type": "movie",
                            "guid": "plex://movie/deletedmovieguid",
                            "slug": "selected-movie",
                            "title": "Selected Movie",
                            "year": "2026",
                            "summary": "Hosted history movie summary.",
                            "thumb": f"http://localhost:{self.server.server_port}/hosted/deleted-movie.jpg",  # type: ignore[attr-defined]
                            "Genre": [
                                {"tag": "History Drama"},
                                {"tag": "Mystery"},
                                {"tag": "Archive"},
                            ],
                        }
                    ]
                }
            }

        if external_guid == "tvdb://999" and media_type == "2":
            return {
                "MediaContainer": {
                    "Metadata": [
                        {
                            "type": "show",
                            "guid": "plex://show/deletedshowguid",
                            "slug": "selected-show",
                            "title": "Selected Show",
                            "year": "2024",
                            "summary": "Hosted history show summary.",
                            "thumb": f"{self.server.base_url}/hosted/deleted-show.jpg",  # type: ignore[attr-defined]
                            "Genre": [{"tag": "Drama"}, {"tag": "Mystery"}],
                        }
                    ]
                }
            }

        return {"MediaContainer": {"Metadata": []}}

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        query = {key: values[-1] for key, values in parse_qs(parsed.query).items()}
        content_length = int(self.headers.get("Content-Length", "0") or "0")
        raw_body = self.rfile.read(content_length)
        if parsed.path == "/api/v2":
            if self.headers.get_content_type() != "application/x-www-form-urlencoded":
                self.write_json({"error": "virtual API requires form data"}, status=400)
                return
            body = {key: values[-1] for key, values in parse_qs(raw_body.decode("utf-8")).items()}
            parameters = {**query, **body}
            if "apikey" in parameters or not self.headers.get("X-Api-Key"):
                self.write_json({"error": "virtual API requires a header-only credential"}, status=401)
                return
            # query records effective API arguments for the existing isolation
            # assertions; request_target retains the actual short wire URI.
            self.record_call("POST", parsed.path, parameters, body)
            self.handle_request(parsed, parameters)
            return
        try:
            body = json.loads(raw_body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self.write_json({"error": "invalid JSON body"}, status=400)
            return
        self.record_call("POST", parsed.path, query, body)

        if parsed.path != "/hosted/library/metadata/matches":
            self.write_json({"error": "unsupported virtual POST"}, status=404)
            return
        if not self.headers.get("X-Plex-Token"):
            self.write_json({"error": "missing virtual Plex token"}, status=401)
            return
        if not isinstance(body, dict):
            self.write_json({"error": "match body required"}, status=400)
            return

        external_guid = str(body.get("guid", ""))
        media_type = str(body.get("type", ""))
        if media_type in {"1", "2"}:
            expected_title = "Selected Movie" if media_type == "1" else "Selected Show"
            if body.get("title") != expected_title:
                self.write_json({"error": "title is required for movie/show matching"}, status=400)
                return
        elif media_type == "4":
            if (
                body.get("grandparentTitle") != "Selected Show"
                or body.get("parentIndex") != 1
                or body.get("index") != 1
            ):
                self.write_json({"error": "show title and episode indexes are required"}, status=400)
                return
        else:
            self.write_json({"error": "unsupported metadata type"}, status=400)
            return

        self.write_json(self.hosted_match_payload(external_guid, media_type))

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        query = {key: values[-1] for key, values in parse_qs(parsed.query).items()}
        self.record_call("GET", parsed.path, query)

        self.handle_request(parsed, query)

    def write_pick_image(self, name: str) -> None:
        fixture = Path(__file__).with_name("pick-newsletter-artwork") / name
        if not fixture.is_file():
            fixture = Path(__file__).resolve().parents[2] / "docs/gui-preview/media" / name
        payload = fixture.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "image/png" if name.endswith(".png") else "image/jpeg")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def write_artwork_redirect(self) -> None:
        self.send_response(302)
        self.send_header("Location", "/forbidden-art")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def pick_fixture_mode(self) -> str | None:
        missing_file = self.server.pick_missing_file
        if missing_file is None:
            return None
        try:
            return missing_file.read_text(encoding="ascii")
        except FileNotFoundError:
            return None

    def write_pick_metadata(self, items: list[dict[str, object]], section: str | None,
                            section_key: str | None = None, *, offset: int | None = None,
                            total: int | None = None, headers: dict[str, str] | None = None) -> None:
        container = {"size": len(items)}
        if offset is not None:
            container.update(offset=offset, totalSize=total)
        if section is not None:
            container["librarySectionID"] = section
        if section_key is not None:
            container["librarySectionKey"] = section_key
        if not self.headers.get("Accept", "").startswith("application/xml"):
            self.write_json({"MediaContainer": {**container, "Metadata": items}}, headers=headers)
            return
        document = Element("MediaContainer", {key: str(value) for key, value in container.items()})
        for item in items:
            row = SubElement(
                document, "Directory" if item["type"] in ("season", "show") else "Video",
                {key: str(value) for key, value in item.items() if not isinstance(value, list)},
            )
            for key in ("Genre", "Rating", "Guid", "Image"):
                for element in item.get(key, []):
                    SubElement(row, key, element)
        self.write_xml(tostring(document, encoding="unicode"), headers=headers)

    def handle_pick_plex(self, path: str, query: dict[str, str]) -> bool:
        parts = path.strip("/").split("/")
        if path == "/photo/:/transcode":
            parts = urlparse(query.get("url", "")).path.strip("/").split("/")
        is_section_query = len(parts) == 4 and parts[:2] == ["library", "sections"] and parts[3] == "all"
        is_pick_item = len(parts) >= 3 and parts[:2] == ["library", "metadata"] and parts[2].isdigit()
        if path not in ("/identity", "/library/sections") and not is_section_query and not is_pick_item:
            return False
        if self.headers.get("X-Plex-Token") != "virtual-plex-token" or "X-Plex-Token" in query:
            self.write_json({"error": "invalid virtual Plex credential"}, status=401)
            return True
        wants_xml = self.headers.get("Accept", "").startswith("application/xml")
        missing_file = self.server.pick_missing_file
        missing_mode = self.pick_fixture_mode()
        parity_key = HERO_PARITY_CASES.get(missing_mode)
        missing_movie = missing_mode == ""
        if path == "/identity":
            attrs = {"machineIdentifier": "fixture-current", "size": "0"}
            if wants_xml:
                self.write_xml(tostring(Element("MediaContainer", attrs), encoding="unicode"))
            else:
                self.write_json({"MediaContainer": attrs})
        elif path == "/library/sections":
            rows = [
                {"key": row["section_id"], "title": row["section_name"], "type": row["section_type"]}
                for row in library_response("get_libraries", self.current_scenario(), {})
            ]
            if wants_xml:
                container = Element("MediaContainer", {"size": str(len(rows))})
                for row in rows:
                    SubElement(container, "Directory", row)
                self.write_xml(tostring(container, encoding="unicode"))
            else:
                self.write_json({"MediaContainer": {"size": len(rows), "Directory": rows}})
        elif is_section_query:
            section, title = parts[2], query.get("title", "").casefold()
            if missing_mode == "failed-title-libraries":
                self.write_json({"error": "virtual library unavailable"}, status=503)
                return True
            if missing_mode == "slow-title-library" and section == "20":
                time.sleep(8)
                self.write_json({"error": "virtual library unavailable"}, status=503)
                return True
            media = PICK_MEDIA | PICK_LARGE_TITLE_MEDIA if missing_mode in PICK_LARGE_TITLE_MODES else PICK_MEDIA
            items = []
            for key, (library, _, name, _, _) in media.items():
                if library == section and title in name.casefold() and not (key == PICK_MOVIE and missing_movie):
                    item = pick_metadata(key)
                    if key == PICK_MOVIE and missing_mode == "scoped-identity-conflict":
                        item["guid"] = "plex://movie/replaced-item"
                    if key == PICK_MOVIE and missing_mode == "scoped-title-conflict":
                        item["title"] = "Contradictory Scoped Title"
                    items.append(item)
            size = self.headers.get("X-Plex-Container-Size") or query.get("X-Plex-Container-Size")
            if missing_mode == "paged-title-response" and size:
                start = self.headers.get("X-Plex-Container-Start") or query.get("X-Plex-Container-Start", "0")
                offset = int(start)
                self.write_pick_metadata(items[offset:offset + int(size)], section, offset=offset, total=len(items))
            elif missing_mode == "scoped-incomplete" and items:
                self.write_pick_metadata(items, section, offset=0, total=len(items) + 1)
            elif missing_mode == "scoped-incomplete-header" and items:
                self.write_pick_metadata(items, section, headers={
                    "X-Plex-Container-Start": "0", "X-Plex-Container-Total-Size": str(len(items) + 1),
                })
            else:
                self.write_pick_metadata(items, section)
        else:
            key = parts[2]
            media = PICK_MEDIA.get(key) or (PICK_LARGE_TITLE_MEDIA.get(key) if missing_mode in PICK_LARGE_TITLE_MODES else None)
            item = pick_metadata(key) if media or key in (PICK_SEASON, PICK_EPISODE) else None
            if item is None or (key == PICK_MOVIE and missing_movie):
                self.write_json({"error": "virtual item unavailable"}, status=404)
            elif len(parts) == 3:
                section, section_key = item["librarySectionID"], None
                if key == PICK_MOVIE:
                    if missing_mode == "after-second-read":
                        missing_file.write_text("after-first-read", encoding="ascii")
                    if missing_mode == "after-first-read":
                        missing_file.write_text("after-first-read-consumed", encoding="ascii")
                    if missing_mode == "after-first-read-consumed":
                        self.write_json({"error": "virtual item was removed during rendering"}, status=404)
                        return True
                    if missing_mode == "cross-item-art":
                        item["thumb"] = "/library/metadata/9800/thumb/1000"
                        item["art"] = "/library/metadata/9800/art/1000"
                    if missing_mode == "exact-guid-list":
                        item["Guid"] = [{"id": "imdb://tt1234567"}, {"id": "tmdb://1234567"}]
                    if missing_mode == "exact-guid-absent":
                        item.pop("guid")
                    if missing_mode in {"exact-section-absent", "exact-section-key", "scoped-incomplete",
                                        "scoped-incomplete-header",
                                        "scoped-identity-conflict", "scoped-title-conflict"}:
                        item.pop("librarySectionID")
                        if missing_mode == "exact-section-key":
                            section_key = f"/library/sections/{section}"
                        section = None
                    if missing_mode == "exact-section-conflict":
                        section = "98"
                    if missing_mode == "png-pick-artwork":
                        item["Image"] = [{"type": "coverPoster", "url": item.pop("thumb")}]
                    if missing_mode == "preferred-pick-art":
                        item.update(thumb=f"/library/metadata/{key}/thumb/2000", banner=f"/library/metadata/{key}/banner/2000")
                    if missing_mode == "fallback-pick-art":
                        item["Image"] = [
                            {"type": "clearLogo", "url": "/library/metadata/9800/clearLogo/3000"},
                            {"type": "clearLogo", "url": f"/library/metadata/{key}/clearLogo/2001"},
                        ]
                if key == parity_key:
                    parity_metadata(item, missing_mode, self.server.base_url + "/forbidden-art")
                    if missing_mode == "odyssey-export-logo" and not wants_xml:
                        # The exact native details expose the current JPEG logo.
                        # Ordinary JSON metadata has no clearLogo, so the
                        # automatic hero proceeds to the established exporter.
                        item["Image"] = [image for image in item["Image"] if image["type"] != "clearLogo"]
                    if missing_mode == "odyssey-conflicting-identity":
                        item.update(guid="plex://movie/replaced-automatic-hero", librarySectionID="98")
                        section = "98"
                self.write_pick_metadata([item], section, section_key)
            elif parts[3] == "clearLogos":
                if key == parity_key and key == STREET_FIGHTER:
                    document = Element("MediaContainer", {"size": "1"})
                    SubElement(document, "Photo", {"selected": "1", "thumb": f"/library/metadata/{key}/clearLogo/1000"})
                    self.write_xml(tostring(document, encoding="unicode"))
                elif key == PICK_MOVIE and missing_mode != "fallback-pick-art" and not parity_key:
                    self.write_xml(
                        f'<MediaContainer size="1"><Photo selected="1" key="/library/metadata/{key}/clearLogo/1000" '
                        f'thumb="/library/metadata/{key}/clearLogo/1000" /></MediaContainer>'
                    )
                else:
                    self.write_xml('<MediaContainer size="0" />')
            elif key == parity_key:
                self.handle_parity_artwork(parts, query, missing_mode)
            elif parts[3] == "images" and key == PICK_MOVIE and missing_mode == "fallback-pick-art":
                self.write_xml(
                    '<MediaContainer size="2"><Image type="clearLogo" url="/library/metadata/9800/clearLogo/3000" />'
                    f'<Image type="clearLogo" url="/library/metadata/{key}/clearLogo/3000" /></MediaContainer>'
                )
            elif key == PICK_MOVIE and missing_mode in PICK_HERO_ARTWORK and len(parts) == 5:
                if (parts[3], parts[4]) == ("clearLogo", "2001"):
                    # PNG signature and beginning of IHDR, with no complete image.
                    payload = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00"
                    self.send_response(200)
                    self.send_header("Content-Type", "image/png")
                    self.send_header("Content-Length", str(len(payload)))
                    self.end_headers()
                    self.wfile.write(payload)
                    return True
                essential_fallback = PICK_HERO_ARTWORK["fallback-pick-art"]
                preferred = PICK_HERO_ARTWORK["preferred-pick-art"]
                artwork = {
                    ("thumb", "1000"): essential_fallback["poster"],
                    ("art", "1000"): essential_fallback["banner"],
                    ("thumb", "2000"): preferred["poster"],
                    ("banner", "2000"): preferred["banner"],
                    ("clearLogo", "1000"): preferred["logo"],
                    ("clearLogo", "3000"): essential_fallback["logo"],
                }.get((parts[3], parts[4]))
                if artwork:
                    self.write_pick_image(artwork)
                else:
                    self.write_json({"error": "virtual artwork unavailable"}, status=404)
            elif key == PICK_MOVIE and parts[3:] == ["clearLogo", "1000"]:
                self.write_pick_image("the-odyssey-logo.png")
            elif media and parts[3] in ("art", "thumb"):
                name = "the-odyssey-logo.png" if key == PICK_MOVIE and missing_mode == "png-pick-artwork" else media[-1]
                self.write_pick_image(name)
            else:
                self.write_json({"error": "virtual artwork unavailable"}, status=404)
        return True

    def handle_parity_artwork(self, parts, query, mode):
        rendition = tuple(parts[3:])
        if mode == "odyssey-missing-art":
            if rendition == ("banner", "4000"):
                self.write_artwork_redirect()
                return
            if rendition == ("clearLogo", "4001"):
                payload = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00"
                self.send_response(200)
                self.send_header("Content-Type", "image/png")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return
            if rendition == ("file",) and query.get("url") == ODYSSEY_LOGO_REFERENCE:
                self.write_pick_image("the-odyssey-logo.png")
                return
        elif mode == "street-fighter-hero":
            artwork = {("thumb",): HERO_PARITY_POSTERS[STREET_FIGHTER],
                       ("thumb", "1000"): HERO_PARITY_POSTERS[STREET_FIGHTER], ("banner", "1000"): "lioness.jpg",
                       ("art", "1000"): "motor-city.jpg", ("clearLogo", "1000"): "hadestown-logo.png"}
            if rendition in artwork:
                self.write_pick_image(artwork[rendition])
                return
        else:
            if mode != "odyssey-export-logo" and rendition == ("file",) and query.get("url") == ODYSSEY_LOGO_REFERENCE:
                self.write_pick_image("the-odyssey-logo.png")
                return
            artwork = {("thumb",): "odyssey-stale-poster.jpg", ("thumb", "3000"): "odyssey-stale-poster.jpg",
                       ("thumb", "2000"): "odyssey-stale-poster.jpg",
                       ("art", "3000"): "hadestown.jpg", ("art", "2000"): "motor-city.jpg",
                       ("art", "5000"): "motor-city.jpg"}
            if mode == "odyssey-background":
                # Some PMS routes require the selected image's revision.
                del artwork[("thumb",)]
            if mode == "odyssey-export-logo":
                artwork[("clearLogo", "6000")] = "the-odyssey.jpg"
            if mode == "odyssey-generic-proxy":
                artwork[("art",)] = "lioness.jpg"
                artwork[("banner", "5000")] = "lioness.jpg"
            if mode in ODYSSEY_NATIVE_BANNER_MODES:
                artwork[("banner", "3000")] = "lioness.jpg"
            if mode == "odyssey-changed-background":
                artwork[("art", "5000")] = "hadestown.jpg"
                artwork[("art", "6000")] = "spider-man-brand-new-day.jpg"
            if mode in ("odyssey-hero", "odyssey-export-logo"):
                # Direct Plex and Tautulli's proxy can return distinct bytes,
                # even when the server-relative source is the same.
                artwork[("banner", "3000")] = "lioness.jpg"
                artwork[("banner", "5000")] = "motor-city.jpg"
            if rendition in artwork:
                self.write_pick_image(artwork[rendition])
                return
        self.write_json({"error": "virtual hero rendition unavailable"}, status=404)

    def handle_request(self, parsed, query: dict[str, str]) -> None:

        # All maintained requests use the header supported since Tautulli 2.18;
        # this covers binary API commands as well as ordinary JSON calls.
        if parsed.path == "/api/v2" and ("apikey" in query or not self.headers.get("X-Api-Key")):
            self.write_json({"error": "virtual API requires a header-only credential"}, status=401)
            return
        if parsed.path != "/api/v2" and self.headers.get("X-Api-Key"):
            self.write_json({"error": "virtual API credential escaped the API endpoint"}, status=400)
            return

        if self.server.pick_fixtures and self.handle_pick_plex(parsed.path, query):
            return

        if self.server.pick_fixtures and parsed.path == "/forbidden-art":
            self.write_pick_image("the-odyssey-logo.png")
            return

        if parsed.path in {"/identity", "/library/sections"}:
            if self.headers.get("X-Plex-Token") != "virtual-plex-token":
                self.write_json({"error": "invalid virtual Plex token"}, status=401)
                return
            self.write_json({"MediaContainer": {"size": 1}})
            return

        if parsed.path == "/hosted/library/metadata/matches":
            if not self.headers.get("X-Plex-Token"):
                self.write_json({"error": "missing virtual Plex token"}, status=401)
                return

            external_guid = query.get("guid", "")
            media_type = query.get("type", "")
            if self.current_scenario() == "deleted-history-legacy-guid":
                # Reproduce the v0.8.1 report: the compatible query form
                # completes but returns no match, while the provider POST
                # contract resolves the same exact external identifier.
                self.write_json({"MediaContainer": {"Metadata": []}})
                return

            self.write_json(self.hosted_match_payload(external_guid, media_type))
            return

        if parsed.path.startswith("/hosted/library/metadata/"):
            metadata_id = parsed.path.rsplit("/", 1)[-1]
            if not self.headers.get("X-Plex-Token"):
                self.write_json({"error": "missing virtual Plex token"}, status=401)
                return

            if self.current_scenario() in {"deleted-history-metadata", "cache-deleted"} and metadata_id in {
                "deletedmovieguid",
                "deletedepisodeguid",
                "deletedshowguid",
            }:
                self.write_json({"MediaContainer": {"Metadata": []}})
                return

            if metadata_id == "deletedmovieguid":
                self.write_json(
                    {
                        "MediaContainer": {
                            "Metadata": [
                                {
                                    "type": "movie",
                                    "guid": "plex://movie/deletedmovieguid",
                                    "slug": "selected-movie",
                                    "title": "Selected Movie",
                                    "year": "2026",
                                    "summary": "Hosted history movie summary.",
                                    "thumb": f"http://localhost:{self.server.server_port}/hosted/deleted-movie.jpg",  # type: ignore[attr-defined]
                                    "Genre": [
                                        {"tag": "History Drama"},
                                        {"tag": "Mystery"},
                                        {"tag": "Archive"},
                                    ],
                                }
                            ]
                        }
                    }
                )
                return

            if metadata_id == "deletedepisodeguid":
                self.write_json(
                    {
                        "MediaContainer": {
                            "Metadata": [
                                {
                                    "type": "episode",
                                    "guid": "plex://episode/deletedepisodeguid",
                                    "grandparentGuid": "plex://show/deletedshowguid",
                                    "grandparentThumb": f"{self.server.base_url}/hosted/deleted-show.jpg",  # type: ignore[attr-defined]
                                }
                            ]
                        }
                    }
                )
                return

            if metadata_id == "deletedshowguid":
                self.write_json(
                    {
                        "MediaContainer": {
                            "Metadata": [
                                {
                                    "type": "show",
                                    "guid": "plex://show/deletedshowguid",
                                    "slug": "selected-show",
                                    "title": "Selected Show",
                                    "year": "2024",
                                    "summary": "Hosted history show summary.",
                                    "thumb": f"{self.server.base_url}/hosted/deleted-show.jpg",  # type: ignore[attr-defined]
                                    "Genre": [{"tag": "Drama"}, {"tag": "Mystery"}],
                                }
                            ]
                        }
                    }
                )
                return

            self.write_json({"MediaContainer": {"Metadata": []}})
            return

        if parsed.path == "/watch/movie/selected-movie":
            payload = (
                '<div data-testid="metadata-ratings">'
                '<span title="87% critic rating on Rotten Tomatoes">87%</span>'
                '<span title="93% audience rating on Rotten Tomatoes">93%</span>'
                '<span title="8.1 audience rating on IMDb">8.1</span>'
                "</div>"
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return

        if parsed.path == "/watch/show/selected-show":
            payload = (
                '<div data-testid="metadata-ratings">'
                '<span title="8.4 audience rating on IMDb">8.4</span>'
                '<span title="99% critic rating on Rotten Tomatoes">99%</span>'
                "</div>"
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return

        if parsed.path in ("/hosted/deleted-movie.jpg", "/hosted/deleted-show.jpg"):
            marker = b"MOVIE" if parsed.path.endswith("deleted-movie.jpg") else b"SHOW"
            payload = b"\xff\xd8" + (marker * 160) + b"\xff\xd9"
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return

        if parsed.path == "/virtual/clear-logo.png":
            payload = virtual_clear_logo_png()
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return

        if parsed.path.endswith("/clearLogos"):
            scenario = self.current_scenario()
            parts = parsed.path.strip("/").split("/")
            rating_key = parts[2] if len(parts) == 4 else ""
            if self.headers.get("X-Plex-Token") != "virtual-plex-token":
                self.write_json({"error": "invalid virtual Plex token"}, status=401)
                return
            eligible_keys = {
                "active": {"selected-movie"},
                "quiet": {"quiet-trending-movie"},
                "sparse-episode-metadata": {"selected-movie"},
            }
            if rating_key in eligible_keys.get(scenario, set()):
                self.write_xml(
                    '<MediaContainer size="1">'
                    f'<Photo selected="1" ratingKey="{rating_key}" '
                    'key="/virtual/clear-logo.png" thumb="/virtual/clear-logo.png" />'
                    "</MediaContainer>"
                )
                return
            self.write_xml('<MediaContainer size="0"></MediaContainer>')
            return

        if parsed.path.startswith("/library/metadata/"):
            scenario = self.current_scenario()
            if scenario in {"direct-rating-optional", "direct-rating-xml-fallback", "direct-episode-rt-fallback"}:
                if self.headers.get("X-Plex-Token") != "virtual-plex-token":
                    self.write_json({"error": "invalid virtual Plex token"}, status=401)
                    return

                metadata_id = parsed.path.rsplit("/", 1)[-1]
                is_episode = "episode" in metadata_id
                is_show = metadata_id.startswith("selected-show") and not is_episode
                metadata: dict[str, object] = {
                    "ratingKey": metadata_id,
                    "type": "episode" if is_episode else ("show" if is_show else "movie"),
                    "ratingImage": "themoviedb://image.rating" if (is_episode or is_show) else "imdb://image.rating",
                    "Genre": [{"tag": "Drama"}, {"tag": "Mystery"}],
                }
                if (
                    scenario in {"direct-rating-xml-fallback", "direct-episode-rt-fallback"}
                    and "application/xml" in self.headers.get("Accept", "")
                ):
                    rating_xml = (
                        '<Rating image="rottentomatoes://image.rating.ripe" type="critic" value="6.2" />'
                        if (scenario == "direct-episode-rt-fallback" and is_episode)
                        else '<Rating image="imdb://image.rating" type="audience" value="8.6" />'
                        if (is_episode or is_show)
                        else (
                            '<Rating image="rottentomatoes://image.rating.ripe" type="critic" value="8.7" />'
                            '<Rating image="rottentomatoes://image.rating.upright" type="audience" value="8.3" />'
                        )
                    )
                    item_type = "episode" if is_episode else ("show" if is_show else "movie")
                    self.write_xml(
                        f'<MediaContainer size="1"><Video ratingKey="{metadata_id}" type="{item_type}">'
                        f"{rating_xml}</Video></MediaContainer>"
                    )
                    return
                if query.get("excludeFields") != "rating":
                    metadata["rating"] = "7.4" if (is_episode or is_show) else "6.6"
                if query.get("includeOptionalElements") == "Rating":
                    if scenario == "direct-episode-rt-fallback" and is_episode:
                        metadata["Rating"] = [
                            {
                                "image": "rottentomatoes://image.rating.ripe",
                                "type": "critic",
                                "value": "6.2",
                            }
                        ]
                    elif scenario == "direct-rating-xml-fallback":
                        metadata["Rating"] = [
                            {
                                "image": "themoviedb://image.rating" if (is_episode or is_show) else "imdb://image.rating",
                                "type": "audience",
                                "value": "7.4" if (is_episode or is_show) else "7.0",
                            }
                        ]
                    elif is_episode:
                        metadata["Rating"] = [
                            {"image": "imdb://image.rating", "type": "audience", "value": "8.6"}
                        ]
                    elif is_show:
                        metadata["Rating"] = [
                            {"image": "imdb://image.rating", "type": "audience", "value": "8.4"}
                        ]
                    else:
                        metadata["Rating"] = [
                            {"image": "rottentomatoes://image.rating.ripe", "type": "critic", "value": "8.7"},
                            {"image": "rottentomatoes://image.rating.upright", "type": "audience", "value": "8.3"},
                        ]

                self.write_json({"MediaContainer": {"size": 1, "Metadata": [metadata]}})
                return
            if scenario in ("optional-hero-metadata", "rating-export-fallback") or scenario in DELETED_HISTORY_SCENARIOS:
                self.write_json({"error": "sanitized missing Plex metadata"}, status=404)
                return
            self.write_json({"MediaContainer": {"size": 0, "Metadata": []}})
            return

        if parsed.path != "/api/v2":
            self.write_json({"ok": True})
            return

        command = query.get("cmd", "")
        fixture_mode = self.pick_fixture_mode() if self.server.pick_fixtures else None
        parity_key = HERO_PARITY_CASES.get(fixture_mode)
        if fixture_mode == "odyssey-export-logo":
            if command == "export_metadata" and query.get("rating_key") == PICK_MOVIE and query.get("logo_level") == "9":
                self.api_success({"export_id": int(ODYSSEY_LOGO_EXPORT_ID)})
                return
            if command == "get_exports_table":
                self.api_success({"data": [{"export_id": int(ODYSSEY_LOGO_EXPORT_ID), "complete": 1}]})
                return
            if command == "download_export" and query.get("export_id") == ODYSSEY_LOGO_EXPORT_ID:
                buffer = BytesIO()
                with ZipFile(buffer, "w") as archive:
                    media = Path(__file__).resolve().parents[2] / "docs/gui-preview/media"
                    archive.write(media / "the-odyssey-logo.png", "The Odyssey/logo.png")
                payload = buffer.getvalue()
                self.send_response(200)
                self.send_header("Content-Type", "application/zip")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return
        if command == "download_export" and self.current_scenario() == "rating-export-fallback":
            if query.get("export_id") == "59":
                # Current Tautulli show exports do not expose ratingImage, but
                # they do expose the selected audience provider fields.
                export_data = [
                    {
                        "rating": "",
                        "audienceRating": "7.4",
                        "audienceRatingImage": "themoviedb://image.rating",
                    }
                ]
            else:
                export_data = [
                    {
                        "rating": "5.3",
                        "ratingImage": "rottentomatoes://image.rating.rotten",
                        "audienceRating": "4.0",
                        "audienceRatingImage": "rottentomatoes://image.rating.spilled",
                    }
                ]
            payload = json.dumps(export_data).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return

        if command == "pms_image_proxy":
            rating_key = query.get("rating_key", "")
            if self.server.pick_fixtures:
                if parity_key and rating_key == parity_key:
                    image_path = query.get("img", "")
                    if fixture_mode == "odyssey-missing-art":
                        if image_path.endswith("/banner/4000"):
                            self.write_artwork_redirect()
                        else:
                            self.write_json({"error": "virtual hero rendition unavailable"}, status=404)
                        return
                    if query.get("fallback") == "poster":
                        artwork = HERO_PARITY_POSTERS[parity_key]
                    elif fixture_mode in ODYSSEY_NATIVE_BANNER_MODES or fixture_mode == "odyssey-changed-background":
                        prefix = f"/library/metadata/{parity_key}"
                        if image_path == f"{prefix}/art/5000" or not image_path:
                            artwork = "hadestown.jpg"
                        elif fixture_mode == "odyssey-changed-background" and image_path == f"{prefix}/art/6000":
                            artwork = "spider-man-brand-new-day.jpg"
                        else:
                            self.write_json({"error": "virtual proxy rendition unavailable"}, status=404)
                            return
                    elif fixture_mode == "odyssey-generic-proxy" and not query.get("img"):
                        artwork = "hadestown.jpg"
                    else:
                        route, height, artwork = HERO_PARITY_BACKDROPS.get(fixture_mode, ("", "", "motor-city.jpg"))
                        if (query.get("img") != f"/library/metadata/{parity_key}/{route}" or
                                query.get("width") != "1200" or query.get("height") != height):
                            artwork = "motor-city.jpg"
                    self.write_pick_image(artwork)
                    return
                if fixture_mode == "png-pick-artwork" and rating_key == PICK_MOVIE:
                    self.write_json({"error": "virtual JPEG proxy rendition unavailable"}, status=404)
                    return
                if fixture_mode == "preferred-pick-art" and rating_key == PICK_MOVIE:
                    art_kind = "banner" if query.get("img", "").endswith("/banner/2000") else "poster"
                    self.write_pick_image(PICK_HERO_ARTWORK[fixture_mode][art_kind])
                    return
                images = {
                    "selected-movie": "hadestown.jpg",
                    "quiet-trending-movie": "hadestown.jpg",
                    "selected-show": "lioness.jpg",
                    **{key: item[-1] for key, item in PICK_MEDIA.items()},
                }
                self.write_pick_image(images.get(rating_key, "motor-city.jpg"))
                return
            is_generic_probe = not rating_key or rating_key.startswith("tautulli-default-poster-")
            marker = (
                b"GENERIC-POSTER"
                if self.current_scenario() in DELETED_HISTORY_SCENARIOS or is_generic_probe
                else b"VIRTUAL-POSTER"
            )
            payload = b"\xff\xd8" + (marker * 48) + b"\xff\xd9"
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return

        if command == "get_user_names":
            users = configured_users(self.server)  # type: ignore[arg-type]
            self.api_success([{"user_id": value["user_id"]} for value in users.values()])
            return
        if command == "get_users":
            self.api_success(list(configured_users(self.server).values()))  # type: ignore[arg-type]
            return
        if command == "get_users_table":
            users = list(configured_users(self.server).values())  # type: ignore[arg-type]
            user_id = query.get("user_id", "")
            if user_id:
                users = [user for user in users if str(user.get("user_id", "")) == user_id]
            rows = [
                {"user_id": user.get("user_id", ""), "platform": user.get("platform", "")}
                for user in users
            ]
            start = int(query.get("start", "0"))
            length = int(query.get("length", "25"))
            self.api_success({"data": rows[start : start + length], "recordsFiltered": len(rows)})
            return
        if command == "get_user":
            users = configured_users(self.server)  # type: ignore[arg-type]
            user = users.get(query.get("user_id", ""))
            if user is None:
                self.write_json({"response": {"result": "error", "message": "virtual user not found", "data": {}}})
                return
            self.api_success(user)
            return
        if command == "refresh_users_list":
            fail_refresh_file: Path | None = self.server.fail_refresh_file  # type: ignore[attr-defined]
            if fail_refresh_file is not None and fail_refresh_file.exists():
                self.write_json(
                    {
                        "response": {
                            "result": "error",
                            "message": "virtual roster refresh rejected",
                            "data": {},
                        }
                    }
                )
                return
            refresh_users_file: Path | None = self.server.refresh_users_file  # type: ignore[attr-defined]
            users_file: Path | None = self.server.users_file  # type: ignore[attr-defined]
            if (
                refresh_users_file is not None
                and refresh_users_file.exists()
                and refresh_users_file.stat().st_size > 0
                and users_file is not None
            ):
                refreshed = json.loads(refresh_users_file.read_text(encoding="utf-8-sig"))
                if not isinstance(refreshed, list):
                    raise ValueError("virtual refreshed users file must contain a JSON array")
                users_file.write_text(json.dumps(refreshed), encoding="utf-8")
            self.api_success({})
            return
        if command == "get_tautulli_info":
            version = "2.19.1" if self.current_scenario() in REPOINTED_LIBRARY_SCENARIOS else "2.18.0"
            self.api_success({"tautulli_version": version})
            return
        if command == "get_server_info":
            self.api_success({"pms_url": self.server.base_url})  # type: ignore[attr-defined]
            return
        if command == "get_server_identity":
            self.api_success({"machine_identifier": "fixture-current", "version": "1.0"})
            return
        if command in ("get_libraries", "get_library_names", "get_libraries_table"):
            self.api_success(library_response(command, self.current_scenario(), query))
            return
        if command == "get_history":
            section_id = query.get("section_id", "")
            historical_movie_query = (
                query.get("media_type", "") == "movie"
                and not query.get("after", "")
                and not query.get("before", "")
            )
            if historical_movie_query:
                rows = watched_history_rows(section_id, self.current_scenario())
                if self.server.pick_fixtures and section_id == "10":
                    rows.append({
                        "section_id": "10", "media_type": "movie", "rating_key": PICK_MOVIE,
                        "guid": f"plex://movie/pick-{PICK_MOVIE}", "title": "The Odyssey",
                        "user_id": "1", "watched_status": 1, "percent_complete": 100, "started": 10,
                    })
            elif self.current_scenario() == "quiet-no-history" and not section_id:
                rows = history_rows("10", self.current_scenario()) + history_rows("20", self.current_scenario())
            else:
                rows = history_rows(section_id, self.current_scenario())
            if parity_key and not historical_movie_query:
                pick = pick_metadata(parity_key)
                history_guid = "plex://movie/previous-odyssey-identity" if fixture_mode == "odyssey-stale-history" else pick["guid"]
                rows = [dict(row, rating_key=parity_key, title=pick["title"], guid=history_guid, year=pick["year"])
                        if row["rating_key"] == "quiet-trending-movie" else row for row in rows]
            user_id = query.get("user_id", "")
            if user_id and self.current_scenario() != "platform-tie":
                rows = [row for row in rows if str(row.get("user_id", "")) == user_id]
            if not historical_movie_query:
                # Existing small started values describe stable ordering.
                # Place these completed plays on the run date, then model
                # upstream's inclusive after/before and local start_date SQL.
                # This makes the old midnight cutoff lose real fixture plays.
                midnight = int(time.mktime(time.strptime(time.strftime("%Y-%m-%d"), "%Y-%m-%d")))
                rows = [{**row, "started": midnight + int(row.get("started", 0))} for row in rows]
                if query.get("after"):
                    lower = int(time.mktime(time.strptime(query["after"], "%Y-%m-%d")))
                    rows = [row for row in rows if int(row["started"]) >= lower]
                if query.get("before"):
                    upper = int(time.mktime(time.strptime(query["before"], "%Y-%m-%d")))
                    rows = [row for row in rows if int(row["started"]) <= upper]
                if query.get("start_date"):
                    dates = set(query["start_date"].split(","))
                    rows = [row for row in rows if time.strftime("%Y-%m-%d", time.localtime(int(row["started"]))) in dates]
            start = int(query.get("start", "0"))
            length = int(query.get("length", "1000"))
            # Official v2.18/v2.19 history projects user_id, but not section_id.
            # Keep library identity in fixture storage for server-side queries;
            # never invent it in the API response (which masked v0.28.0's loss).
            rows = [{key: value for key, value in row.items() if key != "section_id"} for row in rows]
            self.api_success({"data": rows[start : start + length], "recordsFiltered": len(rows)})
            return
        if command == "get_recently_added":
            current_rows = media_rows(self.current_scenario())
            section_id = query.get("section_id", "")
            if self.current_scenario() == "quiet-no-history" and not section_id:
                rows = []
            else:
                rows = current_rows.get(section_id, current_rows["99"])
            if section_id == "10" and (fixture_mode in HERO_PARITY_RECENT_MODES or fixture_mode == "preferred-pick-art"):
                key = parity_key or PICK_MOVIE
                pick = pick_metadata(key)
                if parity_key:
                    parity_metadata(pick, fixture_mode, self.server.base_url + "/forbidden-art")
                replaced = "quiet-trending-movie" if self.current_scenario() == "quiet" else "selected-movie"
                rows = [dict(row, rating_key=key, title=pick["title"], guid=pick["guid"], year=pick["year"],
                             summary=pick["summary"]) if row["rating_key"] == replaced else row for row in rows]
            start = int(query.get("start", "0"))
            count = int(query.get("count", "100"))
            self.api_success({"recently_added": rows[start : start + count]})
            return
        if command == "get_children_metadata":
            current_rows = media_rows(self.current_scenario())["20"]
            parent_key = query.get("rating_key", "")
            episodes = [
                dict(episode)
                for episode in current_rows
                if str(episode.get("grandparent_rating_key", "")) == parent_key
            ]
            if not episodes:
                episodes = [dict(current_rows[0])]
            self.api_success({"children_type": "episode", "children_list": episodes})
            return
        if command == "get_metadata":
            key = query.get("rating_key", "")
            scenario = self.current_scenario()
            if parity_key and key == parity_key:
                pick = pick_metadata(key)
                parity_metadata(pick, fixture_mode, self.server.base_url + "/forbidden-art")
                prefix = pick["key"]
                banner, art = {
                    "odyssey-hero": (f"{prefix}/banner/5000", f"{prefix}/art/2000"),
                    "odyssey-background": ("", f"{prefix}/art/5000"),
                    "odyssey-export-logo": (f"{prefix}/banner/5000", f"{prefix}/art/2000"),
                    "odyssey-native-banner": ("", f"{prefix}/art/5000"),
                    "odyssey-stale-history": ("", f"{prefix}/art/5000"),
                    "odyssey-changed-background": (f"{prefix}/banner/3000", f"{prefix}/art/5000"),
                    "odyssey-generic-proxy": (f"{prefix}/banner/5000", ""),
                    "odyssey-missing-art": (f"{prefix}/banner/4000", self.server.base_url + "/forbidden-art"),
                    "odyssey-conflicting-identity": (f"{prefix}/banner/3000", f"{prefix}/art/3000"),
                    "street-fighter-hero": (pick.get("banner"), pick.get("art")),
                }[fixture_mode]
                self.api_success({
                    "rating_key": key, "media_type": "movie", "section_id": "10", "guid": pick["guid"],
                    "title": pick["title"], "year": str(pick["year"]), "summary": pick["summary"],
                    "rating": "9.4", "rating_image": "rottentomatoes://image.rating.ripe",
                    "audience_rating": "9.7", "audience_rating_image": "rottentomatoes://image.rating.upright",
                    "genres": ["Adventure", "Fantasy"], "banner": banner, "art": art,
                    "added_at": int(time.time()) - (8 * 86400 if scenario == "quiet" else 120),
                    "thumb": pick.get("thumb", f"{prefix}/thumb/2000"),
                })
                return
            if key == PICK_MOVIE and fixture_mode in PICK_HERO_ARTWORK:
                pick = pick_metadata(key)
                self.api_success({
                    "rating_key": key, "media_type": "movie", "section_id": "98" if fixture_mode == "fallback-pick-art" else "10",
                    "guid": pick["guid"], "title": pick["title"], "year": str(pick["year"]), "summary": pick["summary"],
                    "rating": "9.4", "rating_image": "rottentomatoes://image.rating.ripe",
                    "audience_rating": "9.7", "audience_rating_image": "rottentomatoes://image.rating.upright",
                    "genres": ["Adventure", "Fantasy"], "added_at": int(time.time()) - 120,
                    "banner": f"/library/metadata/{key}/banner/2000",
                    "thumb": f"/library/metadata/{key}/thumb/2000",
                    "art": f"/library/metadata/{key}/art/1000",
                })
                return
            if scenario in ("quiet", "quiet-no-global-history"):
                metadata = quiet_metadata_for_key(key)
                if metadata is not None:
                    self.api_success(metadata)
                    return
            if scenario in DELETED_HISTORY_SCENARIOS and key in (
                "selected-movie",
                "selected-show",
                "champion-episode",
                "viewer-deleted-episode",
                "second-user-cache-movie",
            ):
                self.write_json(
                    {
                        "response": {
                            "result": "error",
                            "message": "sanitized deleted Plex metadata",
                            "data": {},
                        }
                    },
                    # v2.18.0 returns proper HTTP errors for invalid metadata.
                    status=400,
                )
                return
            if scenario == "cache-prime" and key == "second-user-cache-movie":
                self.api_success(
                    {
                        "rating_key": key,
                        "media_type": "movie",
                        "title": "Second User Cache Movie",
                        "year": "2024",
                        "summary": "Second-user metadata captured only by the all-user cache refresh.",
                        "rating": "8.4",
                        "rating_image": "rottentomatoes://image.rating.ripe",
                        "audience_rating": "9.0",
                        "audience_rating_image": "rottentomatoes://image.rating.upright",
                        "genres": ["Adventure", "Family"],
                        "banner": "",
                        "art": "",
                        "thumb": "",
                    }
                )
                return
            is_episode = "episode" in key
            is_show = key.startswith("selected-show") and not is_episode
            if scenario == "personal-many" and (key.startswith("personal-movie-") or key.startswith("selected-show-personal-")):
                intentionally_unrated = key.endswith("-10") if key.startswith("personal-movie-") else key.endswith("-09")
                self.api_success(
                    {
                        "rating_key": key,
                        "media_type": "show" if is_show else "movie",
                        "year": "2026",
                        "summary": "Synthetic uncapped personal-stat metadata.",
                        "rating": "" if intentionally_unrated else ("8.4" if is_show else "8.7"),
                        "rating_image": "" if intentionally_unrated else ("imdb://image.rating" if is_show else "rottentomatoes://image.rating.ripe"),
                        "audience_rating": "" if intentionally_unrated or is_show else "9.1",
                        "audience_rating_image": "" if intentionally_unrated or is_show else "rottentomatoes://image.rating.upright",
                        "genres": ["Drama", "Mystery"],
                        "banner": "",
                        "art": "",
                        "thumb": "",
                    }
                )
                return
            if scenario == "sparse-episode-metadata" and key in {
                "selected-movie",
                "selected-show",
                "selected-episode",
            }:
                is_sparse_movie = key == "selected-movie"
                is_sparse_show = key == "selected-show"
                self.api_success(
                    {
                        "rating_key": key,
                        "media_type": "movie" if is_sparse_movie else ("show" if is_sparse_show else "episode"),
                        "title": "Selected Movie" if is_sparse_movie else ("Selected Show" if is_sparse_show else "Selected Premiere"),
                        "year": "",
                        "summary": "",
                        "rating": "",
                        "rating_image": "rottentomatoes://image.rating.ripe" if is_sparse_movie else "imdb://image.rating",
                        "audience_rating": "7.7" if is_sparse_movie else "",
                        "audience_rating_image": "",
                        "genres": [],
                        "parent_media_index": 1,
                        "media_index": 1,
                    }
                )
                return

            if scenario == "active" and key == "active-trending-movie":
                self.api_success(
                    {
                        "rating_key": key,
                        "media_type": "movie",
                        "title": "Active Trending Movie",
                        "year": "2025",
                        "summary": "Authentic server history outside the active release shelf.",
                        "rating": "8.6",
                        "rating_image": "rottentomatoes://image.rating.ripe",
                        "audience_rating": "9.0",
                        "audience_rating_image": "rottentomatoes://image.rating.upright",
                        "genres": ["Adventure", "Science Fiction"],
                        "banner": "",
                        "art": "",
                        "thumb": "",
                    }
                )
                return

            if scenario == "optional-hero-metadata" and not is_episode:
                # Tautulli may return a successful but sparse metadata object. The
                # renderer must retain the global-history title and default every
                # absent optional hero field without violating strict mode.
                self.api_success({"media_type": "show"})
                return
            if scenario == "rating-export-fallback" and not is_episode and not is_show:
                self.api_success(
                    {
                        "rating_key": key,
                        "media_type": "movie",
                        "title": "Selected Movie",
                        "year": "2026",
                        "summary": "Virtual metadata with an IMDb fallback selected before RT enrichment.",
                        "rating": "6.6",
                        "rating_image": "imdb://image.rating",
                        "audience_rating": "",
                        "audience_rating_image": "",
                        "genres": ["Drama", "Mystery"],
                    }
                )
                return
            if scenario in {"direct-rating-optional", "direct-rating-xml-fallback", "direct-episode-rt-fallback"}:
                title = "Selected Show" if is_show else ("Selected Episode" if is_episode else "Selected Movie")
                media_type = "show" if is_show else ("episode" if is_episode else "movie")
                self.api_success(
                    {
                        "rating_key": key,
                        "media_type": media_type,
                        "title": title,
                        "year": "2026",
                        "summary": "Virtual metadata with only the selected provider flattened.",
                        "rating": "",
                        "rating_image": "",
                        "audience_rating": "7.4" if (is_episode or is_show) else "6.6",
                        "audience_rating_image": "themoviedb://image.rating" if (is_episode or is_show) else "imdb://image.rating",
                        "genres": ["Drama", "Mystery"],
                        "parent_media_index": 1,
                        "media_index": 1,
                    }
                )
                return
            title = "Selected Show" if is_show else ("Selected Episode" if is_episode else "Selected Movie")
            media_type = "show" if is_show else ("episode" if is_episode else "movie")
            self.api_success(
                {
                    "rating_key": key,
                    "media_type": media_type,
                    "title": title,
                    "year": "2026",
                    "summary": "Virtual metadata for functional rendering.",
                    "guids": ["tmdb://1234567", "imdb://tt1234567"] if media_type == "movie" and key == "selected-movie" else [],
                    "added_at": int(time.time()) - 120,
                    "rating": "8.7" if is_episode else "8.1",
                    "rating_image": "imdb://image.rating" if is_episode else "rottentomatoes://image.rating.ripe",
                    "audience_rating": "9.2",
                    "audience_rating_image": "rottentomatoes://image.rating.upright",
                    "genres": ["Drama", "Mystery"],
                    "parent_media_index": 1,
                    "media_index": 1,
                    "banner": "",
                    "art": "",
                    "thumb": "",
                }
            )
            return
        if command == "get_export_fields" and self.current_scenario() == "rating-export-fallback":
            media_type = query.get("media_type")
            if media_type not in ("movie", "show") or query.get("sub_media_type") != media_type:
                self.write_json(
                    {
                        "response": {
                            "result": "error",
                            "message": "sanitized exporter field discovery requires a compatible subtype",
                            "data": {},
                        }
                    }
                )
                return
            metadata_fields = [
                {"field": "rating", "level": 1},
                {"field": "audienceRating", "level": 1},
                {"field": "audienceRatingImage", "level": 1},
                {"field": "contentRating", "level": 1},
            ]
            if media_type == "movie":
                metadata_fields.insert(1, {"field": "ratingImage", "level": 1})
            self.api_success(
                {
                    "metadata_fields": metadata_fields,
                    "media_info_fields": [],
                }
            )
            return
        if command == "export_metadata":
            if self.current_scenario() == "rating-export-fallback":
                if query.get("individual_files", "").lower() != "false":
                    self.write_json(
                        {
                            "response": {
                                "result": "error",
                                "message": "Individual file export is only allowed for library or user export.",
                                "data": {},
                            }
                        },
                        status=400,
                    )
                    return
                requested_fields = {
                    field.strip()
                    for field in query.get("custom_fields", "").split(",")
                    if field.strip()
                }
                required_fields = {"rating", "audienceRating", "audienceRatingImage"}
                if query.get("rating_key") != "selected-show":
                    required_fields.add("ratingImage")
                if not required_fields.issubset(requested_fields):
                    self.write_json(
                        {
                            "response": {
                                "result": "error",
                                "message": "sanitized item export omitted provider-labelled rating fields",
                                "data": {},
                            }
                        },
                        status=400,
                    )
                    return
                export_id = 59 if query.get("rating_key") == "selected-show" else 58
                self.api_success({"export_id": export_id})
                return
            self.api_success({"export_id": 0})
            return
        if command == "get_exports_table" and self.current_scenario() == "rating-export-fallback":
            self.api_success(
                {
                    "data": [
                        {"export_id": 58, "complete": 1},
                        {"export_id": 59, "complete": 1},
                    ]
                }
            )
            return
        if command == "delete_export":
            self.api_success({})
            return

        self.write_json({"response": {"result": "error", "message": f"Unsupported virtual command: {command}", "data": {}}})


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument(
        "--scenario",
        choices=(
            "active",
            "library-conflict",
            "personal-many",
            "platform-tie",
            "last-platform",
            "quiet",
            "tv-only",
            "quiet-no-history",
            "quiet-no-global-history",
            "optional-hero-metadata",
            "rating-export-fallback",
            "direct-rating-optional",
            "direct-rating-xml-fallback",
            "direct-episode-rt-fallback",
            "sparse-episode-metadata",
            "deleted-history-metadata",
            "deleted-history-legacy-guid",
            "cache-prime",
            "cache-deleted",
        ),
        required=True,
    )
    parser.add_argument("--state-file", type=Path)
    parser.add_argument("--users-file", type=Path)
    parser.add_argument("--refresh-users-file", type=Path)
    parser.add_argument("--fail-refresh-file", type=Path)
    parser.add_argument("--pick-fixtures", action="store_true")
    parser.add_argument("--pick-missing-file", type=Path)
    parser.add_argument("--call-log", type=Path, required=True)
    parser.add_argument("--ready-file", type=Path, required=True)
    args = parser.parse_args()

    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    server.rows = media_rows(args.scenario)  # type: ignore[attr-defined]
    server.scenario = args.scenario  # type: ignore[attr-defined]
    server.state_file = args.state_file  # type: ignore[attr-defined]
    server.users_file = args.users_file  # type: ignore[attr-defined]
    server.refresh_users_file = args.refresh_users_file  # type: ignore[attr-defined]
    server.fail_refresh_file = args.fail_refresh_file  # type: ignore[attr-defined]
    server.pick_fixtures = args.pick_fixtures  # type: ignore[attr-defined]
    server.pick_missing_file = args.pick_missing_file  # type: ignore[attr-defined]
    server.call_log = args.call_log  # type: ignore[attr-defined]
    server.base_url = f"http://127.0.0.1:{server.server_port}"  # type: ignore[attr-defined]
    args.call_log.write_text("", encoding="utf-8")
    ready_temporary = args.ready_file.with_name(args.ready_file.name + ".tmp")
    ready_temporary.write_text(server.base_url, encoding="utf-8")
    ready_temporary.replace(args.ready_file)
    server.serve_forever()


if __name__ == "__main__":
    main()
