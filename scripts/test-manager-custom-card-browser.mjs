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
const mockFetch = window.fetch;
window.fetch = (input, options) => {
  if (input === "/api/v1/config" && options?.method === "PUT") {
    window.savedConfigRequests.push(JSON.parse(options.body));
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
    const source = path.join(demoFiles.includes(relative) ? demo : manager, relative);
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
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
