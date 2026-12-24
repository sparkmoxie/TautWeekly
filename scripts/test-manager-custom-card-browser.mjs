#!/usr/bin/env node
// Usage: node scripts/test-manager-custom-card-browser.mjs PLAYWRIGHT_MODULE CHROMIUM_EXECUTABLE

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [playwrightModule, browserExecutable] = process.argv.slice(2);
assert.ok(playwrightModule && browserExecutable, "Provide a Playwright module and Chromium executable.");
const { chromium } = await import(pathToFileURL(path.resolve(playwrightModule)));
const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manager = path.join(repository, "manager/internal/manager/web");
const demo = path.join(repository, "docs/gui-preview");
const demoFiles = ["custom-card-demo.js", "mock-api.js", "rich-preview.js"];
const resourceTypes = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".jpg": "image/jpeg",
  ".js": "application/javascript; charset=utf-8",
  ".png": "image/png",
};
const managerPolicy = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const previewPolicy = "sandbox allow-same-origin; default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-ancestors 'self'";
const appScript = '<script src="/app.js" defer></script>';
const canonicalHTML = readFileSync(path.join(manager, "index.html"), "utf8");
assert.equal(canonicalHTML.split(appScript).length, 2, "The canonical app script could not be located.");
const html = canonicalHTML.replace(appScript,
  [...demoFiles, "capture-config-save.js", "app.js"].map((name) => '<script src="/' + name + '" defer></script>').join("\n  "));
const recorder = `window.savedConfigRequests = [];
window.reportRequests = [];
window.reportPolicyViolations = [];
document.addEventListener("securitypolicyviolation", event => window.reportPolicyViolations.push(event.violatedDirective));
const mockFetch = window.fetch;
window.fetch = (input, options) => {
  if (input === "/api/v1/config" && options?.method === "PUT") {
    window.savedConfigRequests.push(JSON.parse(options.body));
  }
  if (typeof input === "string" && input.startsWith("/api/v1/reports")) {
    const { auto, ids } = JSON.parse(options?.body || "{}");
    window.reportRequests.push({ path: input, auto, ids });
    // A partial media response should leave the title available for retry
    // on the next refresh, without a loop in the same refresh cycle.
    if (input.endsWith("/media") && window.reportRequests.filter(r => r.path.endsWith("/refresh")).length === 1) {
      return mockFetch(input, options).then(async response => {
        const { items } = await response.json();
        return Response.json({ items: items.filter(item => item.id !== "11:1042") });
      });
    }
  }
  return mockFetch(input, options);
};`;

