# Configuration reference

Manager **Config** is the setup source on Windows, NAS/Docker, macOS Docker
Desktop, native Linux, and FreeBSD Podman. Terminal setup scripts remain
expert/recovery fallbacks, alongside the platform's `config.example.json`.
Live settings go in `config.json` under `data/` on Docker editions, beside the
application on Windows, in `/var/lib/tautweekly` on native Linux, and in
`/var/db/tautweekly` on FreeBSD.

Manager **Config > Configuration backups** lists private backup metadata.
Restore validates the backup and first saves the current configuration. Use
**Delete** for one backup or **Delete selected** for checked rows. The checkbox
beside **Private local backups** selects all when clear and clears any existing
selection. **Confirm delete** permanently removes the backup files while
preserving live `config.json`. Manager and terminal fallback writers keep the
10 newest recognized backups. Startup applies the limit to legacy timestamp
names too and ignores unrelated files and symlinks.

Manager keeps the latest 20 completed records each for operation history and
configuration diagnostics. Records expire only when newer entries replace them.

## Newsletter resource evidence

Each render run fetches fresh live artwork and reuses matching assets only for
the exact server, item, and image transform within that process. Recipient
history and watched state stay isolated. Image sizes, animation frames, timing,
and visual output are preserved.

Sanitized renderer results may include `emailSizeMetrics` with message count and
maximum HTML bytes, serialized MIME bytes, inline-image count, and inline-image
bytes. These measurements cover message preparation before SMTP. CI enforces
size budgets with synthetic active, quiet, welcome, and maximum-content fixtures.

## Native Manager public access

Windows and native Linux Funnel state is Manager-owned private state, not a `config.json`
setting. The Manager remains bound to `127.0.0.1:8788`; the backend owns that
fixed target, Funnel HTTPS port 443, and every CLI argument. Browser requests
can submit only the allowlisted `enable`, `disable`, or `verify` operation. They cannot
supply a command, executable, port, hostname, target, or Tailscale argument.

Install, start, and sign in to the official Tailscale client yourself.
TautWeekly never stores auth keys, control-plane tokens, raw CLI output,
tailnet identities, device lists, private IPs, or sensitive paths. A verified
public `.ts.net` hostname is retained only to enforce exact Host/origin
admission. Funnel enablement requires an active Manager password lock. Access
reset, password-lock disable, explicit Exit or stop, adapter revocation, and
uninstall first verify the owned Funnel off. Ordinary Windows, native Linux,
container, macOS, and FreeBSD updates preserve the password verifier, retained
Funnel preference, and fixed route through replacement and rollback.

An exact local Funnel is reported as **Publication pending** until its hostname
resolves through the fixed `1.1.1.1` public resolver to a globally routable IPv4
address and a certificate-validated TLS handshake succeeds. The check discloses
only the intended-public hostname and stores neither the answer nor certificate.
The URL remains copyable while pending; no DNS, Tailscale service, firewall, or
router setting is changed automatically.

Before enabling, the host administrator must ensure the tailnet has MagicDNS,
HTTPS certificates, and a `funnel` `nodeAttrs` policy target for this node.
Tailscale's default `autogroup:member` example does not cover a node whose user
identity was replaced by a tag; separately managed tagged container or
Kubernetes nodes need an explicit tag-targeted attribute. Manager never reads
or edits that policy, and local `Funnel on` is not accepted as proof of public
publication on any platform.

Container/NAS, QNAP/Synology, Unraid, macOS Docker, and FreeBSD Podman use the
same public controller through an opt-in isolated userspace adapter. Set
`TAUTWEEKLY_FUNNEL_ADAPTER=enabled`, preserve the separate root-only provider
state mount, restart with the package tool, and run its fixed interactive login
command. Manager receives no root, Docker/Podman socket, host executable,
provider CLI, auth key, token, or arbitrary target. See the
[remote-access architecture and platform matrix](REMOTE-ACCESS.md).

## Bundled artwork and updates

Bundled email assets are release-owned. An asset-bundle transition (including
the v0.21.4 migration) replaces every shipped persistent filename, even if you
customized it; custom-only filenames and dynamic artwork are preserved.
Ordinary restarts with the same bundle keep later edits. Windows packaged
updates replace shipped assets through their existing verified updater.
See [bundled asset behavior](EMAIL-ASSETS.md) before customizing stock files.

## Tautulli and Plex

| Key | Required | Purpose |
|---|---:|---|
| `TautulliUrl` | Yes | Base URL reachable from the TautWeekly for Plex runtime, such as `http://media.example.test:8181` |
| `ApiKey` | Yes | Tautulli API key; treat as a secret |
| `PlexWebUrl` | Yes | Destination for the newsletter button; defaults to the Plex web app and may point to a custom service such as Seer |
| `PlexButtonLabel` | No | Newsletter button text; missing or blank values safely default to `Open Plex` |
| `PlexServerUrl` | No; recommended | Direct Plex base URL reachable from the TautWeekly runtime for the complete alternate rating set, exact-episode metadata, backgrounds, and selected logos; a separate container must not use its own localhost |
| `PlexToken` | No; recommended | Administrator/server Plex token for direct Plex access and exact-GUID deleted-item recovery; treat as a secret |

### Tautulli 2.19 archives

Tautulli 2.18 and 2.19 are supported. Archived or deleted accounts remain
understandable in Manager configuration but are ineligible for newsletters,
previews, test sends, and Manual Welcome. Delivery rechecks the backend;
cached discovery and a saved fallback email cannot authorize an archived user.
Saved exclusions, fallback addresses, household copies, and library IDs are
preserved for editing and unarchiving.

If Tautulli previously tracked another Plex server, both servers can have a
library with the same section ID. TautWeekly checks the connected Plex server's
identity, the live library type, and Tautulli's library records. A conflicting
ID stays unavailable. After updating, open **Config**, check **Repeat this
Tautulli lookup**, and click **Refresh Tautulli choices**. You can keep your
Tautulli history and saved IDs. Tautulli reports play history by section ID.
When servers reused an ID, an individual historical play can lack the evidence
needed to identify its original server.

Current additions and weekly statistics use active
libraries and exclude archived users. An unavailable saved selection never
broadens to all libraries; when no selected library remains available, the
operation stops. Exact active recipients may still use historical watched
evidence within the saved library policy. Archived history is never enabled
globally. Missing archive fields on older servers mean unarchived.

