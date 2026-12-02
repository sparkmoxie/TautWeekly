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
    assert.deepEqual(violations, []);
    await page.close();
    console.log("[PASS] Manager rich card unchanged save, empty validation, and formatted re-open under Manager CSP at " + width + "px.");
  }
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
