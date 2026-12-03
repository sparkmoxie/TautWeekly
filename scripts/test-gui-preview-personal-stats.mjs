import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rendererPath = path.join(root, "docs", "gui-preview", "rich-preview.js");
const source = fs.readFileSync(rendererPath, "utf8");
const customCardSource = fs.readFileSync(path.join(root, "docs", "gui-preview", "custom-card-demo.js"), "utf8");
function loadCustomCardDemo(context) {
  Object.assign(context, { Blob, Event, URL, TextEncoder, URLSearchParams, atob, structuredClone });
  vm.runInContext(customCardSource, context);
}
const inputs = new Map();
const context = vm.createContext({
  window: {},
  document: { getElementById: (name) => inputs.get(name) || null },
});
loadCustomCardDemo(context);
vm.runInContext(source.replace("  window.TautWeeklyPreviewDemo = {", "  window.fixture = { showCard, movies, shows };\n  window.TautWeeklyPreviewDemo = {"), context, { filename: rendererPath });

const preview = context.window.TautWeeklyPreviewDemo;
assert.ok(preview && typeof preview.html === "function", "synthetic preview renderer was not registered");

const occurrences = (value, marker) => value.split(marker).length - 1;
const assertReleaseLine = (html, expected, fixture) => {
  assert.equal(html.match(/display:none;max-height:0;overflow:hidden;opacity:0">([^<]*)<\/div>/)?.[1], expected, `${fixture} inbox preview count drifted`);
  assert.equal(html.match(/(?:class="period"|letter-spacing:\.8px")>([^<]*)<\/div>/)?.[1], expected, `${fixture} visible release count drifted`);
};
const titleSegment = (html, title) => {
  const start = html.indexOf(title);
  assert.notEqual(start, -1, `missing synthetic personal row: ${title}`);
  const next = html.indexOf('class="watched-row"', start);
  return html.slice(start, next === -1 ? html.length : next);
};

const normal = preview.html("demo-normal");
assert.equal(occurrences(normal, 'class="watched-row"'), 23, "normal preview did not render all 12 movie and 11 TV rows");
assert.ok(normal.includes("Uncapped") === false, "production-test labels leaked into the GUI preview");
assert.ok(normal.includes("The Last Comet") && normal.includes("Deep Atlas"), "normal preview lost rows beyond the former four-row cap");
assert.ok(normal.indexOf("MOVIES WATCHED") < normal.indexOf("TV SHOWS WATCHED"), "movie and TV cards are not separate full-width sections in order");
assert.ok(normal.includes('class="stats-media-stack"') && normal.includes('class="stats-summary-grid"'), "normal preview lost the full-width media stack or compact summary row");
assert.ok(normal.includes(".stats-media-card .watched-list{display:grid;grid-template-columns:repeat(2"), "desktop preview does not render two personal titles per row");
assert.ok(normal.includes('class="stats-media-card stats-movie-media-card"') && normal.includes('class="stats-media-card stats-tv-media-card"'), "preview does not distinguish responsive movie and TV cards");
assert.ok(normal.includes(".stats-media-card .watched-list,.stats-summary-grid{grid-template-columns:1fr}"), "mobile preview does not stack movie titles and compact summary cards");
assert.ok(normal.includes(".stats-tv-media-card .watched-list{grid-template-columns:repeat(2"), "mobile preview does not preserve two TV titles per row");
assert.ok(normal.includes("YOU CLOCKED") && normal.includes("total watch time"), "normal preview lost the personal-time eyebrow or renamed label");
assert.ok(normal.includes("51h 18m") && normal.includes("6h 4m watched"), "personal and qualifying Binge Champion durations were incorrectly forced to match");
assert.ok(normal.includes("YOU WON") && normal.includes('metric compact gold'), "winner preview lost its gold Binge Champion treatment");
assert.ok(normal.includes("2 TV shows: 7 episodes"), "winner preview lost the cumulative Binge episode count");
assert.ok(normal.includes("Rotten Tomatoes critic score") && normal.includes("Rotten Tomatoes audience score"), "personal movie rows lost eligible Rotten Tomatoes ratings");
assert.ok(normal.includes('alt="IMDb">8.2') && normal.includes('alt="IMDb">8.0'), "personal TV rows lost eligible IMDb ratings");
assert.ok(normal.includes(".watched-row>img{width:38px;height:56px;object-fit:cover") && !normal.includes(".watched-row img{"), "preview poster sizing can still override nested rating images");
assert.ok(normal.includes(".imdb img{width:28px;height:14px;object-fit:contain}"), "preview IMDb badge lost its production-equivalent dimensions");
assert.ok(!titleSegment(normal, "Signal Nine").includes("personal-ratings"), "unrated movie row received an invented rating");
assert.ok(!titleSegment(normal, "Copper District").includes("personal-ratings"), "unrated TV row received an invented rating");
assert.ok(!normal.includes("Ratings unavailable") && !normal.includes("IMDb unavailable"), "preview rendered an unavailable-rating placeholder");
assert.ok(!/\b\d+h (?:6\d|[7-9]\d)m watched\b/.test(normal), "preview rendered a non-normalized TV watch duration");
assert.ok(normal.includes(".stats-summary-grid{grid-template-columns:1fr}"), "mobile preview does not stack the compact summary cards");

const uneven = preview.html("demo-history");
assert.equal(occurrences(uneven, 'class="watched-row"'), 6, "uneven preview did not render five movie rows and one TV row");
assert.ok(uneven.includes(">5</div><div class=\"stats-heading-label\">MOVIES WATCHED") && uneven.includes(">1</div><div class=\"stats-heading-label\">TV SHOWS WATCHED"), "uneven preview reported the wrong unique-title counts");
assert.ok(uneven.includes("THIS WEEK'S") && !uneven.includes('metric compact gold'), "non-winner preview retained the winner treatment");
assert.ok(uneven.includes("2 TV shows: 7 episodes"), "non-winner preview lost the cumulative Binge episode count");

const quiet = preview.html("demo-quiet");
assert.ok(!quiet.includes('class="stats-summary-grid"') && !quiet.includes("YOU CLOCKED"), "zero-activity preview rendered populated personal summary cards");
assert.ok(!source.match(/https?:\/\//i), "synthetic preview renderer contains an unapproved external URL");
assert.ok(!normal.match(/(?:src|href)="https?:\/\//i), "default preview initiates an external request or enables outbound links");

console.log("[PASS] GUI preview personal stats are uncapped, rated when eligible, responsively paired, and network-local.");


// Current-release feature parity: use the existing synthetic renderer fixture.
assert.equal(occurrences(normal, 'alt="Watched"'), 3, "history fixture lost its hero/title movie markers");
assert.equal(occurrences(preview.html("demo-new"), 'alt="Watched"'), 0, "no-history fixture invented watched movies");
const recap = normal.slice(normal.indexOf('<section class="stats-media-stack">'));
assert.ok(!recap.includes('alt="Watched"'), "watched marks leaked into footer statistics");
assert.ok(normal.includes('width="16" height="16" alt="Watched"') && normal.includes("margin-left:8px"), "title marker no longer matches accepted sizing");
assert.ok(normal.includes('width="26" height="26" alt="Watched"'), "desktop shield size drifted");
assert.ok(normal.includes(".imdb{font-size:12px;font-weight:700}") && normal.includes("font-size:27px;font-weight:800;line-height:1.1"), "current type scale is missing");
assert.ok(normal.includes('class="recipient-platform-icon"') && normal.includes('width="21" height="21"'), "white platform glyph is missing");
preview.setReleaseScenario("tv-only");
const tvOnly = preview.html("demo-normal");
assertReleaseLine(normal, "4 NEW MOVIES &middot; 4 TV TITLES", "GUI mixed week");
assertReleaseLine(tvOnly, "4 TV TITLES", "GUI TV-only week");
assert.ok(tvOnly.includes("TOP GENRE THIS WEEK"), "TV-only release scenario lost the Top Genre footer");
preview.setReleaseScenario("quiet");
assertReleaseLine(preview.html("demo-normal"), "1 TRENDING MOVIE &middot; 4 RECENT MOVIE RELEASES", "GUI quiet week");
const richFixture = context.window.fixture;
const recentMovies = richFixture.movies.splice(1);
assertReleaseLine(preview.html("demo-normal"), "1 TRENDING MOVIE", "GUI Trending-only fallback");
const heroMovies = richFixture.movies.splice(0);
assertReleaseLine(preview.html("demo-normal"), undefined, "GUI no counted fallback");
richFixture.movies.push(...heroMovies);
preview.setReleaseScenario("new");
const fixtureShows = richFixture.shows.splice(0);
assertReleaseLine(preview.html("demo-normal"), "1 NEW MOVIE", "GUI movie-only week");
richFixture.movies.push(...recentMovies);
richFixture.shows.push(...fixtureShows);

for (const episodes of [[], [["S01 EP01", "Episode", null]]]) {
  const card = richFixture.showCard({title:"Fictional fallback", art:"local.jpg", genre:"Drama", imdb:"8.1", episodes});
  assert.ok(card.includes('alt="IMDb">8.1'), "GUI lost show-level IMDb fallback");
  assert.ok(!richFixture.showCard({title:"Unrated", art:"local.jpg", episodes, imdb:null}).includes('alt="IMDb"'), "GUI invented an unavailable rating");
}

const gallerySource = fs.readFileSync(path.join(root, "docs/examples/preview-all-00-INDEX.html"), "utf8");
const galleryScript = gallerySource.match(/<script>([\s\S]*?)<\/script>/)[1];
const galleryContext = vm.createContext({ window: {}, document: { getElementById: () => null } });
loadCustomCardDemo(galleryContext);
vm.runInContext(fs.readFileSync(path.join(root, "docs/examples/pick-feature-samples.js"), "utf8"), galleryContext);
vm.runInContext(galleryScript.slice(0, galleryScript.indexOf("    function nav(){")) +
  "window.gallery = { states, email, statsBlock, heroBlock, tvCard, asset, movies, shows };})();", galleryContext);
const gallery = galleryContext.window.gallery;
const galleryNormal = gallery.email(gallery.states[3]);
assert.ok(galleryNormal.includes('width="26" height="26" alt="Watched"') && galleryNormal.includes('width="16" height="16" alt="Watched"'), "gallery watched markers are stale");
assert.ok(!gallery.statsBlock(gallery.states[3]).includes('alt="Watched"'), "gallery footer contains a watched mark");
assert.ok(gallery.statsBlock(gallery.states[3]).includes("font-size:27px;line-height:1.1;font-weight:800"), "gallery Binge value is stale");
assert.ok(gallery.statsBlock(gallery.states[3]).includes("2 TV shows: 7 episodes"), "gallery winner lost the cumulative Binge episode count");
assert.ok(gallery.statsBlock(gallery.states[2]).includes("2 TV shows: 7 episodes"), "gallery non-winner lost the cumulative Binge episode count");
assert.ok(gallery.tvCard({title:"Fictional fallback",poster:"local.jpg",episodes:[["S01 EP01","Episode",null]],imdb:"8.1"}).includes(">8.1</span>"), "gallery lost show-level IMDb fallback");
assert.ok(gallery.tvCard({title:"Fictional fallback",poster:"local.jpg",episodes:[],imdb:"8.1"}).includes(">8.1</span>"), "gallery lost no-episode IMDb fallback");
assert.equal(gallery.asset("movies.gif"), "../gui-preview/media/movies.gif", "gallery uses remote or stale stock artwork");
assert.ok(!gallerySource.includes("raw.githubusercontent.com"), "gallery still fetches bundled art from a separate source revision");
for (const item of [...gallery.movies, ...gallery.shows]) {
  for (const image of [item.poster, item.logo].filter(Boolean)) {
    assert.match(image, /^\.\.\/gui-preview\/media\/[a-z0-9-]+\.(?:jpg|png)$/);
    assert.ok(fs.existsSync(new URL(image, new URL("../docs/examples/", import.meta.url))), `Missing gallery artwork: ${image}`);
  }
}
const galleryQuiet = gallery.states.find(({ id }) => id === "established-quiet");
const galleryTvOnly = gallery.states.find(({ id }) => id === "tv-only-releases");
assertReleaseLine(galleryNormal, "4 NEW MOVIES • 4 TV TITLES", "gallery mixed week");
assertReleaseLine(gallery.email(galleryTvOnly), "4 TV TITLES", "gallery TV-only week");
assertReleaseLine(gallery.email(galleryQuiet), "1 TRENDING MOVIE • 3 RECENT MOVIE RELEASES", "gallery quiet week");
const galleryRichState = gallery.states.find(({ id }) => id === "custom-text-card-stacked");
const galleryRich = gallery.email(galleryRichState);
const galleryWelcomePosition = galleryRich.indexOf("WELCOME ABOARD");
const galleryCardPosition = galleryRich.indexOf("SERVER NOTES");
const galleryPickPosition = galleryRich.indexOf('class="email-card pick-of-the-week"');
assert.ok(galleryWelcomePosition >= 0 && galleryWelcomePosition < galleryCardPosition &&
  galleryCardPosition < galleryPickPosition, "gallery rich body lost welcome and stacked Pick ordering");
assert.match(galleryRich, /href="https:\/\/seerr\.dev\/"[^>]*><span style="color:#72aef7"><strong>Seerr Requests &amp; Issues/);
assert.match(galleryRich, /href="https:\/\/www\.githubstatus\.com\/"[^>]*><span style="color:#82d5a5"><strong>Status Page/);
gallery.movies.splice(1);
assertReleaseLine(gallery.email(galleryQuiet), "1 TRENDING MOVIE", "gallery Trending-only fallback");
gallery.shows.splice(0);
assertReleaseLine(gallery.email(gallery.states[0]), "1 NEW MOVIE", "gallery movie-only week");
gallery.movies.splice(0);
assertReleaseLine(gallery.email(galleryQuiet), undefined, "gallery no counted fallback");

let clock = Date.now();
class FixtureDate extends Date {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return clock; }
}
const mockContext = vm.createContext({
  window: { location: { href: "https://preview.demo.invalid/TautWeekly/gui-preview/" } },
  URL, Response, Date: FixtureDate, setTimeout: (callback) => { callback(); return 1; },
});
const mockSource = fs.readFileSync(path.join(root, "docs/gui-preview/mock-api.js"), "utf8");
loadCustomCardDemo(mockContext);
vm.runInContext(mockSource, mockContext);
const controls = mockContext.window.TautWeeklyDemoControls;
for (const [scenario, expected] of Object.entries({
  off: { state: "inactive", enabled: false, active: false, supported: true },
  active: { state: "active", enabled: true, active: true, supported: true },
  pending: { state: "starting", enabled: true, active: false, supported: true },
  blocked: { state: "needs-attention", enabled: true, active: false, supported: true },
  "not-configured": { state: "tailscale-required", enabled: false, active: false, supported: true },
  unsupported: { state: "unsupported", enabled: false, active: false, supported: false },
})) {
  controls.setFunnelScenario(scenario);
  const remote = (await (async () => {
    const response = await mockContext.window.fetch("/api/v1/remote-access/tailscale");
    return response.json();
  })());
  for (const [field, value] of Object.entries(expected)) {
    assert.equal(remote[field], value, scenario + " Funnel visual fixture drifted at " + field);
  }
  assert.equal(Boolean(remote.url && remote.url.includes("token")), false, scenario + " Funnel fixture disclosed a token");
}
controls.setProfile("windows");
const expectedVersion = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8").match(/^## \[(\d+\.\d+\.\d+)\]/m)[1];
assert.equal(controls.version, expectedVersion, "GUI preview represents an old release");
const api = async (route, method = "GET", body = {}) => {
  const response = await mockContext.window.fetch(route, { method, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
};
assert.equal((await api("/api/v1/updates/check", "POST")).data.state, "current", "initial demo advertises an outdated upgrade");
controls.offerUpdate();
assert.equal((await api("/api/v1/updates")).data.latestStableVersion, expectedVersion);
assert.equal((await api("/api/v1/updates/install", "POST")).status, 202);
clock += 1000;
assert.equal((await api("/api/v1/updates")).data.applicationVersion, expectedVersion, "simulated upgrade never completes");
for (const name of ["windows", "nas", "mac", "linux", "freebsd"]) {
  controls.setProfile(name);
  assert.equal((await api("/api/v1/capabilities")).data.supportsStartup, name === "windows");
  assert.equal((await api("/api/v1/auth/access")).data.runtimeRequired, name !== "windows");
  controls.offerUpdate();
  assert.equal((await api("/api/v1/updates")).data.installSupported, name === "windows", "demo grants a host-owned updater to the browser");
  assert.equal((await api("/api/v1/remote-access/tailscale", "PUT", { enabled: true })).status, 400,
    "Funnel preview accepted the obsolete boolean/private-Serve operation");
  if (name === "windows") {
    await api("/api/v1/auth/access/password", "POST", { password: "synthetic preview password" });
  }
  const remote = await api("/api/v1/remote-access/tailscale", "PUT", { operation: "enable" });
  assert.equal(remote.data.active, false);
  assert.equal(remote.data.state, "starting", `${name} preview skipped the public-publication pending state`);
  const verified = await api("/api/v1/remote-access/tailscale/verify", "POST");
  assert.equal(verified.data.active, true, `${name} preview Verify did not promote a published Funnel to active`);
  assert.equal(remote.data.url, "https://manager.demo.invalid");
}
assert.equal((await api("/api/v1/updates/install", "POST")).status, 409, "service profile offered browser-owned installation");
assert.equal((await api("https://unrelated.demo.invalid/no-route")).status, 404, "unmatched request escaped the mock boundary");
console.log("[PASS] Current release/package simulations, watched markers, type scale, weekly scenarios, and gallery parity.");

mockContext.window.TautWeeklyPreviewDemo = preview;
context.window.TautWeeklyDemoControls = controls;
const pickField = (name) => `config-PickOfTheWeek${name}`;
const setPickField = (name, value) => inputs.set(pickField(name), value);
const pickSearch = (q) => api("/api/v1/pick/search", "POST", { q });
const pickSelection = (item) => Object.fromEntries(["ratingKey", "serverId", "sectionId", "type", "guid"].map((key) => [key, item[key]]));
const newsletterPick = (html) => html.match(/<section class="panel hero pick-of-the-week"[\s\S]*?<\/section>/)?.[0];
const previewIds = ["demo-welcome", "demo-new", "demo-history", "demo-normal", "demo-quiet", "demo-warnings"];

const editor = (await api("/api/v1/config/editor")).data;
const startPreview = (userId, options = {}) => api("/api/v1/operations", "POST", {
  type: "preview-all", userId, expectedRevision: editor.revision, confirmNoSend: true, ...options,
});
const finishPreview = async () => {
  clock += 1000;
  return (await api("/api/v1/operations/current")).data.current;
};
assert.equal(editor.fields.find(({ name }) => name === "PickOfTheWeekEnabled").value, false);
assert.equal(editor.fields.find(({ name }) => name === "PickOfTheWeekStack").value, true);
assert.equal(editor.fields.find(({ name }) => name === "PickOfTheWeekStackedBorderColor").value, "#E5A00D");
assert.equal(newsletterPick(normal), undefined);
assert.equal((await pickSearch("9007199254740993")).data.items[0]?.ratingKey, "9007199254740993");
assert.equal((await pickSearch("https://other.example.org/library/metadata/1042")).data.items.length, 0);
assert.equal((await pickSearch("https://app.plex.tv/desktop/#!/server/elsewhere/details?ratingKey=1042")).data.items.length, 0);
assert.equal((await pickSearch("https://app.plex.tv/desktop/#!/server/fictional-plex-server/details?key=%2Flibrary%2Fmetadata%2F3110")).data.items[0]?.type, "show");

const [movie] = (await pickSearch("the odyssey")).data.items;
const [show] = (await pickSearch("house of the dragon")).data.items;
const savePick = (selection) => api("/api/v1/config", "PUT", { values: { PickOfTheWeekEnabled: true, PickOfTheWeekSelection: selection } });
const missingPick = await api("/api/v1/config", "PUT", { values: { PickOfTheWeekEnabled: true } });
assert.equal(missingPick.status, 400);
assert.equal(missingPick.data.error.fields.PickOfTheWeekSelection, "Choose a Plex title from the search results.");
assert.equal((await savePick({ ...pickSelection(movie), serverId: "wrong-server" })).status, 400);
assert.ok((await savePick(pickSelection(movie))).data.postSave.generatePreviews);
assert.equal((await api("/api/v1/pick/selection")).data.item.ratingKey, movie.ratingKey);

setPickField("Enabled", { checked: true });
setPickField("Stack", { checked: true });
setPickField("Heading", { value: "Viewer’s pick" });
setPickField("Selection", { value: JSON.stringify(pickSelection(movie)) });
setPickField("Review", { value: "Keep this <plain>.\nAnother line." });
setPickField("Stars", { value: "4" });
assert.ok(!newsletterPick(preview.html("demo-new")).includes('alt="Watched"'));

for (const userId of ["0", "41005", "41018", "81001"]) {
  assert.equal((await startPreview(userId)).status, 400, `refused preview user ${userId} was accepted`);
}
assert.equal((await startPreview("41001", { expectedRevision: "outdated" })).status, 409);
assert.equal((await startPreview("41001", { confirmNoSend: false })).status, 400);
assert.equal((await startPreview("41001")).status, 202);
assert.equal((await startPreview("41002")).status, 409);
assert.equal(controls.previewViewer(), null, "pending generation replaced the completed preview recipient");
const firstPreview = await finishPreview();
assert.equal(firstPreview.state, "succeeded");
assert.equal(firstPreview.generatedPreviewIds.length, 7);
assert.ok(preview.html("demo-index").includes("Generated for Morgan Vale."));
for (const id of previewIds) {
  const generated = preview.html(id);
  assert.ok(generated.includes("Hey Morgan Vale,"), `${id} ignored the generated recipient`);
  assert.ok(newsletterPick(generated)?.includes('alt="Watched"'), `${id} ignored the selected recipient's completed movie`);
}

let html = preview.html("demo-normal");
let pick = newsletterPick(html);
assert.ok(pick?.includes('border-color:rgba(229,160,13,0.34)'));
assert.ok(pick.includes("VIEWER’S PICK") && pick.includes("Keep this &lt;plain&gt;.<br>Another line."));
assert.match(html, /<div class="feature-caption"><img src="media\/pick-clapper\.gif" alt=""><span class="hero-kicker">VIEWER’S PICK<\/span><\/div><section class="panel hero pick-of-the-week"/);
assert.ok(!pick.includes('class="feature-caption"'), "mobile pick caption must be outside the card");
assert.ok(pick.includes('border-top-color:rgba(229,160,13,0.34)'));
assert.ok(pick.includes("Rotten Tomatoes critic score") && pick.includes("Rotten Tomatoes audience score"));
assert.equal(occurrences(pick, 'src="media/pick-star.gif"'), 4);
assert.equal(occurrences(pick, "☆"), 1);
assert.ok(pick.includes('aria-label="Personal rating, 4 out of 5 stars"'));
assert.ok(pick.includes("recipient-watched-title-tail") && pick.includes("recipient-watched-desktop-badge"));
assert.ok(html.includes('<section class="panel hero" style="border-color:#e5a00d">'));
assert.ok(preview.html("demo-welcome").includes('<section class="panel hero" style="border-color:#2b2b2b">'));

const cancelledPreview = await startPreview("41002");
await api(`/api/v1/operations/${cancelledPreview.data.id}/cancel`, "POST");
assert.equal((await finishPreview()).state, "cancelled");
assert.equal(controls.previewViewer().name, "Morgan Vale", "cancelled generation replaced the completed previews");
assert.equal((await startPreview("41002")).status, 202);
assert.equal((await finishPreview()).state, "succeeded");
assert.ok(preview.html("demo-index").includes("Generated for Avery Stone."));
for (const id of previewIds) {
  const generated = preview.html(id);
  assert.ok(generated.includes("Hey Avery Stone,"), `${id} retained the previous recipient`);
  assert.ok(!newsletterPick(generated)?.includes('alt="Watched"'), `${id} transferred the previous recipient's watched evidence`);
}
for (const value of ["", "bad-color"]) {
  setPickField("StackedBorderColor", { value });
  pick = newsletterPick(preview.html("demo-normal"));
  assert.ok(pick.includes("border-color:rgba(229,160,13,0.34)") && pick.includes("border-top-color:rgba(229,160,13,0.34)"));
}
setPickField("StackedBorderColor", { value: "#72aef7" });
pick = newsletterPick(preview.html("demo-normal"));
assert.ok(pick.includes("border-color:rgba(114,174,247,0.34)") && pick.includes("border-top-color:rgba(114,174,247,0.34)"));
setPickField("StackedBorderColor", { value: "#bfa1fb" });
setPickField("StackedBorderOpacity", { value: "61" });
pick = newsletterPick(preview.html("demo-normal"));
assert.ok(pick.includes("border-color:rgba(191,161,251,0.61)") && pick.includes("border-top-color:rgba(191,161,251,0.61)"));
setPickField("StackedBorderOpacity", { value: "0" });
pick = newsletterPick(preview.html("demo-normal"));
assert.ok(pick.includes("border-color:transparent") && pick.includes("border-top-color:transparent"));
setPickField("Stack", { checked: false });
html = preview.html("demo-normal");
assert.ok(newsletterPick(html).includes("border-color:#e5a00d") && !html.includes('<section class="panel hero"'));
assert.ok(newsletterPick(html).includes("border-top-color:#e5a00d"));
setPickField("Stack", { checked: true });
preview.setReleaseScenario("empty");
html = preview.html("demo-normal");
assert.ok(newsletterPick(html).includes("border-color:#e5a00d") && !html.includes('<section class="panel hero"'));

preview.setReleaseScenario("new");
setPickField("Selection", { value: JSON.stringify(pickSelection(show)) });
setPickField("Stars", { value: "0" });
setPickField("Review", { value: "" });
pick = newsletterPick(preview.html("demo-normal"));
assert.ok(pick.includes('alt="IMDb">8.3') && !pick.includes("title-logo") && !pick.includes("pick-reading"));
const showFixture = preview.picks.find(({ ratingKey }) => ratingKey === show.ratingKey);
const showArtwork = showFixture.art;
showFixture.art = "";
pick = newsletterPick(preview.html("demo-normal"));
assert.ok(pick.includes("House of the Dragon") && !pick.includes('class="hero-poster"'), "artless fixture lost the title fallback");
showFixture.art = showArtwork;
controls.setPickAvailability(false);
html = preview.html("demo-normal");
assert.equal(newsletterPick(html), undefined);
assert.ok(html.includes('<section class="panel hero"'));
assert.equal((await api("/api/v1/pick/selection")).data.item, null);
const clearedEnabledPick = await savePick(null);
assert.equal(clearedEnabledPick.status, 400);
assert.equal(clearedEnabledPick.data.error.fields.PickOfTheWeekSelection, "Choose a Plex title from the search results.");
const clearedDisabledPick = await api("/api/v1/config", "PUT", { values: { PickOfTheWeekEnabled: false, PickOfTheWeekSelection: null } });
assert.equal(clearedDisabledPick.status, 200);
assert.equal(clearedDisabledPick.data.editor.fields.find(({ name }) => name === "PickOfTheWeekSelection").value, null);

const pickBorderColor = "PickOfTheWeekStackedBorderColor";
for (const [submitted, expected] of [["#72aef7", "#72aef7"], ["#bfa1fb", "#bfa1fb"], [" ", "#E5A00D"]]) {
  const response = await api("/api/v1/config", "PUT", { values: { [pickBorderColor]: submitted } });
  assert.equal(response.status, 200);
  assert.equal((await api("/api/v1/config/editor")).data.fields.find(({ name }) => name === pickBorderColor).value, expected);
}

console.log("[PASS] GUI demo lookup, exact identity, saved and cleared picks, layered and solo borders, per-viewer watched marks, both rating providers, and unavailable fallback.");

const customCardFixture = context.window.TautWeeklyCustomCardDemo;
const setCardField = (name, value) => inputs.set(`config-CustomTextCard${name}`, value);
setCardField("Enabled", { checked: true });
setCardField("Body", { value: customCardFixture.plainBody });
setCardField("Document", { value: JSON.stringify(customCardFixture.sample()) });
setCardField("TitleGif", { value: "tickets" });
for (const id of previewIds) {
  const html = preview.html(id);
  const renderedCard = html.match(/<section class="panel custom-text-card"[\s\S]*?<\/section>/)?.[0];
  assert.ok(renderedCard && html.indexOf(renderedCard) < html.indexOf('<div class="release-meta">'), `${id} lost the top card`);
  assert.equal(occurrences(renderedCard, 'align="center"'), 2);
  assert.match(renderedCard, /<em>Having trouble connecting\?<\/em>/);
  assert.match(renderedCard, /href="https:\/\/seerr\.dev\/"[^>]*><span style="color:#72aef7"><strong>Seerr Requests &amp; Issues/);
  assert.match(renderedCard, /href="https:\/\/www\.githubstatus\.com\/"[^>]*><span style="color:#82d5a5"><strong>Status Page/);
  assert.match(renderedCard, /class="demo-card-emoji" src="media\/seerr-emoji\.png" alt="Seerr" width="13" height="13" style="display:inline-block;width:13px;height:13px;vertical-align:-2px;border:0"/);
  assert.ok(renderedCard.includes('src="media/tickets.gif" width="18" height="18"'));
}
const groupedLink = customCardFixture.renderBody({ version: 1, paragraphs: [{ align: "right", runs: [
  { text: "Alpha  ", bold: true },
  { text: " Beta", href: "https://seerr.dev/", italic: true, color: "#82d5a5", size: "lg" },
  { text: " and gamma\n", href: "https://seerr.dev/", bold: true, size: "sm" },
] }] }, "");
assert.equal(occurrences(groupedLink, '<a href="https://seerr.dev/"'), 1);
assert.match(groupedLink, /align="right"[^>]*white-space:pre-wrap/);
assert.match(groupedLink, /<strong>Alpha&#160;&#160;<\/strong><a /);
assert.match(groupedLink, /<span style="font-size:16px;color:#82d5a5"><em> Beta<\/em><\/span><span style="font-size:11px"><strong> and gamma<br><\/strong><\/span><\/a><br>/);
const seerr = { emoji: "seerr" };
const sizedEmoji = customCardFixture.renderBody({ version: 1, paragraphs: [
  { runs: [{ text: "Earlier line\n😡 ", size: "sm" }, { text: "  ", size: "md" }, seerr, seerr, { text: " ☹️", size: "lg" }] },
  { runs: [{ text: "Earlier line\n ", size: "sm" }, seerr, { text: " 🙂\nLater line", size: "lg" }] },
  { runs: [{ text: "Earlier line", size: "lg" }, { image: "a".repeat(64), alt: "Local image" }, seerr, { text: "\nLater line", size: "lg" }] },
] }, "");
const emojiDimensions = [...sizedEmoji.matchAll(/class="demo-card-emoji"[^>]*width="(\d+)" height="\1" style="display:inline-block;width:\1px;height:\1px;vertical-align:-2px;border:0"/g)]
  .map((match) => Number(match[1]));
assert.deepEqual(emojiDimensions, [11, 11, 16, 13]);
assert.match(sizedEmoji, /Earlier line<br>😡/);
assert.match(sizedEmoji, /☹️/);
assert.match(sizedEmoji, /\[Image: Local image\]/);
for (const id of ["seerr", "action", "birthday"]) {
  setCardField("TitleGif", { value: id });
  const rendered = preview.html("demo-normal");
  assert.equal(occurrences(rendered, 'class="custom-title-gif"'), 1);
  assert.ok(rendered.includes(`class="custom-title-gif" src="media/custom-title-${id}.gif" width="18" height="18" alt=""`));
}
setCardField("Title", { value: "   " });
assert.doesNotMatch(preview.html("demo-normal"), /class="custom-title-gif"/);
setCardField("Title", { value: "Custom title" });
for (const id of ["none", "../custom-title-action.gif", "https://example.test/custom-title-action.gif"]) {
  setCardField("TitleGif", { value: id });
  assert.doesNotMatch(preview.html("demo-normal"), /class="custom-title-gif"/);
}
setCardField("TitleGif", { value: "birthday" });
const unchangedSignature = preview.signature();
const editedDocument = customCardFixture.sample();
editedDocument.paragraphs[0].runs = [
  { text: "<script>literal</script>", href: "javascript:blocked", color: "red;background:url(https://external.demo.invalid)" },
  { text: " 🔧", size: "lg", href: "https://user@external.demo.invalid/" },
  { image: "a".repeat(64), alt: "Local <image>" },
];
setCardField("Document", { value: JSON.stringify(editedDocument) });
assert.notEqual(preview.signature(), unchangedSignature, "unsaved formatting did not invalidate the preview");
const editedCard = preview.html("demo-normal").match(/<section class="panel custom-text-card"[\s\S]*?<\/section>/)[0];
assert.match(editedCard, /&lt;script&gt;literal&lt;\/script&gt;/);
assert.match(editedCard, /font-size:16px[^>]*> 🔧/);
assert.match(editedCard, /Local &lt;image&gt;/);
assert.doesNotMatch(editedCard, /href="javascript:|external\.demo|src="data:/);

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGxkAAAAASUVORK5CYII=", "base64");
const hashImage = (bytes) => createHash("sha256").update(bytes).digest("hex");
const imageId = hashImage(png);
const raster = { type: "image/png", data: png.toString("base64") };
let decoded = 0;
let refreshed = 0;
context.window.sha256 = hashImage;
context.window.createImageBitmap = async (blob) => {
  decoded += 1;
  if (blob.size !== png.length) throw new Error("Browser rejected corrupt raster bytes.");
  return { width: 1, height: 1, close() {} };
};
context.window.dispatchEvent = (event) => { if (event.type === "demo-card-images-ready") refreshed += 1; };
const rasterCard = {
  version: 1, paragraphs: [{ runs: [{ image: imageId, alt: 'Square "one"' }, { image: imageId, alt: "Square two" }] }],
  images: { [imageId]: raster },
};
setCardField("Document", { value: JSON.stringify(rasterCard) });
const pendingSignature = preview.signature();
assert.doesNotMatch(pendingSignature, /iVBOR/);
await new Promise(setImmediate);
assert.notEqual(preview.signature(), pendingSignature);
assert.equal(decoded, 1);
assert.equal(refreshed, 1);
const previewRaster = preview.html("demo-normal");
const imageSource = previewRaster.match(/src="(blob:[^"]+)" alt="Square &quot;one&quot;" width="1"/)?.[1];
assert.ok(imageSource);
assert.equal(occurrences(previewRaster, imageSource), 2);
assert.ok(preview.html("demo-welcome").includes(imageSource));
assert.deepEqual(Buffer.from(await (await fetch(imageSource)).arrayBuffer()), png);
rasterCard.images[imageId] = { ...raster, type: "image/gif" };
setCardField("Document", { value: JSON.stringify(rasterCard) });
assert.match(preview.html("demo-normal"), /\[Image: Square &quot;one&quot;\]/);
await assert.rejects(fetch(imageSource), "inactive raster object URL was not revoked");
await new Promise(setImmediate);
assert.equal(decoded, 1, "mismatched media was passed to the raster decoder");
const truncatedPNG = png.subarray(0, 24);
const truncatedId = hashImage(truncatedPNG);
rasterCard.paragraphs[0].runs = [{ image: truncatedId, alt: "Corrupt image" }];
rasterCard.images = { [truncatedId]: { ...raster, data: truncatedPNG.toString("base64") } };
setCardField("Document", { value: JSON.stringify(rasterCard) });
assert.match(preview.html("demo-normal"), /\[Image: Corrupt image\]/);
await new Promise(setImmediate);
assert.equal(decoded, 2);
assert.equal(refreshed, 1, "a failed decode refreshed the iframe");
assert.doesNotMatch(preview.html("demo-normal"), /src="blob:|src="data:/);

setCardField("Document", { value: "null" });
setCardField("Body", { value: "  **Literal**\n<&>\n" });
assert.ok(preview.html("demo-normal").includes('  **Literal**<br>&lt;&amp;&gt;<br>'));
setCardField("Enabled", { checked: false });
assert.ok(!preview.html("demo-normal").includes('class="panel custom-text-card"'));

const query = "?demo=custom-card";
const richMock = vm.createContext({
  window: { location: { href: `https://preview.demo.invalid/TautWeekly/gui-preview/${query}#configuration`, search: query } },
  Response,
});
loadCustomCardDemo(richMock);
vm.runInContext(mockSource, richMock);
const readRichMock = async () => (await richMock.window.fetch("/api/v1/config/editor")).json();
const richFields = Object.fromEntries((await readRichMock()).fields.map(({ name, value }) => [name, value]));
assert.equal(richFields.CustomTextCardDocument.version, 1);
assert.equal(richFields.CustomTextCardDocument.paragraphs.length, 2);
assert.equal(richFields.CustomTextCardBody, customCardFixture.plainBody);
assert.equal(richFields.CustomTextCardTitleGif, "tickets");
for (const id of ["seerr", "action", "birthday", "none"]) {
  const response = await richMock.window.fetch("/api/v1/config", { method: "PUT", body: JSON.stringify({
    values: { CustomTextCardTitleGif: id },
  }) });
  assert.equal(response.status, 200);
  assert.equal((await readRichMock()).fields.find(({ name }) => name === "CustomTextCardTitleGif").value, id);
}
const cleared = await richMock.window.fetch("/api/v1/config", { method: "PUT", body: JSON.stringify({
  values: { CustomTextCardDocument: null, CustomTextCardBody: "Legacy-style text" },
}) });
assert.equal(cleared.status, 200);
assert.equal((await readRichMock()).fields.find(({ name }) => name === "CustomTextCardDocument").value, null);

console.log("[PASS] Editable rich-card fixture, all six newsletter states, literal fallback, safe links, verified local image source lifecycle, and gallery placement.");
