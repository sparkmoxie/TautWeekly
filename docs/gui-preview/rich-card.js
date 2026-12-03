(() => {
  "use strict";

  const colors = [
    ["Default", ""], ["Gold", "#e5a00d"], ["Blue", "#72aef7"], ["Green", "#82d5a5"],
    ["Pink", "#f99ca5"], ["Purple", "#c8adff"]
  ];
  const sizes = [["Small", "sm"], ["Medium", "md"], ["Large", "lg"]];
  const fontSizes = new Map([["sm", 11], ["md", 13], ["lg", 16]]);
  const alignments = [["Left", "left"], ["Center", "center"], ["Right", "right"]];
  const editorBase = new URL(".", document.currentScript.src);
  const seerrEmoji = { id: "seerr", label: "Seerr", src: new URL("media/seerr-emoji.png", editorBase).href, tags: ["seerr"], search: "seerr requests logo" };
  const emojiSearchText = (value) => value.normalize("NFKD").replace(/[\p{M}]/gu, "").toLowerCase();
  let emojiChoices;

  function searchableEmoji() {
    if (!emojiChoices) {
      emojiChoices = new Promise((resolve, reject) => {
        const catalog = document.createElement("script");
        catalog.src = new URL("emoji-catalog.js", editorBase).href;
        catalog.addEventListener("load", () => {
          catalog.remove();
          if (!Array.isArray(window.TautWeeklyEmojiCatalog)) {
            reject(new Error("Invalid emoji catalog"));
            return;
          }
          resolve([seerrEmoji, ...window.TautWeeklyEmojiCatalog.map(([symbol, label, ...tags]) => ({
            symbol, label, tags, search: emojiSearchText([symbol, label, ...tags].join(" ")),
          }))]);
        }, { once: true });
        catalog.addEventListener("error", () => {
          catalog.remove();
          reject(new Error("Emoji catalog could not be loaded"));
        }, { once: true });
        document.head.append(catalog);
      }).catch((error) => {
        emojiChoices = null;
        throw error;
      });
    }
    return emojiChoices;
  }
  const hashPattern = /^[0-9a-f]{64}$/;
  const imageLimit = 128 * 1024;
  const colorClass = (color) => "rich-card-color-" + color.slice(1);
  const sizeClass = (size) => "rich-card-size-" + size;
  const alignClass = (align) => "rich-card-align-" + align;

  function hasText(value) {
    return /[^\p{White_Space}\u200b\u200c\u200d\u2060\ufeff]/u.test(value);
  }

  function validLink(value) {
    if (!/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value) || /[\p{White_Space}\p{Control}\\]/u.test(value) || new TextEncoder().encode(value).length > 2048) return false;
    try {
      const url = new URL(value);
      return Boolean(url.hostname && !url.username && !url.password && !value.split(/[/?#]/)[2].includes("@"));
    } catch (_) {
      return false;
    }
  }

  function normalizeEditorHTML(html, images, allowLocalMarkers) {
    const fragment = DOMPurify.sanitize(html, {
      ALLOWED_TAGS: ["a", "b", "br", "div", "em", "i", "img", "p", "small", "span", "strong"],
      ALLOWED_ATTR: ["alt", "class", "data-card-emoji", "data-card-image", "href", "style"],
      ADD_URI_SAFE_ATTR: ["data-card-emoji", "data-card-image"],
      ALLOWED_URI_REGEXP: /^https?:\/\//i,
      ALLOW_ARIA_ATTR: false,
      ALLOW_DATA_ATTR: false,
      RETURN_DOM_FRAGMENT: true
    });
    for (const item of fragment.querySelectorAll("*")) {
      const { tagName } = item;
      if (tagName === "IMG") {
        const id = item.dataset.cardImage;
        const alt = item.getAttribute("alt") || "";
        if (allowLocalMarkers && item.dataset.cardEmoji === seerrEmoji.id) item.replaceWith(emojiMarker());
        else if (allowLocalMarkers && hashPattern.test(id) && images[id]) item.replaceWith(imageMarker(id, alt));
        else item.replaceWith(document.createTextNode(alt));
        continue;
      }
      const href = item.getAttribute("href") || "";
      const candidateColor = item.style.color.toLowerCase().replace(/\s+/g, "");
      const candidateSize = ({
        "11px": "sm", "13px": "md", "16px": "lg", "small": "sm", "medium": "md", "large": "lg"
      })[item.style.fontSize];
      const color = colors.find(([, value]) => value && (
        item.classList.contains(colorClass(value)) || candidateColor === value || candidateColor === "rgb(" + value.slice(1).match(/../g).map((part) => parseInt(part, 16)).join(",") + ")"
      ))?.[1];
      const size = sizes.find(([, value]) => item.classList.contains(sizeClass(value)) || candidateSize === value)?.[1];
      const alignment = alignments.find(([, value]) => item.classList.contains(alignClass(value)) || item.style.textAlign === value)?.[1];
      const bold = /^(?:bold|[7-9]00)$/i.test(item.style.fontWeight);
      const italic = item.style.fontStyle === "italic";
      for (const attribute of Array.from(item.attributes)) item.removeAttribute(attribute.name);
      if (tagName === "A" && validLink(href)) item.setAttribute("href", href);
      if (tagName === "P" || tagName === "DIV") {
        if (alignment && alignment !== "left") item.classList.add(alignClass(alignment));
        continue;
      }
      if (tagName === "BR") continue;
      const wraps = [];
      if (bold) wraps.push(document.createElement("b"));
      if (italic) wraps.push(document.createElement("i"));
      if (color) {
        const span = document.createElement("span");
        span.className = colorClass(color);
        wraps.push(span);
      }
      if (size) {
        const small = document.createElement("small");
        small.className = sizeClass(size);
        wraps.push(small);
      }
      let content = Array.from(item.childNodes);
      for (const wrap of wraps) {
        wrap.append(...content);
        content = [wrap];
      }
      if (tagName === "SPAN" || tagName === "SMALL" || (tagName === "A" && !validLink(href))) item.replaceWith(...content);
      else item.replaceChildren(...content);
    }
    return fragment;
  }

  function imageMarker(id, alt) {
    const marker = document.createElement("img");
    marker.className = "rich-card-image";
    marker.dataset.cardImage = id;
    marker.alt = alt;
    marker.draggable = false;
    return marker;
  }

  function emojiMarker() {
    const marker = document.createElement("img");
    marker.className = "rich-card-emoji";
    marker.dataset.cardEmoji = seerrEmoji.id;
    marker.src = seerrEmoji.src;
    marker.alt = seerrEmoji.label;
    marker.width = marker.height = fontSizes.get("md");
    marker.draggable = false;
    return marker;
  }

  function renderedRun(run, images) {
    if (run.emoji === seerrEmoji.id) return emojiMarker();
    if (hashPattern.test(run.image)) {
      return images?.[run.image] ? imageMarker(run.image, run.alt || "") : document.createTextNode(run.alt || "");
    }
    let content = document.createDocumentFragment();
    String(run.text || "").split("\n").forEach((line, index) => {
      if (index) content.append(document.createElement("br"));
      if (line) content.append(document.createTextNode(line));
    });
    const wrappers = [];
    if (run.bold) wrappers.push(["b"]);
    if (run.italic) wrappers.push(["i"]);
    if (sizes.some(([, value]) => value === run.size)) wrappers.push(["small", "class", sizeClass(run.size)]);
    if (colors.some(([, value]) => value && value === run.color)) wrappers.push(["span", "class", colorClass(run.color)]);
    if (typeof run.href === "string" && validLink(run.href)) wrappers.push(["a", "href", run.href]);
    for (const [tag, attribute, value] of wrappers) {
      const element = document.createElement(tag);
      if (attribute) element.setAttribute(attribute, value);
      element.append(content);
      content = element;
    }
    return content;
  }

  function bodyFragment(paragraphs, images) {
    const container = document.createDocumentFragment();
    for (const paragraph of paragraphs.length ? paragraphs : [{ runs: [] }]) {
      const block = document.createElement("div");
      if (paragraph.align === "center" || paragraph.align === "right") block.className = alignClass(paragraph.align);
      for (const run of paragraph.runs) block.append(renderedRun(run, images));
      if (!block.childNodes.length || String(paragraph.runs.at(-1)?.text || "").endsWith("\n")) {
        const caret = document.createElement("br");
        caret.dataset.cardCaret = "";
        block.append(caret);
      }
      container.append(block);
    }
    return container;
  }

  function loadEditorBody(editor, body) {
    // Squire 2.4.11 collapses edge whitespace in imported HTML. Restore the
    // generated DOM during reset, before Squire captures the initial undo state.
    const saveUndoState = editor.saveUndoState;
    editor.saveUndoState = function (range) {
      const root = this.getRoot();
      root.replaceChildren(body);
      range.setStart(root.firstElementChild, 0);
      range.collapse(true);
      return saveUndoState.call(this, range);
    };
    try { editor.setHTML(""); }
    finally { delete editor.saveUndoState; }
  }

  function emojiSize(runs, index) {
    // The saved emoji run has no size. Follow nearby text without crossing
    // a line break or a card image.
    for (const direction of [-1, 1]) {
      for (let i = index + direction; i >= 0 && i < runs.length; i += direction) {
        const run = runs[i];
        if (run.emoji) continue;
        if (run.image) break;
        const lineBreak = direction < 0 ? run.text.lastIndexOf("\n") : run.text.indexOf("\n");
        const text = lineBreak < 0 ? run.text : direction < 0 ? run.text.slice(lineBreak + 1) : run.text.slice(0, lineBreak);
        if (hasText(text)) return fontSizes.get(run.size) ?? fontSizes.get("md");
        if (lineBreak >= 0) break;
      }
    }
    return fontSizes.get("md");
  }

  function collectParagraphs(root, knownImages, sizeEmoji = false) {
    return Array.from(root.childNodes).map((block) => {
      const runs = [];
      const emojiMarkers = new Map();
      const paragraph = { runs };
      const alignment = alignments.find(([, value]) => block.classList?.contains(alignClass(value)));
      if (alignment) paragraph.align = alignment[1];
      function visit(node, formats) {
        if (node.nodeType === Node.TEXT_NODE || node.nodeName === "BR") {
          // Squire adds a terminal BR for the caret and ZWSP for empty inline styles.
          if (node.nodeName === "BR" && (node === block.lastChild || node.dataset.cardCaret !== undefined)) return;
          const value = node.nodeName === "BR" ? "\n" : node.data.replace(/\u200b/g, "");
          if (!value) return;
          const previous = runs.at(-1);
          const properties = ["bold", "italic", "href", "size", "color"];
          if (previous?.text && properties.every((property) => previous[property] === formats[property])) previous.text += value;
          else runs.push({ text: value, ...formats });
          return;
        }
        if (!(node instanceof HTMLElement)) return;
        if (node instanceof HTMLImageElement) {
          const id = node.dataset.cardImage;
          if (node.dataset.cardEmoji === seerrEmoji.id && node.src === seerrEmoji.src) {
            if (sizeEmoji) emojiMarkers.set(runs.length, node);
            runs.push({ emoji: seerrEmoji.id });
          }
          else if (hashPattern.test(id) && knownImages[id]) runs.push({ image: id, alt: node.alt });
          return;
        }
        const next = { ...formats };
        if (node.matches("b,strong")) next.bold = true;
        if (node.matches("i,em")) next.italic = true;
        const color = colors.find(([, value]) => value && node.classList.contains(colorClass(value)));
        const size = sizes.find(([, value]) => node.classList.contains(sizeClass(value)));
        if (color) next.color = color[1];
        if (size) next.size = size[1];
        const href = node.getAttribute("href");
        if (node.nodeName === "A" && href && validLink(href)) next.href = href;
        for (const child of node.childNodes) visit(child, next);
      }
      visit(block, {});
      for (const [index, marker] of emojiMarkers) {
        const size = String(emojiSize(runs, index));
        if (marker.getAttribute("width") !== size) marker.setAttribute("width", size);
        if (marker.getAttribute("height") !== size) marker.setAttribute("height", size);
      }
      return paragraph;
    });
  }

  function imageType(bytes) {
    if (bytes[0] === 0x89 && String.fromCharCode(...bytes.slice(1, 8)) === "PNG\r\n\u001a\n") return "image/png";
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (/^GIF8[79]a$/.test(String.fromCharCode(...bytes.slice(0, 6)))) return "image/gif";
    return "";
  }

  async function imageID(bytes) {
    if (!window.crypto?.subtle) return window.sha256(bytes);
    const digest = await window.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function base64(bytes) {
    let contents = "";
    for (let index = 0; index < bytes.length; index += 8192) {
      contents += String.fromCharCode(...bytes.subarray(index, index + 8192));
    }
    return btoa(contents);
  }

  function buildEditor(field, stored, icon) {
    const legacy = String(field.value ?? "");
    const existing = stored?.version === 1 && Array.isArray(stored.paragraphs) ? stored : null;
    const images = { ...existing?.images };
    const element = document.createElement("div");
    element.className = "rich-card";
    const toolbar = document.createElement("div");
    toolbar.className = "rich-card-toolbar";
    toolbar.setAttribute("role", "toolbar");
    toolbar.setAttribute("aria-label", "Card body formatting");
    const panel = document.createElement("div");
    panel.id = "custom-card-format-panel";
    panel.className = "rich-card-panel";
    panel.hidden = true;
    const textbox = document.createElement("div");
    textbox.id = "config-rich-CustomTextCardBody";
    textbox.className = "rich-card-editor";
    textbox.setAttribute("role", "textbox");
    textbox.setAttribute("aria-multiline", "true");
    textbox.setAttribute("aria-labelledby", "config-label-CustomTextCardBody");
    textbox.setAttribute("aria-describedby", "config-help-CustomTextCardBody config-error-CustomTextCardBody");
    textbox.tabIndex = 0;
    element.append(toolbar, panel, textbox);
    const fallback = document.createElement("input");
    fallback.type = "hidden";
    fallback.value = legacy;
    const documentValue = document.createElement("input");
    documentValue.type = "hidden";
    documentValue.name = "CustomTextCardDocument";
    documentValue.id = "config-CustomTextCardDocument";
    documentValue.value = JSON.stringify(existing);
    const doNotNavigate = (event) => {
      const target = event.target instanceof Element && event.target.closest("a, img");
      if (target) {
        event.preventDefault();
        event.stopPropagation();
        if (target instanceof HTMLImageElement && event.type === "click") {
          const range = document.createRange();
          range.selectNode(target);
          editor.setSelection(range).focus();
        }
      }
    };
    textbox.addEventListener("click", doNotNavigate);
    textbox.addEventListener("auxclick", doNotNavigate);
    textbox.addEventListener("dragstart", (event) => event.preventDefault());
    textbox.addEventListener("drop", (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    textbox.addEventListener("beforeinput", (event) => {
      if (event.inputType === "insertLineBreak") {
        event.preventDefault();
        event.stopImmediatePropagation();
        editor.splitBlock(true);
        const range = editor.getSelection();
        const container = range.startContainer;
        if (container instanceof HTMLElement && range.startOffset === container.childNodes.length && container.lastChild?.nodeName === "BR") {
          const caret = document.createElement("br");
          caret.dataset.cardCaret = "";
          container.append(caret);
          editor.setSelection(range);
        }
      }
      if (event.inputType?.startsWith("format") && !["formatBold", "formatItalic"].includes(event.inputType)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
    let allowLocalMarkers = false;
    let plainPaste = false;
    textbox.addEventListener("paste", (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const rich = plainPaste ? "" : event.clipboardData?.getData("text/html");
      plainPaste = false;
      const value = event.clipboardData?.getData("text/plain") || "";
      if (rich && rich.length <= 65536) {
        const fragment = normalizeEditorHTML(rich, images, false);
        if (fragment.textContent.trim() || !value) {
          const container = document.createElement("div");
          container.append(fragment);
          editor.insertHTML(container.innerHTML, true);
          return;
        }
      }
      if (value) editor.insertPlainText(value.slice(0, 16384).replace(/\r\n?/g, "\n"), true);
    }, true);
    const editor = new Squire(textbox, {
      addLinks: false,
      undo: { documentSizeThreshold: 0, undoLimit: 75 },
      sanitizeToDOMFragment: (html) => normalizeEditorHTML(html, images, allowLocalMarkers)
    });
    const paragraphs = existing?.paragraphs || legacy.split(/\r\n?|\n/).map((line) => ({ runs: line ? [{ text: line }] : [] }));
    loadEditorBody(editor, bodyFragment(paragraphs, images));
    const initial = JSON.stringify(collectParagraphs(textbox, images, true));
    let error = "";
    function sync() {
      const paragraphs = collectParagraphs(textbox, images, true);
      const untouched = JSON.stringify(paragraphs) === initial;
      const runs = paragraphs.flatMap((paragraph) => paragraph.runs);
      const activeImages = Object.fromEntries(runs.filter((run) => run.image).map((run) => [run.image, images[run.image]]));
      const hasFormatting = paragraphs.some((paragraph) => paragraph.align) || runs.some((run) => run.emoji || run.image || run.bold || run.italic || run.href || run.color || run.size);
      const lines = paragraphs.map((paragraph) => paragraph.runs.map((run) => run.emoji ? seerrEmoji.label : run.image ? run.alt : run.text).join(""));
      const plain = lines.join("\n");
      const hasSignificantWhitespace = lines.some((line) => !line || /^\s|\s$| {2}|[\n\t]/.test(line));
      const document = (hasFormatting || hasSignificantWhitespace) && hasText(plain) ? { version: 1, paragraphs } : null;
      if (document && Object.keys(activeImages).length) document.images = activeImages;
      const nextFallback = untouched ? legacy : plain;
      const nextDocument = JSON.stringify(untouched ? existing : document);
      const textLimit = Number(field.max ?? 2000);
      const nextError = Array.from(nextFallback).length > textLimit ? "Use " + textLimit + " characters or fewer in the card body."
        : document && (paragraphs.length > 100 || runs.length > 500) ? "Use up to 100 paragraphs and fewer individual formatting changes."
          : new TextEncoder().encode(nextDocument).length > 880000 ? "Shorten the card’s links or remove an image before saving." : "";
      if (nextFallback === fallback.value && nextDocument === documentValue.value && nextError === error) return;
      if (fallback.value !== nextFallback) fallback.value = nextFallback;
      if (documentValue.value !== nextDocument) documentValue.value = nextDocument;
      error = nextError;
      fallback.dispatchEvent(new Event("input", { bubbles: true }));
    }

    let panelTrigger;
    function closePanel() {
      panel.hidden = true;
      panel.replaceChildren();
      panel.onkeydown = null;
      panelTrigger?.setAttribute("aria-expanded", "false");
      panelTrigger = null;
    }

    function openPanel(trigger, fill) {
      const same = panelTrigger === trigger;
      closePanel();
      if (same) return;
      panelTrigger = trigger;
      trigger.setAttribute("aria-expanded", "true");
      panel.hidden = false;
      fill();
      panel.querySelector("input, button")?.focus();
    }

    function group() {
      const wrapper = document.createElement("span");
      wrapper.className = "rich-card-tools";
      toolbar.append(wrapper);
      return wrapper;
    }

    function button(parent, label, content, action, expandable = false) {
      const control = document.createElement("button");
      control.type = "button";
      control.setAttribute("aria-label", label);
      control.title = label;
      control.append(content);
      if (expandable) {
        control.setAttribute("aria-controls", panel.id);
        control.setAttribute("aria-expanded", "false");
      }
      if (parent !== panel) control.addEventListener("mousedown", (event) => event.preventDefault());
      control.addEventListener("click", () => action(control));
      parent.append(control);
      return control;
    }

    function command(action) {
      closePanel();
      action();
      editor.focus();
      sync();
      refreshStates();
    }

    function toggle(tag) {
      if (editor.hasFormat(tag)) editor.changeFormat(null, { tag });
      else editor.changeFormat({ tag }, null);
    }

    function applyClass(tag, className) {
      editor.changeFormat(className ? { tag, attributes: { class: className } } : null, { tag });
    }

    function entry(label, type = "text") {
      const shell = document.createElement("label");
      const input = document.createElement("input");
      input.type = type;
      shell.append(document.createTextNode(label), input);
      panel.append(shell);
      return input;
    }

    function panelActions(label, save) {
      const actions = document.createElement("div");
      actions.className = "rich-card-panel-actions";
      panel.append(actions);
      const accept = button(actions, label, label, save);
      button(actions, "Cancel", "Cancel", () => { closePanel(); editor.focus(); });
      panel.onkeydown = (event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement && event.target.type !== "file") {
          event.preventDefault();
          accept.click();
        }
      };
      return actions;
    }

    function panelError() {
      const status = document.createElement("span");
      status.className = "rich-card-panel-error";
      status.setAttribute("role", "status");
      panel.append(status);
      return status;
    }

    function existingLink(range) {
      const closest = (node) => (node instanceof Element ? node : node.parentElement)?.closest("a");
      const link = closest(range.startContainer);
      return link && link === closest(range.endContainer) && textbox.contains(link) ? link : null;
    }

    function openLink(trigger) {
      const range = editor.getSelection().cloneRange();
      const current = existingLink(range);
      if (current) range.selectNodeContents(current);
      const selected = current?.textContent || editor.getSelectedText(range);
      openPanel(trigger, () => {
        const title = entry("Link text");
        title.value = selected.trim();
        const url = entry("URL", "url");
        url.value = current?.getAttribute("href") || "";
        url.placeholder = "https://";
        const message = panelError();
        const actions = panelActions(current ? "Update link" : "Add link", () => {
          const href = url.value.trim();
          const text = title.value.trim();
          if (!hasText(text) || !validLink(href)) {
            message.textContent = "Enter link text and an absolute HTTP or HTTPS URL.";
            (hasText(text) ? url : title).focus();
            return;
          }
          command(() => {
            editor.setSelection(range);
            if (text === selected && !range.collapsed) editor.makeLink(href, null, range);
            else if (current) {
              editor.saveUndoState(range);
              const inside = collectParagraphs({ childNodes: [current] }, images)[0].runs[0] || {};
              const replacement = renderedRun({ ...inside, text, href });
              current.replaceWith(replacement);
              range.setStartAfter(replacement);
              range.collapse(true);
              editor.setSelection(range);
            } else {
              editor.insertHTML(renderedRun({ text, href }).outerHTML);
            }
          });
        });
        if (current) button(actions, "Remove link", "Remove link", () => command(() => editor.setSelection(range).removeLink()));
        if (selected) queueMicrotask(() => url.focus());
      });
    }

    function openImage(trigger) {
      const range = editor.getSelection().cloneRange();
      openPanel(trigger, () => {
        const file = entry("Local image (PNG, JPEG or GIF, up to 128 KiB)", "file");
        file.accept = "image/png,image/jpeg,image/gif";
        const alt = entry("Image description");
        const message = panelError();
        panelActions("Insert image", async (accept) => {
          const source = file.files[0];
          const description = alt.value.trim();
          if (!source || source.size < 6 || source.size > imageLimit) {
            message.textContent = "Choose a PNG, JPEG or GIF up to 128 KiB.";
            file.focus();
            return;
          }
          if (!hasText(description) || /\p{Control}/u.test(description) || Array.from(description).length > 160) {
            message.textContent = "Enter an image description of 1 to 160 characters.";
            alt.focus();
            return;
          }
          accept.disabled = true;
          try {
            const bytes = new Uint8Array(await source.arrayBuffer());
            if (!textbox.isConnected || !panel.contains(accept)) return;
            const type = imageType(bytes);
            if (!type) throw new Error("Choose a PNG, JPEG or GIF image.");
            const id = await imageID(bytes);
            if (!textbox.isConnected || !panel.contains(accept)) return;
            const active = new Set(collectParagraphs(textbox, images).flatMap((paragraph) => paragraph.runs).map((run) => run.image).filter(Boolean));
            if (active.size >= 3 && !active.has(id)) throw new Error("Use up to three different images in this card.");
            images[id] = { type, data: base64(bytes) };
            command(() => {
              editor.setSelection(range);
              allowLocalMarkers = true;
              try { editor.insertHTML(imageMarker(id, description).outerHTML); }
              finally { allowLocalMarkers = false; }
            });
          } catch (cause) {
            message.textContent = cause.message || "This image could not be read.";
          } finally {
            accept.disabled = false;
          }
        });
      });
    }

    function openEmoji(trigger) {
      const range = editor.getSelection().cloneRange();
      openPanel(trigger, () => {
        const search = entry("Search emoji", "search");
        search.autocomplete = "off";
        search.spellcheck = false;
        const results = document.createElement("div");
        results.id = "custom-card-emoji-results";
        results.className = "rich-card-emoji-grid";
        results.setAttribute("role", "group");
        results.setAttribute("aria-label", "Emoji results");
        search.setAttribute("aria-controls", results.id);
        const status = document.createElement("small");
        status.className = "rich-card-emoji-status";
        status.setAttribute("role", "status");
        panel.append(results, status);

        let choices = [seerrEmoji];
        let catalogStatus = "Loading emoji…";
        function showResults() {
          const rawQuery = search.value.trim();
          const input = emojiSearchText(rawQuery);
          const shortcodeOnly = input.startsWith(":");
          const query = input.replace(/^:+|:+$/g, "");
          const terms = query.split(/\s+/);
          const matches = [];
          for (const choice of choices) {
            const exactSymbol = choice.symbol === rawQuery;
            const exact = query && choice.tags.find((tag) => tag.toLowerCase() === query);
            const prefix = query && choice.tags.find((tag) => tag.toLowerCase().startsWith(query));
            if (query && !exactSymbol && !exact && !prefix && (shortcodeOnly || !terms.every((term) => choice.search.includes(term)))) continue;
            const tag = exact || prefix || choice.tags.find((tag) => tag.toLowerCase().includes(query)) || choice.tags[0];
            matches.push({ choice, tag, rank: exactSymbol ? 0 : exact ? 1 : prefix ? 2 : 3 });
          }
          if (query) matches.sort((left, right) => left.rank - right.rank);
          results.classList.toggle("tagged", Boolean(input));
          const contents = document.createDocumentFragment();
          for (const { choice, tag } of matches) {
            const preview = document.createDocumentFragment();
            if (choice.id) {
              const image = emojiMarker();
              image.alt = "";
              preview.append(image);
            } else preview.append(choice.symbol);
            if (input && tag) {
              const shortcode = document.createElement("span");
              shortcode.className = "rich-card-emoji-tag";
              shortcode.textContent = `:${tag}:`;
              preview.append(shortcode);
            }
            const label = input && tag ? `${choice.label} :${tag}:` : choice.label;
            const option = button(contents, label, preview, () => command(() => {
              editor.setSelection(range);
              if (!choice.id) {
                editor.insertPlainText(choice.symbol);
                return;
              }
              allowLocalMarkers = true;
              try { editor.insertHTML(emojiMarker().outerHTML); }
              finally { allowLocalMarkers = false; }
            }));
            option.tabIndex = contents.childElementCount === 1 ? 0 : -1;
          }
          results.replaceChildren(contents);
          results.scrollTop = 0;
          status.textContent = catalogStatus || (matches.length ? `${matches.length} emoji` : "No matching emoji");
        }

        search.addEventListener("input", showResults);
        search.addEventListener("keydown", (event) => {
          if (!results.firstElementChild || !["ArrowDown", "Enter"].includes(event.key)) return;
          event.preventDefault();
          if (event.key === "Enter") results.firstElementChild.click();
          else results.firstElementChild.focus();
        });
        results.addEventListener("keydown", (event) => {
          const current = event.target;
          if (!(current instanceof HTMLButtonElement)) return;
          const position = Array.prototype.indexOf.call(results.children, current);
          const columns = getComputedStyle(results).gridTemplateColumns.split(" ").filter((width) => parseFloat(width) > 0).length;
          const destination = { ArrowLeft: position - 1, ArrowRight: position + 1, ArrowUp: position - columns, ArrowDown: position + columns, Home: 0, End: results.childElementCount - 1 }[event.key];
          if (destination === undefined) return;
          event.preventDefault();
          if (event.key === "ArrowUp" && destination < 0) {
            search.focus();
            return;
          }
          results.children[destination]?.focus();
        });
        results.addEventListener("focusin", (event) => {
          const current = results.querySelector('button[tabindex="0"]');
          if (current) current.tabIndex = -1;
          event.target.tabIndex = 0;
        });
        showResults();
        searchableEmoji().then((catalog) => {
          if (!panel.contains(results)) return;
          choices = catalog;
          catalogStatus = "";
          showResults();
        }, () => {
          catalogStatus = "Close and reopen the picker to retry loading emoji.";
          if (panel.contains(results)) status.textContent = catalogStatus;
        });
      });
    }

    const basic = group();
    const bold = button(basic, "Bold", icon("format-bold"), () => command(() => toggle("B")));
    const italic = button(basic, "Italic", icon("format-italic"), () => command(() => toggle("I")));
    const link = button(basic, "Add or edit link", icon("format-link"), openLink, true);
    link.setAttribute("aria-keyshortcuts", "Control+K Meta+K");
    const style = group();
    const color = button(style, "Text color", icon("format-color"), (trigger) => openPanel(trigger, () => {
      for (const [label, value] of colors) {
        const choice = button(panel, label, label, () => command(() => applyClass("SPAN", value ? colorClass(value) : "")));
        if (value) choice.classList.add(colorClass(value));
      }
    }), true);
    const sizeButtons = sizes.map(([label, value]) => button(style, label + " text", value[0].toUpperCase() + value[1], () =>
      command(() => applyClass("SMALL", value === "md" ? "" : sizeClass(value)))));
    const align = group();
    const alignButtons = alignments.map(([label, value]) => button(align, "Align " + label.toLowerCase(), icon("format-align-" + value), () =>
      command(() => editor.forEachBlock((block) => {
        block.classList.remove(...alignments.map(([, choice]) => alignClass(choice)));
        if (value !== "left") block.classList.add(alignClass(value));
      }, true))));
    const insert = group();
    button(insert, "Insert emoji", icon("format-emoji"), openEmoji, true);
    button(insert, "Insert image", icon("format-image"), openImage, true);
    button(insert, "Clear formatting", icon("format-clear"), () => command(() => {
      const range = editor.getSelection();
      if (range.collapsed) range.selectNodeContents(textbox);
      editor.removeAllFormatting(range);
      editor.forEachBlock((block) => block.classList.remove(...alignments.map(([, value]) => alignClass(value))), false, range);
    }));
    const history = group();
    const undo = button(history, "Undo", icon("format-undo"), () => command(() => editor.undo()));
    const redo = button(history, "Redo", icon("format-redo"), () => command(() => editor.redo()));
    undo.disabled = redo.disabled = true;
    editor.addEventListener("undoStateChange", ({ detail: { canUndo, canRedo } }) => {
      undo.disabled = !canUndo;
      redo.disabled = !canRedo;
    });

    function refreshStates() {
      const range = editor.getSelection();
      bold.setAttribute("aria-pressed", String(editor.hasFormat("B")));
      italic.setAttribute("aria-pressed", String(editor.hasFormat("I")));
      link.classList.toggle("rich-card-active", editor.hasFormat("A"));
      color.classList.toggle("rich-card-active", colors.some(([, value]) => value && editor.hasFormat("SPAN", { class: colorClass(value) })));
      const styledSize = sizes.find(([, value]) => editor.hasFormat("SMALL", { class: sizeClass(value) }))?.[1] || "md";
      sizeButtons.forEach((item, index) => item.setAttribute("aria-pressed", String(sizes[index][1] === styledSize)));
      const active = new Set();
      editor.forEachBlock((block) => {
        active.add(alignments.find(([, value]) => block.classList.contains(alignClass(value)))?.[1] || "left");
      }, false, range);
      alignButtons.forEach((item, index) => item.setAttribute("aria-pressed", String(active.size === 1 && active.has(alignments[index][1]))));
    }

    textbox.addEventListener("keydown", (event) => {
      const shortcut = (event.ctrlKey || event.metaKey) && !event.altKey;
      const key = event.key.toLowerCase();
      const unsupported = key === "u" || (event.shiftKey && /^Digit[5-9]$/.test(event.code));
      if (shortcut && (key === "k" || unsupported)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (key === "k") openLink(link);
      }
      if (shortcut && key === "v") plainPaste = event.shiftKey;
    }, true);
    textbox.addEventListener("keyup", (event) => {
      if (event.key.toLowerCase() === "v" || event.key === "Shift") plainPaste = false;
    });
    element.addEventListener("keydown", (event) => {
      if (panelTrigger && event.key === "Escape") {
        event.preventDefault();
        const trigger = panelTrigger;
        closePanel();
        trigger.focus();
      }
      if (!toolbar.contains(event.target) || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const items = Array.from(toolbar.querySelectorAll("button:not(:disabled)"));
      const index = items.indexOf(document.activeElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
        : (index + (event.key === "ArrowLeft" ? -1 : 1) + items.length) % items.length;
      event.preventDefault();
      items[next]?.focus();
    });
    editor.addEventListener("select", refreshStates);
    editor.addEventListener("pathChange", refreshStates);
    editor.addEventListener("input", sync);
    queueMicrotask(() => { if (element.isConnected) refreshStates(); });
    return { element, textbox, fallback, documentValue, get error() { return error; }, destroy: () => editor.destroy() };
  }

  window.TautWeeklyRichCard = { create: buildEditor, hasText };
})();