const server = createServer((request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname;
  response.setHeader("Content-Security-Policy", managerPolicy);
  if (pathname === "/") {
    response.setHeader("Content-Type", resourceTypes[".html"]);
    response.end(html);
    return;
  }
  if (pathname === "/capture-config-save.js") {
    response.setHeader("Content-Type", resourceTypes[".js"]);
    response.end(recorder);
    return;
  }
  if (pathname.startsWith("/preview/")) {
    response.setHeader("Content-Security-Policy", previewPolicy);
    response.setHeader("Content-Type", resourceTypes[".html"]);
    response.end("<!doctype html><title>Preview fixture</title>");
    return;
  }
  const relative = pathname.slice(1);
  if (/^(?:media\/)?[a-z0-9._-]+$/i.test(relative)) {
    const demoPoster = /^media\/[a-z0-9-]+\.jpg$/.test(relative);
    const source = path.join(demoFiles.includes(relative) || demoPoster ? demo : manager, relative);
    if (existsSync(source)) {
      response.setHeader("Content-Type", resourceTypes[path.extname(source)] || "application/octet-stream");
      response.end(readFileSync(source));
      return;
    }
  }
  response.writeHead(404).end();
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = "http://127.0.0.1:" + server.address().port + "/?demo=custom-card";

async function testReports(browser) {
  const page = await browser.newPage({ viewport: {width: 1440, height: 980}, hasTouch: true });
  page.setDefaultTimeout(8000);
  const failures = [];
  page.on("pageerror", error => failures.push(error.message));
  page.on("console", msg => {
    if (msg.type() !== "error") return;
    // Playwright's virtual clock injects a script in every frame. The separate
    // email preview deliberately blocks that injection, including in this test.
    const sandbox = new URL("/preview/demo-index", url).href;
    if (msg.text() === "Blocked script execution in '" + sandbox + "' because the document's frame is sandboxed and the 'allow-scripts' permission is not set.") return;
    failures.push(msg.text());
  });
  await page.route("**/*", route => {
    const target = new URL(route.request().url());
    if (target.origin === new URL(url).origin) return route.continue();
    failures.push("External request: " + target.origin);
    return route.abort();
  });
  const panel = page.locator("#view-reports");
  const report = selector => panel.locator(selector);
  const open = page.locator('[data-view="reports"]');
  const dashboard = page.locator('[data-view="dashboard"]');
  const refreshes = () => page.evaluate(() => window.reportRequests.filter(entry => entry.path.endsWith("/refresh")).map(entry => entry.auto));
  const artAttempts = () => page.evaluate(() => window.reportRequests.filter(entry => entry.ids?.includes("11:1042")).length);
  const film = report('#leader0 [data-media="11:1042"]');
  const count = async () => Number((await report("#count").textContent()).replaceAll(",", ""));
  const ready = () => report("#refreshSnapshot[aria-busy=false]").waitFor();
  try {
    await page.clock.install({time: new Date("2026-12-22T21:00:00Z")});
    await page.goto(new URL("/", url).href);
    await open.waitFor();
    assert.deepEqual(await page.evaluate(() => window.reportRequests), [], "Dashboard contacted Reports");
    await open.click();
    await ready();
    assert.deepEqual(await refreshes(), [false]);
    assert.equal(await report("#autoStatus").count(), 0);
    assert.doesNotMatch(await report(".syncRow").textContent(), /Auto\s*30s/i);
    await report("#leader0 img.art").first().waitFor();
    assert.equal(await film.locator("img.art").count(), 0);
    const initial = await count();
    assert.ok(initial > 50);
    assert.equal(await report("#heatmap .box").count(), 168);
    await report("#nowToggle").click();
    assert.equal(await report("#sessionList .listening").count(), 2);
    assert.deepEqual(await report(".sessionStats span").allTextContents(), [
      "Direct Play", "Original 1080p HEVC", "Bandwidth 10.7 Mbps",
      "Transcode (throttled)", "4 Mbps 720p H.264", "Bandwidth 4.3 Mbps",
    ]);
    assert.equal(await count(), initial, "live sessions contributed to play history");
    assert.equal(await artAttempts(), 1);
    const ranks = report("#ranking .rank[data-user]");
    assert.ok(await ranks.count() > 5);
    assert.ok(await report("#ranking").evaluate(el => el.scrollHeight > el.clientHeight && el.children[4].offsetHeight > 0 &&
      el.children[4].getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1 &&
      el.children[5].getBoundingClientRect().top >= el.getBoundingClientRect().bottom));
    await ranks.last().focus();
    const scroll = await report("#ranking").evaluate(el => el.scrollTop);
    assert.ok(scroll > 0, "the last ranked user must be reachable");
    await page.clock.fastForward(16000);
    assert.equal(await report("#sessionList .listening").count(), 1, "finished stream remained visible");
    assert.equal(await count(), initial, "polling live activity imported history");
    await report("#refreshSnapshot").click();
    await ready();
    assert.deepEqual(await refreshes(), [false, false]);
    assert.equal(await count(), initial + 1, "one completed stream should enter history once");
    assert.equal(await report("#sessionList .listening").count(), 1);
    assert.ok(await report("#metrics .updateNote").first().evaluate(el => el.getAnimations().length > 0),
      "a changed play total should animate");
    assert.equal(await report("#ranking").evaluate(el => el.scrollTop), scroll);
    await film.locator("img.art").waitFor();
    assert.equal(await artAttempts(), 2);
    const oldTotal = await report("#metrics .stat strong").first().elementHandle();
    const progress = async () => Number(await report("#sessionList time").getAttribute("data-seconds"));
    const before = await progress();
    const start = await page.evaluate(() => performance.now());
    for (let tick = 1; tick <= 2; tick++) {
      await page.clock.fastForward(31000);
      await ready();
      assert.deepEqual(await refreshes(), [false, false, ...Array(tick).fill(true)]);
    }
    const elapsed = await page.evaluate(t => (performance.now()-t)/1000, start);
    assert.ok(Math.abs((await progress()) - before - elapsed) <= 1, "playback position should follow elapsed time");
    assert.equal(await count(), initial + 1);
    assert.ok(await oldTotal.evaluate(el => el.isConnected), "unchanged history rebuilt the chart");
    assert.equal(await artAttempts(), 2, "successful posters should not be requested on each tick");
    await report("#nowToggle").click();

    await film.locator(".art").evaluate(img => img.decode());
    assert.equal(await film.locator(".rating").count(), 2);
    assert.equal(await report('#leader0 [data-media="13:9007199254740993"] .rating').count(), 0);
    assert.match(await report("#leader2 .tvScore .rating").first().getAttribute("aria-label"), /IMDb/);
    await film.click();
    await report("#rows .titlebtn").first().click();
    assert.match(await report("#criticReviews blockquote").textContent(), /Sample critic/);
    await report("#closePlay").click();
    await report('[data-clear="history"]').click();
    await testSeriesInsights(page, panel);
    await testTitleSorting(panel);
    await testReportViewer(panel);
    await testReportChart(page, panel);
    await report("#userBtn").click();
    assert.equal(await report('#choices [data-profile="0"] svg').count(), 1);
    assert.equal(await report('#choices [data-profile="0"] img').count(), 0);
    for (const name of ["Morgan Vale", "Avery Stone"]) await report("#choices").getByRole("checkbox", { name }).check();
    await report("#done").click();
    assert.equal(await report("#group").inputValue(), "users");
    assert.ok(await count() < initial);
    await report('#applied [data-clear="reset"]').click();
    await report('#range [data-value="60"]').click();
    assert.ok(await count() > initial + 1);
    await report('#metric [data-value="time"]').click();
    await report("#lib").selectOption("Cinema");
    await report("#q").fill("The Odyssey");
    assert.ok(await count() > 0);
    assert.ok((await report("#rows .titlebtn").allTextContents()).every(t => t === "The Odyssey"));
    assert.deepEqual(await refreshes(), [false, false, true, true], "filters polled Tautulli");
    // A background browser tab stays mounted, unlike leaving Reports.
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { value: true, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.clock.fastForward(61000);
    assert.deepEqual(await refreshes(), [false, false, true, true], "hidden tab continued polling");
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForFunction(() => window.reportRequests.filter(r => r.auto).length === 3);
    await ready();
    await dashboard.click();
    assert.equal(await report("#rows").count(), 0, "sensitive rows remained mounted");
    const prior = await refreshes();
    await page.clock.fastForward(61000);
    assert.deepEqual(await refreshes(), prior, "background view continued polling");
    await open.click();
    await ready();
    assert.equal(await report("#autoStatus").count(), 0);
    assert.equal(await report("#q").inputValue(), "The Odyssey");
    assert.equal(await report("#lib").inputValue(), "Cinema");
    await report('#applied [data-clear="reset"]').click();

    await testReportsNavigation(page);
    await report("#clearReport").click();
    await report("#confirmClear").click();
    await ready();
    assert.match(await report("#reportNotice").textContent(), /snapshot cleared/i);
    assert.equal(await report("#rows tr").count(), 0);
    assert.equal(await report("#reportData").isVisible(), false);
    const cleared = await refreshes();
    await page.clock.fastForward(61000);
    assert.deepEqual(await refreshes(), cleared, "cleared snapshot repopulated without user action");
    await report("#refreshSnapshot").click();
    await ready();
    assert.ok(await count() > 0);
    assert.deepEqual(await refreshes(), [...cleared, false]);
    assert.equal(await report("#autoStatus").count(), 0);
    await testLiveActivity(page, panel);
    assert.deepEqual(await page.evaluate(() => window.reportPolicyViolations), []);
    assert.deepEqual(failures, []);
    console.log("[PASS] Reports visible-only refresh, live/recorded totals, animated and unchanged data, artwork retries, viewer details, chart drill-down, sorting, mobile navigation, re-entry and clear under Manager CSP.");
  } finally {
    await page.close();
  }
}

async function testLiveActivity(page, panel) {
  const report = selector => panel.locator(selector);
  const reads = () => page.evaluate(() => window.reportRequests.filter(r => r.path.endsWith("/activity")).length);
  const listed = report("#sessionList time");
  const plays = await report("#count").textContent();
  const update = async (state, progress, details = {}) => {
    const before = await reads();
    await page.evaluate(sample => {window.sessionSample=sample;}, {state, progress, ...details});
    await page.clock.fastForward(5100);
    assert.equal(await reads(), before + 1);
  };
  await page.evaluate(() => {
    const read = window.fetch;
    window.fetch = async (url, options) => {
      const response = await read(url, options);
      if (!["/api/v1/reports/activity", "/api/v1/reports/refresh"].includes(url) || !window.sessionSample) return response;
      const payload = await response.json();
      const sample = window.sessionSample;
      payload.sessions = sample.state === "stopped" ? [] : [{...payload.sessions.at(-1), duration:3200, ...sample}];
      return Response.json(payload);
    };
  });
  await report("#nowToggle").click();
  await update("paused", 2704, {stream:"Direct Stream", qualityProfile:"Original", videoResolution:"1080",
    videoCodec:"hevc", bandwidth:850});
  assert.deepEqual(await report(".sessionStats span").allTextContents(), ["Direct Stream", "Original 1080p HEVC", "Bandwidth 850 kbps"]);
  assert.equal(await listed.textContent(), "45:04 / 53:20");
  assert.match(await report(".listening .device").textContent(), /Paused/);
  await page.clock.fastForward(1200);
  assert.equal(await listed.textContent(), "45:04 / 53:20");
  await update("buffering", 2734, {stream:"Unknown", qualityProfile:null, videoResolution:null, videoCodec:null, bandwidth:0});
  assert.equal(await report(".sessionStats").count(), 0, "missing stream details left stale data or empty space");
  assert.match(await report(".listening .device").textContent(), /Buffering/);
  await page.clock.fastForward(1200);
  assert.equal(await listed.textContent(), "45:34 / 53:20");
  await update("playing", 2600);
  assert.equal(await listed.textContent(), "43:20 / 53:20", "backward seek ignored");
  const cell = await listed.elementHandle();
  await page.clock.fastForward(1100);
  assert.equal(await listed.textContent(), "43:21 / 53:20");
  assert.ok(await cell.evaluate(el => el.isConnected), "ticking clock rebuilt its row");
  await update("stopped", 0);
  assert.equal(await listed.count(), 0);
  assert.equal(await report("#count").textContent(), plays, "activity lookup modified history");
  await report("#nowToggle").click();
  const closed = await reads();
  await page.clock.fastForward(6000);
  assert.equal(await reads(), closed, "collapsed Now playing continued polling");

  // Some players report the same position across several polls. Interleave a
  // full automatic refresh with activity reads and keep the same session.
  const sample = (progress, extra = {}) => page.evaluate(row => { window.sessionSample = row; },
    {state:"playing", progress, duration:2615, ...extra});
  await sample(2000);
  await report("#refreshSnapshot").click();
  await report("#refreshSnapshot[aria-busy=false]").waitFor();
  await report("#nowToggle").click();
  assert.equal(await listed.textContent(), "33:20 / 43:35");
  const start = await page.evaluate(() => performance.now());
  const autoCount = () => page.evaluate(() => window.reportRequests.filter(r => r.auto).length);
  const before = await autoCount();
  for (const offset of [2000, 2000, 2013, 2013, 2021, 2021]) {
    await sample(offset);
    await page.clock.fastForward(5200);
    await report("#refreshSnapshot[aria-busy=false]").waitFor();
    const elapsed = await page.evaluate(t => (performance.now()-t)/1000, start);
    const current = Number(await listed.getAttribute("data-seconds"));
    assert.ok(Math.abs(current - 2000 - elapsed) <= 1,
      `late position ${offset} reset the clock to ${current} after ${elapsed}s`);
    const bar = await report(".playBar span").evaluate(el => new DOMMatrix(getComputedStyle(el).transform).a);
    assert.ok(Math.abs(bar - current/2615) < .00001, "timer and progress bar diverged");
  }
  assert.equal(await autoCount(), before + 1);
  await sample(1980);
  await page.clock.fastForward(5100);
  assert.equal(await listed.textContent(), "33:00 / 43:35", "a real rewind was masked");
  await sample(2420);
  await page.clock.fastForward(5100);
  assert.equal(await listed.textContent(), "40:20 / 43:35", "a forward seek was masked");
  await sample(0, {episodeId:"next", title:"Next episode"});
  await page.clock.fastForward(5100);
  assert.equal(await listed.textContent(), "00:00 / 43:35", "a new episode inherited a clock");
  await page.clock.fastForward(31000);
  await page.clock.fastForward(5100);
  assert.equal(await listed.textContent(), "00:30 / 43:35", "stale position extrapolated past the limit");
}

async function testSeriesInsights(page,panel) {
  const report = selector => panel.locator(selector);
  const series = report("#leader2");
  const badges = report("#leader2 .epFans");
  assert.equal(await report('#splits [data-stream="3"]').count(), 0, "zero-play Unknown should be hidden");
  assert.equal(await report(".leaderPanel").count(), 3, "mixed library layout");
  assert.equal(await report(".showCard").count(), 0);
  const checkRanks = async () => {
    assert.equal(await report("#leaders .trend").count(), 0);
    for (const list of await report(".leaderPanel").all()) {
      const ranks = await list.locator(".ranknum").allTextContents();
      assert.ok(ranks.length > 0);
      assert.deepEqual(ranks, ranks.map((_, i) => String(i+1)));
      const labels = await list.locator(".mediaLink, .titleAmount").evaluateAll(nodes =>
        nodes.flatMap(el => [el.getAttribute("data-r-tip"), el.getAttribute("aria-label")]));
      assert.equal(labels.length, ranks.length * 4);
      for (const label of labels) {
        assert.match(label, /View play history$/);
        assert.doesNotMatch(label, /previously #|new to the ranking|prior \d+ days/i);
      }
    }
  };
  await checkRanks();
  assert.match(await report("#metrics").textContent(), /prior 30 days/, "keep summary comparisons");
  await report("#lib").selectOption("Series");
  await checkRanks();
  assert.equal(await report(".showCard").count(), 4);
  const columns = () => report("#leader2 .leaderRows").evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length);
  assert.equal(await columns(), 2, "four series use two columns");
  await report('[data-fold-all="close"]').click();
  assert.equal(await report(".episodeRow:visible").count(), 0);
  await report('[data-fold-all="open"]').click();
  assert.ok(await badges.count() > 0);
  const rows = await series.locator(".episodeRow").evaluateAll(nodes => nodes.map(node => ({
    people: node.dataset.people.split(",").filter(Boolean), badges: node.querySelectorAll(".epFans").length,
    plays: Number(node.querySelector(".episodeNumber").textContent),
  })));
  assert.ok(rows.some(row => row.plays > 1 && row.people.length <= 1), "fixture must exercise repeat plays");
  for (const {people,badges} of rows) {
    assert.equal(people.length, new Set(people).size);
    assert.equal(badges, Number(people.length > 1));
  }
  await badges.first().tap();
  assert.ok(await report("#viewerSummary .row").count() > 1);
  await page.keyboard.press("Escape");
  const viewer = series.locator(".seriesViewer").first();
  await viewer.press("Enter");
  assert.equal(await viewer.getAttribute("aria-pressed"), "true");
  assert.ok(await series.locator(".episodeRow.lit").count() > 0);
  await page.keyboard.press("Escape");
  assert.equal(await series.locator(".episodeRow.lit").count(), 0);
  await series.locator(".episodeNumber").first().tap();
  assert.match(await report("#reportTip").textContent(), /finished.*90% watched/);
  await page.keyboard.press("Escape");
  const row = series.locator(".episodeRow").first();
  const plays = await row.locator(".episodeNumber").textContent();
  await row.locator(".episodeLink").click();
  assert.equal(await report("#count").textContent(), plays);
  const watched = await report("#rows .playProgress").first().getAttribute("aria-label");
  await report("#rows .titlebtn").first().click();
  assert.equal(await report("#playInfo .playProgress").getAttribute("aria-label"), watched);
  await report("#closePlay").click();
  await report('#range [data-value="60"]').click();
  await checkRanks();
  await page.setViewportSize({width:390,height:880});
  assert.equal(await columns(), 1);
  assert.ok(await series.evaluate(el=>el.scrollWidth <= el.clientWidth + 1));
  await page.setViewportSize({width:1440,height:980});
  await report('#range [data-value="30"]').click();
  await report('#applied [data-clear="reset"]').click();
}

async function testTitleSorting(panel) {
  const report = selector => panel.locator(selector);
  const rows = report("#rows tr");
  const total = Number(await report("#count").textContent());
  for (const key of ["plays", "watch", "viewers", "direct"]) {
    const card = report('#metrics [data-order="' + key + '"]');
    await card.press("Enter");
    assert.equal(await card.getAttribute("aria-pressed"), "true");
    assert.equal(await report("#sort").inputValue(), key);
    assert.equal(await report("#th [aria-sort=descending] button").getAttribute("data-sort"), key);
    const values = await report("#rows .titleTotal").evaluateAll(cells => cells.map(c => Number(c.dataset.amount)));
    assert.ok(values.length > 1 && values.every(Number.isFinite));
    assert.deepEqual(values, [...values].sort((a, b) => b - a));
    assert.equal(await rows.count(), values.length);
    if (key === "plays") {
      const first = rows.first().locator("button");
      const name = await first.textContent();
      await first.click();
      assert.equal(Number(await report("#count").textContent()), values[0]);
      assert.equal(await report("#orderName").textContent(), name);
      assert.ok(await report("#rows [data-index]").count() > 0);
      await report("#recentOrder").click();
      assert.equal(await first.textContent(), name);
    }
    await card.click();
    assert.equal(await report("#th [aria-sort=ascending] button").getAttribute("data-sort"), key);
  }
  await report('[data-sort="plays"]').click();
  let count = 0;
  for (;;) {
    count += await report('[data-column="plays"]').evaluateAll(cells => cells.reduce((n, c) => n + Number(c.dataset.amount), 0));
    if (await report("#next").isDisabled()) break;
    await report("#next").click();
  }
  assert.equal(count, total, "ranking must count all filtered plays across pages exactly once");
  await report("#recentOrder").click();
  assert.equal(await report("#sort").inputValue(), "at");
}

async function testReportViewer(panel) {
  const user = panel.locator("#ranking .rank[data-user]").first();
  const name = await user.locator(".name").textContent();
  const plays = Number(await user.locator("b").textContent());
  await user.click();
  assert.equal(await panel.locator(".viewerName h2").textContent(), name);
  assert.equal(await panel.locator("#leaderSection").isVisible(), false);
  const totals = panel.locator("#viewerTotals .viewerTotal");
  assert.deepEqual(await totals.locator(":scope > span").allTextContents(),
    ["Last 24 hours", "Last 7 days", "Last 30 days", "Last 60 days"]);
  const counts = (await totals.locator("b").allTextContents()).map(Number);
  assert.equal(counts[2], plays, "the 30-day viewer total should match their ranking");
  assert.deepEqual(counts, [...counts].sort((a, b) => a - b));
  const players = await panel.locator("#deviceList .deviceEntry div:last-child b").allTextContents();
  assert.equal(players.reduce((sum, text) => sum + parseInt(text, 10), 0), plays);
  const recent = panel.locator("#recentList .recentPlay");
  assert.equal(await recent.count(), Math.min(plays, 12));
  const title = await recent.first().locator("b").textContent();
  await recent.first().click();
  assert.equal(await panel.locator("#detail[open] h3").textContent(), title);
  await panel.locator("#closePlay").click();
  await panel.locator('#applied [data-clear="reset"]').click();
  assert.equal(await panel.locator("#viewerPanel").isVisible(), false);
}

async function testReportChart(page, panel, touch = false) {
  const ring = panel.locator('#wheel .ring[data-segment="0"]');
  // A ring's bounding-box center may be inside its hole. Use the middle of
  // the actual path so the test also exercises SVG hit testing at phone size.
  const [x, y] = await ring.evaluate(el => {
    el.closest("#wheel").scrollIntoView({block: "center", behavior: "instant"});
    const path = el.querySelector("path");
    const point = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
    return [point.x, point.y];
  });
  if (touch) {
    await page.touchscreen.tap(x, y);
  } else {
    await page.mouse.move(x, y);
    assert.match(await panel.locator("#streamHint").textContent(), /Direct Play.*plays.*%/);
    assert.match(await panel.locator("#streamShare").textContent(), /%$/);
    await page.mouse.click(x, y);
  }
  assert.equal(await panel.locator("#stream").inputValue(), "Direct Play");
  const rows = await panel.locator("#rows .streamText").allTextContents();
  assert.ok(rows.length && rows.every(v => v === "Direct Play"));
  await panel.locator('[data-clear="stream"]').click();
  if (!touch) {
    await ring.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    assert.equal(await panel.locator("#stream").inputValue(), "Direct Stream");
    await panel.locator('[data-clear="stream"]').click();
  }
}

async function testReportsNavigation(page) {
  const more = page.locator("#more-nav");
  const menu = page.locator("#manager-more");
  const panel = page.locator("#view-reports");
  await page.emulateMedia({reducedMotion: "reduce"});
  for (const width of [320, 390, 550, 551, 768, 780, 781, 801, 1024]) {
    await page.setViewportSize({width, height: 880});
    const phone = width <= 550;
    await more.waitFor({state: phone ? "visible" : "hidden"});
    assert.equal(await page.locator(".nav-list .nav-button:visible").count(), phone ? 5 : 7);
    assert.equal(await menu.isVisible(), false);
    assert.equal(await panel.locator(".jumpNav").isVisible(), width <= 800);
    assert.equal(await panel.locator(".mobileSort").isVisible(), width <= 780);
    assert.equal(await panel.locator("#th").isVisible(), width > 780);
    if (width <= 780) {
      const reverse = await panel.locator("#reverse").boundingBox();
      const table = await panel.locator("#history table").boundingBox();
      assert.ok(table.y - reverse.y - reverse.height >= 8, "sort button touches history at " + width);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "overflow at " + width);
    if (width === 320) {
      await panel.locator('[data-order="watch"]').tap();
      assert.equal(await panel.locator("#sort").inputValue(), "watch");
      await panel.locator("#reverse").tap();
      assert.match(await panel.locator("#reverse").textContent(), /Ascending/);
      await panel.locator("#stream").selectOption("Direct Play");
      const rates = await panel.locator('[data-column="direct"]').evaluateAll(cells => cells.map(c => Number(c.dataset.amount)));
      assert.ok(rates.length && rates.every(rate => rate === 100));
      await panel.locator("#recentOrder").tap();
      await panel.locator('[data-clear="stream"]').tap();
      await more.tap();
      assert.equal(await menu.locator("[data-view]").count(), 3);
      await page.keyboard.press("Escape");
      await menu.waitFor({state: "hidden"});
      await panel.locator('[data-jump="patterns"]').tap();
      assert.equal(new URL(page.url()).hash, "#reports/patterns");
      await panel.locator('[data-jump="history"]').tap();
      assert.equal(new URL(page.url()).hash, "#reports/history");
      await testReportChart(page, panel, true);
      await panel.locator("#sort").selectOption("title");
      const reverse = panel.locator("#reverse");
      const before = await reverse.textContent();
      await reverse.tap();
      assert.notEqual(await reverse.textContent(), before);
    }
    if (width === 1024) {
      await panel.locator('#th [data-sort="sec"]').click();
      assert.equal(await panel.locator("#sort").inputValue(), "sec");
    }
    if (width === 550) await more.tap();
  }
}

let browser;
try {
  browser = await chromium.launch({ executablePath: browserExecutable, headless: true });
  for (const width of [1440, 390]) {
    const mobile = width < 500;
    const page = await browser.newPage({ viewport: { width, height: 920 }, isMobile: mobile, hasTouch: mobile });
    page.setDefaultTimeout(10000);
    const violations = [];
    page.on("pageerror", (error) => violations.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && /Content Security Policy|violates/.test(message.text())) violations.push(message.text());
    });
    await page.goto(url);
    const body = page.locator(".rich-card-editor");
    await body.waitFor({ state: "attached" });
    await page.evaluate(() => selectView("configuration", { section: "custom-text-card" }));
    const save = page.locator("#config-save-button");
    const fallback = page.locator("#config-CustomTextCardBody");
    const original = await fallback.inputValue();
    const originalDocument = JSON.parse(await page.locator("#config-CustomTextCardDocument").inputValue());
    assert.ok(originalDocument.paragraphs.length >= 2, "The synthetic rich body did not load.");

    await save.click();
    await page.waitForFunction(() => window.savedConfigRequests.length === 1 && !document.querySelector("#config-save-button").disabled);
    const unchanged = await page.evaluate(() => window.savedConfigRequests[0].values);
    assert.equal(unchanged.CustomTextCardBody, original);
    assert.deepEqual(unchanged.CustomTextCardDocument, originalDocument);

    await body.press("ControlOrMeta+a");
    await body.press("Backspace");
    await page.waitForFunction(() => document.querySelector("#config-save-button").disabled);
    assert.equal(await body.getAttribute("aria-invalid"), "true");
    await page.keyboard.insertText("\u200c\u2060");
    assert.equal(await save.isDisabled(), true);
    assert.match(await page.locator("#config-error-CustomTextCardBody").textContent(), /required/);

    await body.press("ControlOrMeta+a");
    await page.keyboard.insertText("Status page");
    assert.equal(await save.isDisabled(), false);
    await body.press("ControlOrMeta+a");
    const bold = page.getByRole("button", { name: "Bold", exact: true });
    if (mobile) await bold.tap();
    else await bold.click();
    await page.waitForFunction(() => JSON.parse(document.querySelector("#config-CustomTextCardDocument").value)?.paragraphs?.[0]?.runs?.[0]?.bold);
    await save.click();
    await page.waitForFunction(() => window.savedConfigRequests.length === 2 && !document.querySelector("#config-save-button").disabled);
    const saved = await page.evaluate(() => window.savedConfigRequests[1].values);
    assert.equal(saved.CustomTextCardBody, "Status page");
    assert.deepEqual(saved.CustomTextCardDocument, { version: 1, paragraphs: [{ align: "center", runs: [{ text: "Status page", bold: true }] }] });
    assert.equal(await body.locator("b").textContent(), "Status page");
    assert.equal(await body.getAttribute("aria-invalid"), null);

    const trigger = page.locator(".title-gif-trigger");
    const picker = page.getByRole("listbox", { name: "Optional title GIF" });
    const selectedGif = page.locator("#config-CustomTextCardTitleGif");
    const assetChoices = ["Celebrate", "Construction", "Rocket", "Tickets", "Warning", "Alert", "Seerr", "Action", "Birthday"];
    let saveCount = 2;
    for (const label of assetChoices.slice(-3)) {
      if (mobile) await trigger.tap();
      else await trigger.press("Enter");
      assert.deepEqual(await picker.getByRole("option").allTextContents(), assetChoices);
      assert.equal(await picker.locator(".title-gif-options").evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(" ").length), mobile ? 2 : 3);
      const option = picker.getByRole("option", { name: label, exact: true });
      await option.locator("img").evaluate((image) => image.decode());
      if (mobile) await option.tap();
      else await option.press("Enter");
      assert.equal(await trigger.getAttribute("aria-expanded"), "false");
      const id = label.toLowerCase();
      assert.equal(await selectedGif.inputValue(), id);
      await save.click();
      await page.waitForFunction((count) => window.savedConfigRequests.length === count && !document.querySelector("#config-save-button").disabled, ++saveCount);
      assert.equal(await page.evaluate(() => window.savedConfigRequests.at(-1).values.CustomTextCardTitleGif), id);
      assert.equal(await page.evaluate(() => loadAll()), true);
      assert.equal(await selectedGif.inputValue(), id);
      assert.equal(await trigger.getAttribute("aria-label"), `Change optional title GIF; ${label} selected`);
    }
    await trigger.click();
    const birthday = picker.getByRole("option", { name: "Birthday selected; activate again to remove" });
    assert.equal(await birthday.getAttribute("aria-selected"), "true");
    await birthday.click();
    assert.equal(await selectedGif.inputValue(), "none");
    await save.click();
    await page.waitForFunction((count) => window.savedConfigRequests.length === count && !document.querySelector("#config-save-button").disabled, ++saveCount);
    assert.equal(await page.evaluate(() => loadAll()), true);
    assert.equal(await selectedGif.inputValue(), "none");

    await body.press("ControlOrMeta+a");
    await page.keyboard.insertText("Before after");
    async function placeBodyCaret() {
      await body.evaluate((element) => {
        const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
        element.focus();
        const range = document.createRange();
        range.setStart(text, "Before ".length);
        range.collapse(true);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
      });
    }
    const emojiTrigger = page.getByRole("button", { name: "Insert emoji", exact: true });
    const search = page.getByRole("searchbox", { name: "Search emoji" });
    const results = page.getByRole("group", { name: "Emoji results" });
    await placeBodyCaret();
    if (mobile) await emojiTrigger.tap();
    else await emojiTrigger.click();
    await page.waitForFunction(() => document.querySelectorAll(".rich-card-emoji-grid button").length > 1400);
    assert.equal(await search.evaluate((element) => element === document.activeElement), true);
    assert.equal(await results.getByRole("button").first().getAttribute("aria-label"), "Seerr");
    assert.equal(await results.locator("img").evaluate((image) => image.decode().then(() => image.width)), 18);
    assert.equal(await results.evaluate((grid) => {
      const cell = grid.firstElementChild.offsetHeight;
      const { overflowX, overflowY } = getComputedStyle(grid);
      return overflowX === "hidden" && overflowY === "auto" && grid.scrollWidth === grid.clientWidth
        && grid.scrollHeight > grid.clientHeight && grid.clientHeight > 2 * cell && grid.clientHeight < 4 * cell;
    }), true);
    const instantTags = await search.evaluate((element) => {
      element.value = ":jo";
      element.dispatchEvent(new Event("input", { bubbles: true }));
      return [...document.querySelectorAll(".rich-card-emoji-tag")].map((tag) => tag.textContent);
    });
    assert.ok(instantTags.includes(":joy:") && instantTags.includes(":joy_cat:"));
    for (const [glyph, label] of [["1️⃣", "keycap: 1 :one:"], ["👩‍🚀", "woman astronaut :woman_astronaut:"]]) {
      await search.fill(glyph);
      assert.equal(await results.getByRole("button").first().getAttribute("aria-label"), label);
    }
    for (const query of [":us:", ":uk:", ":england:", ":scotland:", ":wales:"]) {
      await search.fill(query);
      assert.equal(await results.getByRole("button").count(), 0, query);
    }
    await search.fill(":rainbow_flag:");
    assert.equal(await results.getByRole("button").first().getAttribute("aria-label"), "rainbow flag :rainbow_flag:");
    assert.equal(await results.evaluate((grid) => grid.scrollWidth === grid.clientWidth), true);
    await search.fill(":joy:");
    assert.equal(await results.getByRole("button").first().getAttribute("aria-label"), "face with tears of joy :joy:");
    await search.press("ArrowDown");
    assert.equal(await results.getByRole("button").first().evaluate((element) => element === document.activeElement), true);
    await page.keyboard.press("Enter");
    assert.equal(await fallback.inputValue(), "Before 😂after");

    await placeBodyCaret();
    await emojiTrigger.click();
    await search.fill(":se");
    const seerr = results.getByRole("button", { name: "Seerr :seerr:", exact: true });
    if (mobile) await seerr.tap();
    else await seerr.click();
    assert.equal(await fallback.inputValue(), "Before Seerr😂after");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    assert.equal(await fallback.inputValue(), "Before 😂after");
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    assert.equal(await fallback.inputValue(), "Before Seerr😂after");
    await save.click();
    await page.waitForFunction((count) => window.savedConfigRequests.length === count && !document.querySelector("#config-save-button").disabled, ++saveCount);
    const emojiDocument = await page.evaluate(() => window.savedConfigRequests.at(-1).values.CustomTextCardDocument);
    assert.equal(emojiDocument.images, undefined);
    assert.deepEqual(emojiDocument.paragraphs[0].runs.find((run) => run.emoji), { emoji: "seerr" });
    assert.equal(await page.evaluate(() => loadAll()), true);
    assert.equal(await fallback.inputValue(), "Before Seerr😂after");
    const marker = body.locator("img[data-card-emoji=seerr]");
    assert.equal(await marker.getAttribute("alt"), "Seerr");
    const measureSeerr = () => marker.evaluate(async (image) => {
      await image.decode();
      const { width, height } = image.getBoundingClientRect();
      return [width, height, getComputedStyle(image).verticalAlign];
    });
    assert.deepEqual(await measureSeerr(), [13, 13, "-2px"]);
    await emojiTrigger.click();
    await search.fill(":not-a-real-emoji");
    assert.equal(await results.getByRole("button").count(), 0);
    await search.press("Escape");
    assert.equal(await emojiTrigger.getAttribute("aria-expanded"), "false");
    assert.equal(await emojiTrigger.evaluate((element) => element === document.activeElement), true);
    await placeBodyCaret();
    await body.evaluate((element) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/html", '<img data-card-emoji="seerr" src="https://external.demo.invalid/fake.png" alt="Pasted text">');
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    });
    assert.equal(await fallback.inputValue(), "Before Pasted textSeerr😂after");
    assert.equal(await body.locator("img[data-card-emoji]").count(), 1);

    await body.press("ControlOrMeta+End");
    await page.keyboard.insertText(" 🇺🇸");
    for (const [label, size] of [["Small", 11], ["Large", 16]]) {
      await body.press("ControlOrMeta+a");
      await page.getByRole("button", { name: label + " text", exact: true }).click();
      assert.deepEqual(await measureSeerr(), [size, size, "-2px"]);
    }
    await save.click();
    await page.waitForFunction((count) => window.savedConfigRequests.length === count && !document.querySelector("#config-save-button").disabled, ++saveCount);
    assert.equal(await page.evaluate(() => loadAll()), true);
    assert.equal(await fallback.inputValue(), "Before Pasted textSeerr😂after 🇺🇸");
    assert.deepEqual(await measureSeerr(), [16, 16, "-2px"]);

    await body.press("ControlOrMeta+a");
    await page.getByRole("button", { name: "Clear formatting", exact: true }).click();
    await body.press("ControlOrMeta+a");
    await page.keyboard.insertText("  First\u00a0  one");
    await body.press("Shift+Enter");
    await page.keyboard.insertText("two");
    await body.press("Enter");
    await body.press("Enter");
    await page.keyboard.insertText("Last  ");
    await body.press("Shift+Enter");
    const spacedBody = "  First\u00a0  one\ntwo\n\nLast  \n";
    const spacedDocument = { version: 1, paragraphs: [
      { runs: [{ text: "  First\u00a0  one\ntwo" }] },
      { runs: [] },
      { runs: [{ text: "Last  \n" }] },
    ] };
    const documentInput = page.locator("#config-CustomTextCardDocument");
    assert.equal(await fallback.inputValue(), spacedBody);
    assert.deepEqual(JSON.parse(await documentInput.inputValue()), spacedDocument);
    await save.click();
    await page.waitForFunction((count) => window.savedConfigRequests.length === count && !document.querySelector("#config-save-button").disabled, ++saveCount);
    assert.equal(await page.evaluate(() => loadAll()), true);
    assert.equal(await body.evaluate((editor) => editor.firstElementChild.firstChild.data), "  First\u00a0  one");
    assert.equal(await body.locator(":scope > div").last().locator("br").count(), 2);
    await body.press("ControlOrMeta+Home");
    await page.keyboard.insertText("X");
    assert.equal(await fallback.inputValue(), "X" + spacedBody);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    assert.equal(await fallback.inputValue(), spacedBody);
    assert.deepEqual(JSON.parse(await documentInput.inputValue()), spacedDocument);
    assert.deepEqual(violations, []);
    await page.close();
    console.log("[PASS] Manager rich card save, validation, re-open, and nine-option GIF picker under Manager CSP at " + width + "px.");
    console.log("[PASS] Compact searchable emoji catalog, instant :shortcode: suggestions, caret insertion, and Seerr save and re-open at " + width + "px.");
    console.log("[PASS] Spaces, authored NBSP, blank paragraphs, and soft breaks survive save, re-open, continued editing, and undo at " + width + "px.");
  }
  await testReports(browser);
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
