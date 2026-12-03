"use strict";

// Shared by the synthetic Manager preview and the standalone email gallery.
(() => {
  const scriptUrl = globalThis.document?.currentScript?.src;
  const seerrEmojiUrl = scriptUrl ? new URL("media/seerr-emoji.png", scriptUrl).href : "media/seerr-emoji.png";
  const documentSample = {
    version: 1,
    paragraphs: [
      { align: "center", runs: [
        { emoji: "seerr" },
        { text: " · " },
        { text: "Request a movie or report a playback issue at " },
        { text: "Seerr Requests & Issues", bold: true, color: "#72aef7", href: "https://seerr.dev/" },
        { text: "." },
      ] },
      { align: "center", runs: [
        { text: "Having trouble connecting?", italic: true },
        { text: " Check the " },
        { text: "Status Page", bold: true, color: "#82d5a5", href: "https://www.githubstatus.com/" },
        { text: " for updates." },
      ] },
    ],
  };

  const colors = new Set(["#e5a00d", "#72aef7", "#82d5a5", "#f99ca5", "#c8adff"]);
  const alignments = new Set(["left", "center", "right"]);
  const sizes = new Map([["sm", 11], ["md", 13], ["lg", 16]]);
  const defaultSize = sizes.get("md");
  const imageId = /^[a-f0-9]{64}$/;
  const maxImageBytes = 128 * 1024;
  const maxImageDimension = 2048;
  const escape = (value) => String(value).replace(/[&<>"]/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;",
  })[character]);

  function safeLink(value) {
    if (typeof value !== "string" || !/^https?:\/\//i.test(value) ||
        /[\s\u0000-\u001f\u007f\\]/u.test(value) || new TextEncoder().encode(value).length > 2048) {
      return "";
    }
    try {
      const url = new URL(value);
      if (!url.hostname || url.username || url.password || /^https?:\/\/[^/?#]*@/i.test(value)) return "";
      return value;
    } catch {
      return "";
    }
  }

  function imageDimensions(bytes, type) {
    const view = new DataView(bytes.buffer);
    if (type === "image/png" && bytes.length >= 24 && view.getUint32(0) === 0x89504e47 &&
        view.getUint32(4) === 0x0d0a1a0a && view.getUint32(12) === 0x49484452) {
      return [view.getUint32(16), view.getUint32(20)];
    }
    if (type === "image/gif" && bytes.length >= 10 && /^GIF8[79]a$/.test(String.fromCharCode(...bytes.subarray(0, 6)))) {
      return [view.getUint16(6, true), view.getUint16(8, true)];
    }
    if (type !== "image/jpeg" || bytes.length < 12 || view.getUint16(0) !== 0xffd8) return [];
    for (let offset = 2; offset < bytes.length && bytes[offset] === 0xff;) {
      while (bytes[offset] === 0xff) offset += 1;
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda || offset + 2 > bytes.length) break;
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) {
        return [view.getUint16(offset + 5), view.getUint16(offset + 3)];
      }
      offset += length;
    }
    return [];
  }

  async function checkedImage(id, asset) {
    const encoded = asset.data;
    const type = asset.type;
    if (typeof encoded !== "string" || encoded.length > Math.ceil(maxImageBytes / 3) * 4 ||
        typeof window.sha256 !== "function") return null;
    try {
      const bytes = Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0));
      if (bytes.length > maxImageBytes || window.sha256(bytes) !== id) return null;
      const [width, height] = imageDimensions(bytes, type);
      if (!(width > 0 && width <= maxImageDimension && height > 0 && height <= maxImageDimension)) return null;
      const blob = new Blob([bytes], { type });
      const bitmap = await window.createImageBitmap(blob);
      const fits = bitmap.width <= maxImageDimension && bitmap.height <= maxImageDimension;
      const displayWidth = Math.min(bitmap.width, 520);
      bitmap.close();
      return fits && displayWidth > 0 ? { blob, width: displayWidth } : null;
    } catch {
      return null;
    }
  }

  function createImageSources(onChange) {
    const cache = new Map();
    let revision = 0;

    function sync(document) {
      const active = new Set();
      if (document?.version === 1 && Array.isArray(document.paragraphs)) {
        for (const paragraph of document.paragraphs) {
          for (const run of Array.isArray(paragraph?.runs) ? paragraph.runs : []) {
            if (active.size < 3 && typeof run?.image === "string" && imageId.test(run.image)) active.add(run.image);
          }
        }
      }
      const assets = document?.images;
      const assetFor = (id) => assets && Object.hasOwn(assets, id) ? assets[id] : null;
      for (const [id, entry] of cache) {
        const asset = assetFor(id);
        if (active.has(id) && entry.data === asset?.data && entry.type === asset?.type) continue;
        if (entry.source) {
          URL.revokeObjectURL(entry.source.url);
          revision += 1;
        }
        cache.delete(id);
      }
      for (const id of active) {
        const asset = assetFor(id);
        if (cache.has(id) || !asset) continue;
        const entry = { data: asset.data, type: asset.type, source: null };
        cache.set(id, entry);
        checkedImage(id, entry).then((image) => {
          if (!image || cache.get(id) !== entry) return;
          entry.source = { url: URL.createObjectURL(image.blob), width: image.width };
          revision += 1;
          onChange();
        });
      }
    }

    return { sync, get: (id) => cache.get(id)?.source, get revision() { return revision; } };
  }

  function emojiSize(runs, index) {
    for (const direction of [-1, 1]) {
      for (let neighbor = index + direction; neighbor >= 0 && neighbor < runs.length; neighbor += direction) {
        const { run, text } = runs[neighbor];
        if (typeof run?.image === "string" && imageId.test(run.image)) break;
        if (text === null) continue;
        const lines = text.split(/\r\n?|\n/);
        if ((direction < 0 ? lines.at(-1) : lines[0]).trim()) return sizes.get(run.size) ?? defaultSize;
        if (lines.length > 1) break;
      }
    }
    return defaultSize;
  }

  function renderRun(run, text, imageSources, emojiPixels) {
    if (!run || typeof run !== "object") return "";
    if (Object.hasOwn(run, "emoji")) {
      if (run.emoji !== "seerr" || Object.keys(run).length !== 1) return "";
      return `<img class="demo-card-emoji" src="${escape(seerrEmojiUrl)}" alt="Seerr" width="${emojiPixels}" height="${emojiPixels}" style="display:inline-block;width:${emojiPixels}px;height:${emojiPixels}px;vertical-align:-2px;border:0">`;
    }
    if (typeof run.image === "string" && imageId.test(run.image)) {
      const alt = typeof run.alt === "string" ? run.alt.trim() : "";
      const source = imageSources?.get(run.image);
      if (alt && source) {
        return `<img class="demo-card-image" src="${escape(source.url)}" alt="${escape(alt)}" width="${source.width}" style="display:inline-block;width:${source.width}px;max-width:100%;height:auto;vertical-align:middle;border:0">`;
      }
      return alt ? `<span class="demo-card-image">[Image: ${escape(alt)}]</span>` : "";
    }
    if (typeof run.text !== "string") return "";
    let html = escape(text).replace(/\u00a0/g, "&#160;").replace(/\r\n?|\n/g, "<br>");
    if (run.bold === true) html = `<strong>${html}</strong>`;
    if (run.italic === true) html = `<em>${html}</em>`;
    const color = colors.has(run.color) ? run.color : "";
    const size = sizes.get(run.size);
    const styles = [size && `font-size:${size}px`, color && `color:${color}`].filter(Boolean);
    return styles.length ? `<span style="${styles.join(";")}">${html}</span>` : html;
  }

  function renderBody(document, fallback, imageSources) {
    if (document?.version !== 1 || !Array.isArray(document.paragraphs)) {
      return escape(fallback).replace(/\r\n?|\n/g, "<br>");
    }
    return document.paragraphs.map((paragraph, index) => {
      if (!Array.isArray(paragraph?.runs)) return "";
      const align = alignments.has(paragraph.align) ? paragraph.align : "left";
      const style = `margin:${index ? "7px 0 0" : "0"};text-align:${align};white-space:pre-wrap;overflow-wrap:anywhere`;
      const runs = paragraph.runs.map((run) => ({
        run,
        text: typeof run?.text === "string" && !Object.hasOwn(run, "emoji") && !Object.hasOwn(run, "image") ? run.text : null,
      }));
      // Shape whitespace across adjacent runs before applying their formatting.
      const shaped = runs.map(({ text }) => text ?? "\ufffc").join("").replace(/(^ +| +$)| {2,}/gm, (spaces, edge) => (
        edge ? "\u00a0".repeat(spaces.length) : "\u00a0".repeat(spaces.length % 2) + "\u00a0 ".repeat(Math.floor(spaces.length / 2))
      ));
      let html = "";
      let activeLink = "";
      let offset = 0;
      for (const [runIndex, { run, text }] of runs.entries()) {
        const link = text === null ? "" : safeLink(run.href);
        if (link !== activeLink) {
          if (activeLink) html += "</a>";
          if (link) html += `<a href="${escape(link)}" target="_blank" rel="noopener noreferrer" style="color:#72aef7;text-decoration:underline">`;
          activeLink = link;
        }
        const end = offset + (text?.length ?? 1);
        const emojiPixels = run?.emoji === "seerr" ? emojiSize(runs, runIndex) : defaultSize;
        html += renderRun(run, shaped.slice(offset, end), imageSources, emojiPixels);
        offset = end;
      }
      if (activeLink) html += "</a>";
      // A terminal break needs a second BR to make its blank line visible.
      if (!html || /[\r\n]$/.test(runs.at(-1)?.text ?? "")) html += "<br>";
      return `<div align="${align}" style="${style}">${html}</div>`;
    }).join("");
  }

  const plainBody = documentSample.paragraphs
    .map((paragraph) => paragraph.runs.map((run) => run.emoji === "seerr" ? "Seerr" : run.text).join("")).join("\n");
  window.TautWeeklyCustomCardDemo = Object.freeze({
    sample: () => structuredClone(documentSample),
    plainBody,
    enabled: (search) => new URLSearchParams(search).get("demo") === "custom-card",
    createImageSources,
    renderBody,
  });
})();