API requests use `X-Api-Key` headers and refuse redirects. Configure the final
reachable `TautulliUrl`, including any reverse-proxy path, rather than a redirect.
Tautulli 2.19 image-proxy restrictions remain enforced: artwork uses the exact
item identity and can fall back to the same item's Plex image.

TautWeekly for Plex's core activity flow uses Tautulli. Direct Plex access is
optional for that core flow but recommended for full newsletter fidelity.
Tautulli may expose only its currently selected/flattened rating, while direct
Plex lets TautWeekly inspect alternate movie RT critic/audience ratings, the
exact episode's IMDb rating, backgrounds, and selected logos. When Plex has
deleted an item but Tautulli still retains its history GUID, TautWeekly can use
`PlexToken` to ask `https://metadata.provider.plex.tv` for that exact
identifier. This v0.8.3 compatibility path is best-effort, not durable storage:
the provider may return no record or asset after Plex has discarded the library
item. If a response omits provider scores, TautWeekly can use its exact returned
slug to read provider-labelled ratings on `https://watch.plex.tv`; that public
request receives no Plex token. Neither path searches by title or sends
recipient identity or watch-history values. An absolute artwork URL on another
host is also fetched without the Plex token.

Manager Config (or the platform's documented terminal fallback) stores the
private URL/token in `config.json`; container networking is a separate runtime
boundary. The URL must work from the TautWeekly process, not merely from a
desktop browser or the Tautulli container. **Validate, save, and verify** uses
the same discovery path as newsletter generation, sends the token only in the
`X-Plex-Token` header, and tests `/identity` plus authenticated
`/library/sections`. A resolved but unreachable or unauthorized connection is
a verification failure. If no URL/token pair can be resolved, verification
warns and preserves the supported Tautulli-only fallback.

An older configuration may legitimately contain neither direct-Plex key. A
guided migration preserves that file, identifies the omission, and adds the
current fields only after an explicit validated save. It never invents or
returns a Plex token. The Windows runtime may use `PlexOnlineToken` from the
current account's local Plex Media Server installation without copying it into
`config.json`; container/native runtimes may use an explicitly supplied
`PLEX_TOKEN` environment secret. The Manager reports only that a runtime token
is available. It never returns that value to the browser or writes it into a
configuration during normalization. A separately hosted Plex server still
requires a runtime-reachable `PlexServerUrl` and an explicitly supplied token.

### Metadata readiness before acceptance

Connection verification cannot prove that Plex or Tautulli holds current item
metadata. After first setup, after changing a Plex metadata agent or movie
Ratings Source, and after a ratings/artwork recovery update when upstream data
may be stale, complete these steps before PreviewAll or TestEmail:

1. Confirm **Edit → Advanced → Ratings Source** for every included Plex Movie
   library.
2. Run Plex **Manage Library → Refresh All Metadata** for every included movie
   and TV library, and wait for all refreshes to finish.
3. In Tautulli **Library → Media Info**, run the per-library
   **Refresh media info** for each included section and wait for it to finish.
4. In Manager, open **Verify**, generate PreviewAll, and send a controlled
   TestEmail. Use the documented terminal verifier only as a recovery fallback.

Plex documents that a full refresh can take significant time and can update
existing metadata and artwork. Scope it to TautWeekly's included movie/TV
libraries. Tautulli's media-info refresh updates its library table after Plex;
it neither changes the Plex Ratings Source nor replaces Plex's metadata
refresh. Routine TautWeekly updates do not require this full sequence when
current output is already correct.

Posters and hero art can still succeed through Tautulli's image proxy when the
direct Plex URL is unreachable. That does not prove that direct rating,
background, or selected-logo metadata is available. v0.9.5 uses Tautulli's
normal metadata and single-item JSON exporter for provider-labelled ratings;
it requests only metadata level 1, disables media information, and does not
request library/user individual files. Movie Rotten Tomatoes remains preferred
even when flattened metadata selects IMDb; a labelled movie IMDb score is the
final fallback only when no RT value exists. TV release rows prefer IMDb for
the exact episode, then use that exact episode's RT critic or audience value
when IMDb is absent. They do not substitute a selected show, movie, TMDB, or
TVDB score. Both rating field pairs are still parsed because Tautulli can place its
selected provider in either pair. Provider-free numbers, unknown provider
identifiers, out-of-range scores, and unavailable logo resources remain
omitted rather than guessed.

The [Tautulli `get_history` API](https://docs.tautulli.com/api-reference#get_history)
retains descriptive fields such as GUID/rating keys, titles, years, episode
indexes, and play fields. Artwork fields are references, not durable image
bytes. Tautulli's [Exporter Guide](https://docs.tautulli.com/using-tautulli/exporter-guide)
likewise treats exported image resources as a separate explicit export. Once
Plex and Tautulli no longer have the asset, TautWeekly cannot reliably recover
it retroactively.

## Server Reports

Open **Reports** in Manager after saving your Tautulli connection and
[library selection](#global-library-selection) in **Config**. Every package
uses the same view. There is no separate reporting service to install or
schedule to configure.

On a phone, **Reports** stays in the bottom bar. **More** contains Schedule,
Verify and Settings. Within Reports, use **Activity**, **Patterns** and
**History** to jump between sections without losing your filters.

### Explore playback

- Choose 7, 14, 30 or 60 days. Select a library or compare users, then switch
  between **Plays** and **Watch time**. The chart can group activity by media
  type, user or stream type.
- Select a day on the graph or a weekday and hour in **Viewing patterns** to
  see the matching plays. Search and sort **Play history** to find a title
  or compare players and platforms.
- Hover over, focus or tap the circle beside **Duration** in **Play history**
  or **Watch time** in **Play details** to see the percentage watched when
  Tautulli provides it. Watch time measures the time spent on that play.
  A viewer who resumes near the end can finish a title in a short session.
- Select a totals card to rank titles in **Play history** by total plays,
  combined watch time, distinct viewers or Direct Play percentage. This uses
  the matching plays across all pages. Episodes count toward their series.
  Select the same card again to reverse the order. Open a title to see its
  individual plays, then choose **Back to titles** to return to that page.
  Choose **Individual plays** to exit the ranking. Use **Played** to sort
  by date or **Duration** to sort individual plays by length.
- Hover over a **Stream type** slice or focus it with the keyboard to see
  its share. Click, tap or use the keyboard to select the slice and see the
  matching plays in **Play history**. **Unknown** appears in the legend
  only if a matching play has a missing or unrecognized stream type.
- Scroll through **Top users** to see everyone in the filtered rankings.
- **Most watched** includes repeat plays. **Most popular** counts each
  identified viewer once per movie. Episodes roll up to their series.
- Arrows beside ranked movies and shows compare the current 7, 14 or 30
  days with the preceding period of the same length under the same
  filters. An up arrow with a 2 means the title climbed two places.
  **New** marks a title that was absent from the previous ranking.
  The 60-day view uses the whole snapshot, so it has no previous period.
- Hover over, focus or tap a viewer badge to see plays and watch time
  for that movie or show.
- Open a title for available artwork, Rotten Tomatoes scores and reviews
  for movies, or IMDb scores for shows. Manager can fill gaps from Tautulli
  when it verifies the title. A score with an unknown provider appears
  separately. A play still counts if its [artwork or rating is
  missing](TROUBLESHOOTING.md#a-server-reports-title-has-no-poster-or-rating).
- When Tautulli links a resumed play to its earlier segments, Reports counts
  one play and adds up the segments' watch time. Unidentified plays contribute
  to the totals and stay out of the named viewer count.

### Compare TV shows and episodes

In **Most watched TV shows**, expand a series for season totals, then
expand a season for episode numbers, titles and plays. Each episode shows
its own IMDb score when available. The series score stays on the show.

**All libraries** keeps the TV ranking alongside the movie rankings.
Choose a TV library to compare shows in one, two or three columns,
depending on the number of shows and available space. **Expand all**
and **Collapse all** open or close shows and seasons together.

- Select a viewer badge on a show to highlight that person's episodes.
  Select it again to clear the highlight.
- Episode badges appear only when two or more identified viewers watched
  the episode under the current filters. Two plays by the same viewer
  count as one viewer.
- Hover over, focus or tap an episode's total for the number of plays,
  viewers, watch time and completions. A play counts as finished at
  90% or more watched. The completion figure excludes plays without
  progress data. Select the episode title to see the matching plays.

### Follow current sessions

Expand **Now playing** to see the playback position and running time.
While a session is playing, the timer advances once a second between
updates. Manager checks current sessions about every five seconds while
the panel is open and Reports is visible. These checks use the saved
library selection and leave the history snapshot alone.

The timer holds when Tautulli reports a pause or buffering. If someone
skips ahead or rewinds, the next update corrects the position. A session
disappears when Tautulli stops reporting it. Brief delays are normal.

Current sessions enter the totals only when Tautulli records them in
history. Reports can include partial plays, so totals may differ from the
newsletter's [weekly highlights](#weekly-activity-qualification).

### Explore one viewer

Select one named user to replace the movie and TV rankings with that
viewer's activity. **Viewing history** shows their avatar when available,
plus plays and watch time for the last 24 hours, 7 days, 30 days and 60 days.
These totals follow your library filter and always show all four periods.

**Player stats** and **Recently played** follow the selected date range.
Compare play counts and watch time by player, then scroll through the
recent posters. Select a title to inspect that play.

The rest of Reports stays in place and follows the user filter. For example,
search **Play history** for a movie and sort the results to see when that
viewer last played it. Select multiple users to return to comparisons.

### Refresh and clear the snapshot

Manager checks Tautulli for history when you open **Reports** and every
30 seconds while Reports is visible. Automatic checks pause when you
leave Reports or hide the browser tab. After a failed check Manager waits
longer between retries. Use **Refresh** to check immediately. Filtering
and sorting use the local snapshot.

Manager keeps today and the previous 59 calendar days in the Manager
server's time zone. The snapshot covers active libraries in the saved
selection. Changing the saved configuration invalidates the snapshot.
If a refresh fails, check the last successful update time before relying
on the figures. If the snapshot exceeds 25,000 plays or 12 MiB, Manager
rejects the incomplete update. Selecting fewer libraries in **Config** also
changes the scope of your newsletters.

**Clear snapshot** removes Manager's local report data. Tautulli keeps its
history. Use **Refresh** to import that history again. See
[report privacy](SECURITY.md#server-reports) before granting Manager access.

## Persistent deleted-item cache

| Key | Default | Accepted range | Purpose |
|---|---:|---:|---|
| `DeletedItemCacheEnabled` | `true` | Boolean | Enables capture and exact-ID fallback reads |
| `DeletedItemCacheRetentionDays` | `365` | 1-3650 | Expires entries by their last live observation |
| `DeletedItemCacheMaxItems` | `1000` | 1-10000 | Maximum retained entries before oldest-first eviction |
| `DeletedItemCacheMaxBytesMB` | `256` | 16-2048 | Total ceiling for artwork plus primary/backup manifests, with bounded overhead for atomic operations |

The schema-versioned cache records only the exact stable GUID and media type,
title, year, bounded summary, up to eight genres, newsletter rating values,
one poster with byte count and SHA-256 hash, and creation/last-seen timestamps.
It does not record playback metrics, recipient identity, generated newsletter
content, API keys, SMTP settings, or the Plex token. The token is never passed
to the cache and is never forwarded to an external poster host.

Entries are created only when live local metadata and a non-generic poster are
available. Later lookups require the same normalized stable GUID and media
type. Rating keys and titles are not fallback identities, so already-deleted
history with a missing or ambiguous identifier fails closed.

Enabling the setting does not take a whole-library snapshot. The dedicated
cache refresh enumerates every currently production-eligible included user,
loads that user's current `DaysBack` newsletter history from the selected
movie/TV libraries, and captures each unique qualifying live item. It also
uses the common current shared-item preparation performed by the renderer. It
does not crawl unrelated Plex library contents or retain recipient identity or
viewing metrics. Preview, PreviewAll, SendTest, SendTestAll, scheduled delivery,
and confirmed manual delivery can still refresh qualifying entries they select
while the live metadata and usable poster remain available.

Disabling the setting stops cache reads, writes, verification, and cleanup but
does not erase retained entries. Re-enabling it initializes the same private
cache and immediately applies the configured retention, item, and byte limits.

In Manager, enabling the cache or changing cache coverage and choosing
**Validate, save, and verify** starts the dedicated no-email cache refresh.
Cache health shows blue **Running** immediately; this independent operation
does not rerun unrelated discovery, Plex/Tautulli, SMTP, or preview checks.
When it ends, Manager automatically runs and retains the full local cache
verification. A failure or cancellation is shown as **Failed** and does not get
replaced by a stale healthy summary. The manual cache check remains an optional
later storage recheck and never substitutes for coverage. After direct edits to
`config.json`, run the package's `cache-refresh` command to establish coverage.

Cleanup runs at initialization and after writes. Expired entries are removed,
then the newest entries are retained deterministically until the item and total
byte limits are satisfied. `index.json` is replaced atomically on the same
volume and `index.backup.json` holds the previous valid generation. A corrupt
primary recovers from that backup; if neither generation is valid, one corrupt
copy is retained when practical and the cache starts empty. Poster hash failures
remove the damaged entry and rendering continues without it.

Manager Dashboard **Config status** includes a privacy-safe **Deleted-item
cache** row. **Verify → Check deleted-item cache** performs a fixed-content
local write probe and hashes cached artwork. Both surfaces expose only health
states, bounds, and aggregate counts. They never expose paths, titles, GUIDs,
rating keys, hashes, artwork, viewing metrics, recipients, credentials, or
manifest contents. An `unseeded` result means the cache is enabled but no
qualifying live refresh or render has written an entry; it is not evidence of
a cache hit.

When the cache is disabled, **Enable Cache Storage** opens Config and focuses
the setting for you to edit and save.

Existing configurations migrate safely because missing keys use the defaults
without rewriting `config.json`; setup preserves explicit values on
replacement. Windows stores the cache beside the application at
`cache/deleted-items`. Docker/macOS uses `/data/cache/deleted-items`, native
Linux uses `/var/lib/tautweekly/cache/deleted-items`, and FreeBSD uses
`/var/db/tautweekly/cache/deleted-items`.

Set `DeletedItemCacheEnabled` to `false` to stop reads and writes without
deleting data. To purge, stop TautWeekly and remove only the
`cache/deleted-items` directory under the applicable private data root. Backups
that include the cache must remain private. A full uninstall can remove the
entire private data root only after configuration, state, output, cache entries,
and backups are no longer needed.

## Optional custom text card

Open **Config → Custom text card** to put an announcement before the release
counts in welcome and weekly newsletters. Type in **Card body** and use the
toolbar to add bold, italics, color, one of three text sizes, paragraph
alignment, or an emoji. Select text and use the link button or **Ctrl+K**
(**Command+K** on macOS) to give it a destination. Choose an existing link
to edit or remove it. The editor supports undo, redo, clear formatting, and
pasting text with supported formatting.

Search the emoji picker by name, tag such as `:joy:`, or glyph. Matching tags
appear as you type. Select a result to insert it at the cursor. Unicode emoji
stay in the text. The Seerr logo appears first and renders as a local square
image sized to the text. Email includes one inline copy, plain text uses
`Seerr`, and the logo leaves all three local image slots available.

[Try the Custom Text Card in the GUI preview](https://sparkmoxie.github.io/TautWeekly/gui-preview/?demo=custom-card#configuration).

| Key | Default | Accepted range | Purpose |
|---|---:|---:|---|
| `CustomTextCardEnabled` | `false` | Boolean | Places the custom card before the newsletter title/date block; disabling hides it without clearing saved content |
| `CustomTextCardBorderColor` | `#72aef7` | Six-digit hex color | Selects the optional card-border color |
| `CustomTextCardBorderOpacity` | `34` | 0-100 | Sets border opacity; 0 removes the visible border |
| `CustomTextCardTitle` | empty | 0-120 characters | Optional gold uppercase label at the Welcome Aboard title size |
| `CustomTextCardTitleGif` | `none` | `celebrate`, `construction`, `rocket`, `tickets`, `warning`, `alert`, `seerr`, `action`, `birthday`, or `none` | Optional packaged GIF appended to a non-empty rendered title |
| `CustomTextCardSubheading` | empty | 0-200 characters | Optional large white heading |
| `CustomTextCardBody` | empty | Up to 2,000 characters | Literal body for text-only cards and compatibility fallback for formatted cards |
| `CustomTextCardDocument` | unset | Versioned document set by Manager | Optional structured body with text runs, paragraph alignment, named links, and local images |

The layout adapts when you omit either heading. Disabling the card hides it
and keeps all saved values. The title control shows an add-reaction glyph or a
24×24 GIF preview. Select the active GIF again or press Delete or Backspace
while the control has focus to clear it. Email attaches only the selected
allowlisted GIF as `image/gif` and displays it at 18×18 pixels after the
uppercase title. Previews use the same packaged asset. Missing or unsafe
selections leave the title text intact.

The body supports absolute HTTP and HTTPS links. Select a local PNG, JPEG,
or GIF with the image button and enter a short description. A card accepts up
to three distinct images, each up to 128 KiB and 2,048 pixels on either
axis. Image content is stored with the private configuration. The HTML
email references only images used in that message by content ID. The
plain-text alternative spells out link destinations and includes image
descriptions. Generated previews use local assets.

TautWeekly escapes text and builds email markup from the saved formatting.
Existing text-only cards preserve their literal text and line breaks, including
Markdown-like and HTML-looking text. To edit the plain body directly in
`config.json`, omit `CustomTextCardDocument` or set it to `null`.
An enabled card needs text or a valid described image. Empty or
whitespace-only text blocks validation, save, and verification. The
card starts disabled when these keys are absent.

## Pick of the Week

Enable **Config → Pick of the Week** in Manager and select a movie or show by
title, exact Plex rating key, or Plex item link. Eligible season and episode
links resolve to their series. Results show the year, media type, library, and
available poster. Save your pick and generate a local preview.

Add a card heading, an optional personal review, and up to five stars. By
default, **Also show Hot New Release or Trending below my pick** keeps the
automatic feature. When both cards appear, the pick uses its own border color
and opacity. Missing, blank, or invalid colors use gold at the configured
opacity. Existing valid colors, including blue (`#72aef7`), stay in effect
until changed. Set opacity to zero to hide the stacked border. A pick that
appears alone uses the standard gold border, including on a quiet week. Turn off
the checkbox to use the pick as the main feature.

Manager saves these settings under `PickOfTheWeek` in `config.json`.

| Key | Default | Purpose |
|---|---|---|
| `Enabled` | `false` | Shows the pick when its title is available |
| `Selection` | `null` | Saved by Manager after validating the title on the configured Plex server |
| `Heading` | `Pick of the Week` | Card heading, up to 120 characters |
| `Review` | empty | Optional plain text, up to 2,000 characters |
| `Stars` | `0` | Whole stars from 1 to 5, with 0 clearing the rating |
| `ShowAutomatic` | `true` | Keeps the automatic feature below the pick when available |
| `StackedBorderColor` | `#E5A00D` | Six-digit hex color used when both features appear |
| `StackedBorderOpacity` | `34` | Border opacity from 0 to 100 for the stacked layout |

The selected item must still be available in an active library included in
the newsletter at render time. If Plex cannot verify it, the newsletter
continues with its usual feature or fallback. Desktop shows the poster and
an available Plex title logo, or the title in text if Plex cannot supply a
usable logo. Mobile keeps the title in text.

Pick of the Week, Hot New Release, and Featured Trending try the same verified
title's Plex **Banner** first on mobile. If no Banner is usable, they use the
current Plex **Background**. To customize this optional fallback, choose a
different **Background** in Plex, save, and generate a new preview.

The Custom Text Card has its own settings and can be used independently.

## Branding and mail

| Key | Purpose |
|---|---|
| `ServerLabel` | Compact label used in newsletter identity |
| `FooterServerName` | Human-readable server name in the footer |
| `FromName` | Display name for outgoing mail |
| `FromEmail` | SMTP envelope/message sender allowed by the provider |
| `ReplyToEmail` | Reply destination |
| `SmtpHost`, `SmtpPort` | STARTTLS SMTP endpoint; port 587 is the usual default |
| `SmtpEnableSsl` | Enables TLS negotiation |
| `SmtpUseAuthentication` | Whether SMTP credentials are sent |
| `SmtpUsername`, `SmtpPassword` | Provider credential; the password is stored as plain text |
| `SmtpStripPasswordSpaces` | Optional normalization for providers that display grouped app passwords |
| `SmtpAuthenticationMethod` | `Auto` prefers challenge-style `LOGIN`, then `PLAIN`; set an explicit supported method only when required by the provider |
| `SmtpTimeoutSeconds` | Connection and protocol timeout; defaults to 30 seconds |
| `TestEmail` | Controlled recipient for all test modes |

### Provider-neutral SMTP setup

Ask your mail service administrator for the outbound SMTP hostname, STARTTLS
port, authentication requirements, exact username format, SMTP credential, and
authorized sender addresses before opening Manager Config.

1. Set `SmtpHost` to the submission hostname and `SmtpPort` to its documented
   STARTTLS port. Port 587 is common, but the administrator's submission setting
   is authoritative. Port 465 uses implicit TLS and is intentionally rejected.
2. Keep `SmtpEnableSsl=true` for STARTTLS. TautWeekly connects, reads the SMTP
   greeting, sends `EHLO`, requires the advertised `STARTTLS` capability,
   validates the TLS certificate with the operating-system trust store, then
   sends a second `EHLO` over the protected connection.
3. Keep `SmtpUseAuthentication=true` unless the administrator explicitly
   provides a network-restricted relay that accepts this TautWeekly runtime
   without credentials. Enter the username exactly as issued; it may be a full
   address, a short account name, or another service-defined identifier.
4. Store the SMTP password or application-specific credential in
   `SmtpPassword`. Leave `SmtpStripPasswordSpaces=false` unless the credential
   is displayed in grouped blocks whose spaces are presentation separators.
   Leave `SmtpAuthenticationMethod=Auto`; it selects a supported `LOGIN` or
   `PLAIN` exchange advertised by the server. Expert/recovery configuration may
   pin `Login` or `Plain` only when the service administrator requires that
   exact advertised method.
5. Set `FromEmail` to an envelope sender the account is authorized to use.
   `FromName` is display text and `ReplyToEmail` is the reply destination; they
   do not grant sender permission. Set `TestEmail` to one controlled mailbox
   you can inspect.
6. Validate and save in Manager. The SMTP connection check under **Verify**
   checks the greeting, `EHLO`, and certificate-validated STARTTLS when enabled.
   It sends no credentials or mail. The terminal `verify` checks configuration
   and opens a TCP connection for SMTP.
7. Run terminal `send-test USER_ID` to send one message to `TestEmail`, or use
   **Previews** in Manager to send all six variants there. Test sends exercise
   SMTP sign-in when configured, sender permission, and message submission.
   Check the mailbox before enabling or relying on the schedule.

When sign-in is enabled, SMTP waits for a successful `235` response before
sending `MAIL FROM`.

## Content and eligibility

| Key | Default | Purpose |
|---|---:|---|
| `DaysBack` | 7 | Activity and recently-added window |
| `WatchedPercent` | 85 | Movie/episode qualification threshold; definitive `watched_status=1` also qualifies |
| `MaxMovies`, `MaxTv` | 8 | Content-card limits |
| `IncludedLibraryIds` | `[]` | Stable Tautulli section IDs defining the global newsletter scope; empty means all active movie/TV libraries for backward compatibility |
| `ExcludedUserIds` | `[]` | Users omitted by stable Tautulli ID |
| `ExcludedEmails` | `[]` | Email addresses omitted from delivery |
| `UserBccAddresses` | `{}` | Private source-user ID to household copy address arrays; production and Manual Welcome only |
| `UserEmailOverrides` | `{}` | Private map from numeric Tautulli user ID to a fallback address, used only for an active user with no native email |
| `RecentAccessDays` | 7 | New/recent access classification |
| `SendDelaySeconds` | 30 | Pause between real production recipient attempts |
| `TestSendDelaySeconds` | 10 | Pause between controlled Test All messages |

Legacy configuration files may still contain `MinimumEpisodeSeconds`. Current
builds ignore that retired key; a fixed 120-second episode rule no longer
qualifies personal TV or server-wide activity.

Production messages use configured SMTP and one envelope recipient each. The
delays above are the recommended defaults. Existing configurations keep their
explicit values. Avoid running Test All or a manual batch near a scheduled send.

Spacing reduces cadence but cannot override provider quotas, reputation, or
account-protection controls. Authentication failure, a temporary 4xx
provider/service response such as `421`, a batch-wide rejection, a transport
failure, or unknown final-DATA acceptance stops SendAll before another SMTP
connection. A permanent 5xx RCPT rejection with an address/mailbox-specific
enhanced status may continue to later
recipients, but the same configured delay still applies before the next
attempt. Accepted or ambiguously accepted DATA is never retried. After a
provider lock, stop retries and allow a quiet period according to the provider
notice; if it does not clear sooner, wait up to 24 hours before escalating
through the provider's normal account-recovery path.

### Global library selection

Manager Config calls `get_libraries` after the Tautulli URL and API key are
entered and presents active movie and TV libraries for selection. The terminal
fallback accepts rows or ranges such as `1,3-4`, `all`, or Enter to keep the
displayed scope. At least one active movie or TV library is required for a
newly saved selection.

`IncludedLibraryIds` filters Tautulli history and recently-added rows before
any newsletter calculation. Releases, Trending, the hero, Binge Champion, and
personal totals all use this administrator-controlled scope independently of
per-user Plex sharing rules.

### Weekly activity qualification

Weekly history requests use `grouping=1` and `include_activity=0`, so active
sessions are excluded. A movie or episode qualifies when Tautulli reports the
definitive `watched_status=1` (including its credits-aware decision), or when
`percent_complete >= WatchedPercent`. Partial grades `0.25`, `0.5`, and `0.75`
do not qualify by themselves.

Each returned grouped history reference counts as one play. `group_count` is
not multiplied into newsletter totals, so resumed fragments remain one play;
separate qualifying history references, including rewatches, count again and
add their own watch time. Transcode, Direct Stream, and Direct Play use the same
qualification rule.

Personal total watch time is the deliberate exception: it sums all movie and
episode playback in the report window, including partial rows. Personal movie
cards, personal TV cards, Trending, Hot New Release, Top Genre, and Binge
Champion use qualified rows only. Personal TV groups qualified episodes by
show, displays the unique episode count with correct singular/plural copy, and
retains the show-level rating; per-show duration and episode-level rating rows
are omitted.

Movie **TRENDING THIS WEEK** ranks qualified movies by plays, unique viewers,
qualified watch time, then latest activity. The line reads
`Most watched across <server> this week • N play(s)`.

**HOT NEW RELEASE** ranks new movies by qualified plays, unique viewers,
qualified watch time, then added date. Its line reads
`Most-watched new release across <server> this week • N play(s)`. If none has
qualified activity, the newest movie appears with `Freshly added!`. The
full-width **TRENDING THIS WEEK** movie card goes in the footer. Counts above
the date show categories with new additions, such as `1 NEW MOVIE`, separated
by `•` when both appear.

**Binge Champion** considers qualified movie and episode rows and ranks users
by qualified watch time, play count, unique movie/TV-show count, then recency.
Its supporting line places total plays first, for example
`7 plays • 3 movies • 2 TV shows: 5 episodes`, omitting a zero media category.
The episode suffix appears only when more than one episode qualifies and totals
qualified episode plays across every included TV show; it never repeats the
unique TV-show count.

A report window with no new movies is a Trending state. When new TV exists, one
authentic movie-only **TRENDING THIS WEEK** result is used as the hero when
server history supplies it. **RECENT RELEASES / Movies** then contains up to
four different recent movies, and **NEW RELEASES / TV** contains up to four new
series. The line above the date and the email preheader show only the TV
count, such as `1 TV TITLE` or `2 TV TITLES`.

When there is no new TV either, the TV shelf becomes **RECENT RELEASES / TV**
with up to four series whose `added_at` value is strictly newer than one
calendar month before generation.
The shared count and preheader include `1 TRENDING MOVIE` if the hero exists
and the number of recent movies if any appear on the shelf. If neither
qualifies, the count line and count preheader are omitted.
The hero is excluded from the movie shelf. Its complementary footer is **TOP
GENRE THIS WEEK**, so Trending never appears in both hero and footer.

Top Genre is calculated server-wide from qualifying movie activity in the same
report window and included-library scope. Each distinct movie is resolved once;
only Plex's first returned genre is used. Labels are normalized
case-insensitively, including `Science Fiction`, `Sci-fi`, `Sci Fi`, and `SciFi`.
Genres rank by total qualified watch seconds, unique movie count, qualifying
play count, then normalized genre name. The visible result contains only total
watch time and unique movie count. Metadata failures and movies without a genre
are skipped; no usable genre, or a winner without dedicated artwork, uses the
neutral local movie animation and never exposes an individual viewer.

Authentic recipient watch rows are not removed or fabricated. Preview,
PreviewAll, SendTest, SendTestAll, scheduled delivery, and confirmed manual
delivery all use these same computed release and footer values.

Movie and TV personal-stat cards keep their established layout and recipient
platform icon. When provider metadata exists, movie rows retain poster, genres,
and Rotten Tomatoes critic/audience ratings; TV rows retain poster, unique
episode count, and show-level IMDb rating.

Normally revise this scope in Manager Config. Recovery/expert fallbacks are
`15-MANAGE-LIBRARIES.bat` on Windows,
`./tautweekly.sh manage-libraries` on Docker editions, and
`sudo tautweekly manage-libraries` on Linux or FreeBSD. The write path backs up
`config.json` first. The corresponding `list-libraries` command (or
`16-LIST-LIBRARIES.bat`) is read-only. Verification warns about stale IDs and
fails when no configured ID matches an active video library.

### Recipient movie watched markers

A **Watched** mark belongs only to the newsletter recipient. For each included
library scope, TautWeekly pages through Tautulli `get_history` with
`grouping=1`, `include_activity=0`, `media_type=movie`, the exact recipient
`user_id`, and `start`/`length` pages of 1,000. The query deliberately has no
`after` or `before` filter: a movie watched before the weekly report window
still qualifies. Active sessions are excluded regardless of Tautulli's history
table setting.

Every returned row must prove the same recipient ID and movie type and pass
the selected-library predicate. A row qualifies when Tautulli reports the
definitive `watched_status=1` (including its credits-aware watched decision),
or `percent_complete >= WatchedPercent`. Partial Tautulli grades `0.25`,
`0.5`, and `0.75` do not qualify by themselves. Matching uses only a movie's
rating key or metadata GUID, never its title, popularity, server-wide plays, or
another user's state.

This is the most reliable recipient-specific evidence available through the
configured Tautulli connection. The administrator's optional Plex token is used
for metadata/artwork, not as a substitute for a recipient token. A movie marked
watched manually in Plex, or watched before Tautulli began retaining history,
cannot be inferred without a qualifying Tautulli history row. Missing identity
or a failed historical lookup omits the marker; it never guesses. The lookup
is in-memory for that recipient/render and does not add viewing-state files or
identity-bearing diagnostics.

The desktop full-width movie hero uses the unchanged 26×26 shield, inset 7px
from the poster's right edge and raised 5px above its top, with an Outlook VML
group; other clients use a table overlay without CSS positioning. Mobile
heroes and main movie release cards display the original circle PNG at 16×16px
immediately after the title with 8px left spacing
and shared text/icon vertical centering. Only the final title word stays with
its icon; preceding words wrap normally without orphaning the marker.
Footer statistics, including personal movie recaps and compact Trending, have
no watched markers. Both original PNG files remain byte-identical.
Both images have `alt="Watched"` and `title="Watched"`; plain text supplies the
equivalent status. Unwatched movies add neither markup nor a spacer, and TV
titles are unchanged. Preview, PreviewAll, SendTest, SendTestAll, welcome,
scheduled delivery, and confirmed manual delivery use the same recipient
state. Watched semantics are not added to the dynamic inbox preheader.

The consumed API contract was checked against
[Tautulli v2.18.0](https://github.com/Tautulli/Tautulli/releases/tag/v2.18.0).
Its SQL-backed history pagination preserves these parameters and fields.
Synthetic fixtures cover pagination, graded watched status, omitted redundant
section IDs, and the new HTTP error behavior for invalid metadata.

### Household copies (BCC)

Use **Config → Household copies (BCC)** below the user controls. Search for a
source Tautulli user, add that source, and enter each copy address in its own field.
Choose **Save configuration** to apply the assignments. The collapsed card shows
the number of saved source assignments. Multiple sources can use the same inbox;
each source still generates its own personalized message.

Copies share the selected account's exact newsletter and activity. Copy addresses
are hidden from the message; its primary recipient remains visible. **View primary
address** reveals only that selected user's effective native/fallback address, from
the saved configuration, until leaving Config, changing configuration, or logging out.
A source with no primary cannot deliver copies. The separate managed-user delivery
address card can supply a fallback when the native Tautulli address is blank.

The private `UserBccAddresses` object maps nonzero numeric stable Tautulli IDs to
arrays of bare email addresses. For example:

```json
"UserBccAddresses": {
  "42": ["household@example.org", "another@example.org"]
}
```

Use at most 2,000 source assignments and 20 addresses per source, each at most
254 characters. Addresses are trimmed and deduplicated per source; display names,
control characters, malformed addresses, and duplicate normalized IDs are rejected.
Empty lists are removed. Temporarily unavailable users retain their saved assignments
and can be removed from the card. Missing configuration defaults to `{}`.

Production and Manual Welcome send the same personalized newsletter to the user's
primary address and eligible household copy addresses. Excluding a user skips
their newsletter and all copies of it. Saved email exclusions can also remove
individual copy addresses. Copies use the source user's viewing recap and welcome
state. Every test send goes only to `TestEmail`. Saving copies changes addressing
without generating previews, refreshing cache or discovery, or sending mail.

SMTP sends the primary recipient first. A rejected primary prevents copies and DATA.
Recipient-specific copy rejections can leave the primary and other copies accepted;
Manager reports a partial result with separate accepted/rejected copy counts. A
provider-wide failure stops safely. No automatic retry resends an accepted primary.
SMTP acceptance does not guarantee inbox delivery.

### Interactive user exclusions

Manager Config queries Tautulli after `TautulliUrl` and `ApiKey` are entered,
then presents the delivery roster. The terminal fallback accepts rows or ranges
such as `2,4-6`, Enter to keep the current list, or `none` to clear every
exclusion. Unknown IDs already in the configuration are preserved when a new
known-user selection is saved, which avoids dropping an exclusion merely
because a user is temporarily absent from the current Tautulli response.

Roster loading makes two bulk requests: `get_user_names` supplies stable IDs
and display names, while `get_users` supplies delivery details. The results are
merged by ID. TautWeekly for Plex does not call `get_user` once per roster row;
if the detailed bulk request fails, name-only rows remain selectable but are
not marked delivery-eligible in the selector.

The Config checkboxes are exclusions: checked means excluded. A separate
**Managed-user delivery addresses** card appears only for active users whose
Tautulli record has no native email. Its validated email controls update the
private `UserEmailOverrides` object by stable numeric user ID; multiple users
may intentionally share one inbox. Clearing a value removes that assignment,
while assignments for IDs absent from the current discovery remain preserved.
Tautulli's reserved **Local** user ID `0` represents unidentified or
unauthenticated activity, not a managed Plex profile. It is automatically
excluded from newsletter discovery, address-needed counts, personalized
generation, welcome tracking, delivery, and cache recipient coverage. No
manual exclusion is needed, and a saved fallback address cannot enable it.
This rule uses the reserved ID, not the name: a real nonzero user named Local
remains supported. Tautulli's anonymous playback history is not deleted.
`ExcludedUserIds` and `IncludedLibraryIds` accept arrays of quoted ID strings
or unsigned decimal integer IDs. Manager displays and saves valid numeric IDs as
exact strings, including IDs larger than JavaScript's safe integer range. Mixed
string/number arrays retain their scope during unrelated configuration saves.
Malformed numeric forms (fractions, exponents, negatives, or values beyond the
unsigned 64-bit range) and unsupported list members produce a validation error;
correct the stored list in `config.json` before saving. They are never silently
removed. Email exclusion values remain email-address strings.

If a Manager save in v0.27.1 or earlier already cleared numeric exclusions,
updating cannot recover the lost list automatically. Restore the intended IDs
from the timestamped `config.backup.*.json` or reselect the excluded users, then
review the saved policy before production delivery.

Tautulli's legacy `do_notify` notification-agent value does not
grant or revoke TautWeekly delivery; explicit `ExcludedUserIds` and
`ExcludedEmails` remain the administrator-controlled opt-out policy. SendAll
records only fixed aggregate skip counts for inactive/deleted users, missing
email, stable-ID exclusions, and legacy email exclusions. It never stores a
recipient identity in Manager history or reports a zero-recipient run as SMTP
success.

Production eligibility uses one fixed precedence: inactive or deleted account,
`ExcludedUserIds`, native Tautulli email when present (otherwise the mapped
fallback), missing effective address, then `ExcludedEmails` against that
effective address. An override never replaces or reroutes a native email.
`SendAll`, the separately confirmed one-off welcome, and cache coverage use the
same effective recipient. Every personalized mode enforces the saved stable-ID
and effective-address exclusions before generation or SMTP. Preview and every
TestEmail mode may still sample an included user who lacks a production
address, and test delivery remains isolated to the configured `TestEmail`.
Removing a mapping does not alter welcome/history state and returns an
otherwise eligible native-blank user to `missingEmail` until another address
is assigned.

An individual user lookup must identify the exact requested user. If Tautulli
returns its Local fallback or a different user, TautWeekly tries an exact
matching bulk-roster entry and otherwise stops that lookup as unavailable.

Saving an assignment change regenerates previews and, when the deleted-item
cache is enabled, refreshes recipient coverage. Discovery retains only the
numeric ID, display name, role, eligibility, and an address-needed Boolean.
The address map is absent from the sanitized choice cache and all shareable
diagnostics. It remains private data in `config.json` and configuration backups.

**Repeat this Tautulli lookup** and the main header **Refresh** repeat the same
saved-revision, LAN-only lookup and refresh only the Manager's library and user
choices; neither action generates previews or contacts Plex or SMTP. Every
manually confirmed or scheduled SendAll instead makes one bounded, authenticated
`refresh_users_list` request at the start of the shared
production path, then fetches and classifies Tautulli's live roster. A newly
eligible Plex user is therefore included on the next production send unless
explicitly excluded; no Config save or daily Manager poll is required. If
Tautulli cannot confirm the refresh, delivery fails before any SMTP connection
with the fixed `user-roster-refresh-failed` category.

Normally revise exclusions in Manager Config. Recovery/expert fallbacks are
`14-MANAGE-USER-EXCLUSIONS.bat` on Windows,
`./tautweekly.sh exclude-users` on either Docker edition, and
`sudo tautweekly exclude-users` on Linux or FreeBSD. The standalone command
does not change `ExcludedEmails`, `UserEmailOverrides`, SMTP values, or
scheduling. Both exclusion lists affect Preview, PreviewAll, TestEmail,
TestEmail All, scheduled or confirmed SendAll, and the separately confirmed
one-off welcome. Manager operation selectors use the last successfully saved
policy; excluded users remain visible in Config so they can be included and
saved again.

## Scheduling

The Dashboard Schedule card shows **Next run** beneath Installed using the
scheduler's observed next-run timestamp, displayed in your browser's timezone.
Disabled or missing schedules show Not scheduled; unavailable or past evidence
is not presented as an upcoming run. The Schedule page retains the configured
recurring day/time and runtime timezone.

A ready scheduler shows the number of eligible **primary recipients at the last
successful lookup**, with its timestamp. The count respects active/deleted state,
stable-ID exclusions, native-address precedence, fallback addresses, and effective
address exclusions. Household BCC copies are separate; two included source users
sharing one inbox still count as two primary newsletters. Discovery fallback or
incomplete evidence, older caches, and configuration changes can make the count
unknown. Use **Refresh** to look up the current roster. No discovery or email is
triggered by viewing the card, and every production delivery rechecks recipients.

| Key | Purpose |
|---|---|
| `ScheduleDay`, `ScheduleTime` | Local delivery day and 24-hour time |
| `ScheduleEnabled` | Container and native-service scheduler opt-in; defaults to false in examples |
| `ScheduleGraceMinutes` | How long a delayed scheduler poll may still attempt the send |
| `SchedulerPollSeconds` | Container scheduler poll interval |
| `ScheduledTaskName` | Windows Task Scheduler identity |

Windows uses Task Scheduler and the host's local Windows time. Every other
package resolves the platform timezone as an IANA zone and converts UTC through
that zone for each schedule decision. An invalid zone blocks automatic delivery
instead of falling back to UTC.

`schedule-status` reports both the zone/time resolved by its short-lived control
process and the zone/time recorded by the active scheduler heartbeat. After
changing a timezone environment file, restart the native service. After changing
Docker environment configuration, run the package `./tautweekly.sh restart`
command, which recreates the application service so current `.env` values are
applied. Podman and NAS vendor controls must use their equivalent container
recreation flow. Then confirm that `Scheduler TZ` matches `Configured TZ` before
enabling delivery.

## Docker environment

| Variable | Purpose |
|---|---|
| `TZ` | IANA timezone, such as `Etc/UTC` |
| `PUID`, `PGID` | Non-root runtime identity with write access to `data/` |
| `UMASK` | File-creation mask; `077` is the secure default |
| `PREVIEW_BIND` | Compatibility name for the host interface that publishes the authenticated Manager; Mac defaults to `127.0.0.1` |
| `PREVIEW_PORT` | Compatibility name for the host Manager port, normally `8787` |
| `PREVIEW_BASE_URL` | Public/local Manager base URL used for authenticated preview links |
| `MANAGER_ALLOWED_HOSTS` | Comma-separated exact DNS names accepted in addition to IP literals/localhost; no wildcards or ports |
| `MANAGER_SECURE_COOKIES` | Leave `false` for loopback recovery; verified Funnel requests enforce the public HTTPS cookie boundary automatically |

Never paste live values into an issue, pull request, repository file, or public
release archive.

## Native service environment

Native Linux reads root-owned non-secret service values from
`/etc/tautweekly/tautweekly.env`. FreeBSD reads them from
`/usr/local/etc/tautweekly/tautweekly.env`. These files define the timezone,
data path, Manager bind/port, and-on FreeBSD-the OCI image reference. Keep SMTP,
Tautulli, and Plex secrets in the private `config.json`, not in service
environment files.

## Managed-service diagnostic logs

NAS/Docker, macOS Docker, native Linux, and FreeBSD/Podman keep bounded local
Manager and scheduler logs under the private data directory's `logs/` folder.
`manager.log` retains up to three numbered backups; each file is limited to
1 MiB, for a maximum of 4 MiB. The running Manager rotates and reopens its own
file. Console and service-manager diagnostics continue alongside it.

The scheduler chooses `scheduler_YYYYMMDD.log` from its configured local date
on every write, including after midnight during a long session. It retains
four scheduler log files across dates and numbered backups, each limited to
1 MiB, for a maximum of 4 MiB. Oversized older managed-service logs retain
their recent byte tail. Older content is discarded as the limits are reached;
a retained tail may begin partway through a line. A scheduler file-write
failure falls back to console diagnostics without stopping delivery scheduling.

Retention recognizes only these Manager and scheduler filenames and refuses
linked or nonregular log files. Renderer `tautweekly_*.log` files, private
configuration/backups, delivery state, and history keep their existing policies.
Windows Manager uses console diagnostics by default and does not create this
persistent service-log set. These fixed caps add no configuration fields;
container-engine and host journal retention remains controlled by the host.
