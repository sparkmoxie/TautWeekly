"use strict";

// The module is inert until the authenticated Manager selects Reports.
window.TautWeeklyReports = (() => {
  let request, selectView, panel, instance, menu, more, remembered;
  const visible = () => !!panel && !panel.hidden && !document.getElementById("app-shell").hidden;

  function setup(api, navigateTo) {
    request = api;
    selectView = navigateTo;
    panel = document.getElementById("view-reports");
    menu = document.getElementById("manager-more");
    more = document.getElementById("more-nav");
    const phone = matchMedia("(max-width:550px)");
    const nav = more.parentElement;
    const buttons = Array.from(nav.querySelectorAll("[data-view]"));
    const extra = document.getElementById("extra-nav");
    const secondary = new Set(["schedule", "verification", "about"]);
    const arrange = () => {
      const focused = document.activeElement;
      const inNav = menu.contains(focused) || nav.contains(focused);
      if (menu.open) menu.close();
      for (const button of buttons) {
        (phone.matches && secondary.has(button.dataset.view) ? extra : nav).append(button);
      }
      more.hidden = !phone.matches;
      nav.append(more);
      markMore();
      if (inNav) {
        const target = nav.contains(focused) && !focused.hidden ? focused :
          phone.matches ? more : nav.querySelector(".active");
        target?.focus({ preventScroll: true });
      }
    };
    more.onclick = () => {
      more.focus({ preventScroll: true });
      menu.showModal();
      markMore();
      (extra.querySelector(".active") || extra.firstElementChild).focus({ preventScroll: true });
    };
    menu.addEventListener("close", markMore);
    menu.addEventListener("click", e => {
      if (e.target !== menu) return;
      const box = menu.getBoundingClientRect();
      if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) menu.close();
    });
    document.getElementById("dismiss-more").onclick = () => menu.close();
    phone.addEventListener("change", arrange);
    arrange();
    document.addEventListener("visibilitychange", () => instance?.visibility());
    window.addEventListener("pagehide", reset);
    window.addEventListener("pageshow", e => {
      if (e.persisted && visible()) navigate("reports", "", false);
    });
  }

  function markMore() {
    if (!more) return;
    const selected = menu.querySelector('[aria-current="page"] strong');
    more.classList.toggle("active", !!selected || menu.open);
    more.setAttribute("aria-expanded", String(menu.open));
    more.setAttribute("aria-label", selected ? "More, current page " + selected.textContent : "More");
  }

  function reset() {
    if (menu?.open) menu.close();
    instance?.dispose();
    instance = null;
    remembered = null;
  }

  function navigate(view, section, explicit) {
    if (menu?.open) menu.close();
    markMore();
    if (view !== "reports") {
      if (instance) remembered = instance.remember();
      instance?.dispose();
      instance = null;
      return;
    }
    if (!instance) {
      const root = panel.shadowRoot || panel.attachShadow({ mode: "open" });
      root.replaceChildren(document.getElementById("report-template").content.cloneNode(true));
      instance = mount(root, request, remembered);
      instance.open(section, explicit);
      remembered = null;
    } else {
      instance.jump(section);
      if (explicit && !section) instance.check();
    }
  }

  function mount(root, request, saved) {
    const $ = id => root.getElementById(id);
    const $$ = selector => Array.from(root.querySelectorAll(selector));
    const num = value => value.toLocaleString("en-US");
    const signal = new AbortController();
    const alive = () => !signal.signal.aborted && visible();
    const endpoint = "/api/v1/reports";
    const post = (name, body, requestSignal = signal.signal) => request(endpoint + "/" + name, {
      method: "POST", signal: requestSignal, body: JSON.stringify(body)
    });
    let version = "", scope = "", today = 0, updated = 0;
    let users = [], data = [], sessions = [], liveAvailable = false, playingDetail;
    let artwork = new Map();
    const badges = Object.fromEntries(["imdb", "rt_ripe", "rt_rotten", "rt_upright", "rt_spilled"]
      .map(name => [name, "/media/" + name + ".png"]));
    const report = $("reports");
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const reveal = el => el.scrollIntoView({ behavior: motion.matches ? "instant" : "smooth", block: "start" });

    // CSSOM keeps chart geometry and palette colors compatible with style-src 'self'.

    // Keep the existing select values, option groups and change handlers. The
    // popup lives outside the overflow-clipped chart and history containers.
    const reportOptions = document.createElement("div");
    reportOptions.id = "reportOptions";
    reportOptions.setAttribute("role", "listbox");
    const reportTip = document.createElement("div");
    reportTip.id = "reportTip";
    reportTip.setAttribute("role", "tooltip");
    reportOptions.hidden = reportTip.hidden = true;
    root.append(reportOptions, reportTip);
    let activeSelect, optionIndex, firstOption, searchPrefix = "", lastKeyTime = 0, tipTarget, openedAt;

    function dismissOptions() {
      if (!activeSelect) return;
      const trigger = activeSelect.parentElement;
      trigger.setAttribute("aria-expanded", "false");
      trigger.removeAttribute("aria-activedescendant");
      reportOptions.hidden = true;
      reportOptions.replaceChildren();
      activeSelect = firstOption = null;
      searchPrefix = "";
    }
    function hideHint() {
      if (!tipTarget) return;
      if (tipTarget.getAttribute("aria-describedby") === reportTip.id) tipTarget.removeAttribute("aria-describedby");
      tipTarget = null;
      reportTip.hidden = true;
      reportTip.replaceChildren();
    }
    function clearReportControls() {
      dismissOptions();
      hideHint();
    }
    function markOption(i) {
      const entries = reportOptions.querySelectorAll('[role="option"]');
      if (!entries[i]) return;
      entries[optionIndex]?.classList.remove("active");
      optionIndex = i;
      const entry = entries[i];
      entry.classList.add("active");
      activeSelect.parentElement.setAttribute("aria-activedescendant", entry.id);
      const top = entry.offsetTop - 6, bottom = top + entry.offsetHeight + 12;
      if (top < reportOptions.scrollTop) reportOptions.scrollTop = top;
      if (bottom > reportOptions.scrollTop + reportOptions.clientHeight) reportOptions.scrollTop = bottom - reportOptions.clientHeight;
    }
    function pickOption(i) {
      const select = activeSelect;
      dismissOptions();
      if (!select || !select.options[i] || i === select.selectedIndex) return;
      select.selectedIndex = i;
      select.dispatchEvent(new Event("change", {bubbles:true}));
    }
    function expandOptions(select) {
      clearReportControls();
      if (!select.length) return;
      activeSelect = select;
      firstOption = select.options[0];
      openedAt = window.scrollY;
      const trigger = select.parentElement;
      trigger.setAttribute("aria-expanded", "true");
      reportOptions.setAttribute("aria-label", select.getAttribute("aria-label"));
      let group;
      for (const option of select.options) {
        if (group !== option.parentElement && option.parentElement.tagName === "OPTGROUP") {
          group = option.parentElement;
          const heading = document.createElement("small");
          heading.textContent = group.label;
          heading.setAttribute("role", "presentation");
          reportOptions.append(heading);
        }
        const entry = document.createElement("div");
        entry.id = "reportOption" + option.index;
        entry.dataset.option = String(option.index);
        entry.setAttribute("role", "option");
        entry.setAttribute("aria-selected", String(option.selected));
        entry.textContent = option.label;
        reportOptions.append(entry);
      }
      const r = trigger.getBoundingClientRect();
      const above = r.top - 16, below = innerHeight - r.bottom - 16;
      const up = below < Math.min(293,select.length*43 + 16) && above > below;
      reportOptions.style.maxHeight = Math.min(293,up ? above : below) + "px";
      reportOptions.style.minWidth = Math.min(innerWidth-16,Math.max(178,r.width)) + "px";
      reportOptions.hidden = false;
      reportOptions.style.left = Math.max(8, Math.min(innerWidth - reportOptions.offsetWidth - 8, r.right - reportOptions.offsetWidth)) + "px";
      reportOptions.style.top = (up ? r.top - reportOptions.offsetHeight - 7 : r.bottom + 7) + "px";
      markOption(Math.max(0,select.selectedIndex));
    }
    reportOptions.onpointerdown = e => { if (e.pointerType !== "touch") e.preventDefault(); };
    reportOptions.onclick = e => {
      const entry = e.target.closest("[data-option]");
      if (entry) pickOption(+entry.dataset.option);
    };
    const reportSelects = ["lib","group","sort","stream"].map($);
    for (const select of reportSelects) {
      const wrapper = select.parentElement, trigger = document.createElement("div");
      trigger.className = wrapper.className + " reportSelect";
      trigger.tabIndex = 0;
      trigger.setAttribute("role", "combobox");
      trigger.setAttribute("aria-controls", reportOptions.id);
      trigger.setAttribute("aria-expanded", "false");
      trigger.setAttribute("aria-haspopup", "listbox");
      select.tabIndex = -1;
      select.setAttribute("aria-hidden", "true");
      trigger.append(...wrapper.childNodes);
      wrapper.replaceWith(trigger);
      trigger.onclick = () => {
        trigger.focus({preventScroll:true});
        if (activeSelect === select) dismissOptions();
        else expandOptions(select);
      };
      trigger.onkeydown = e => {
        if (e.ctrlKey || e.metaKey) return;
        const k = e.key;
        if (k === "Escape" || k === "Tab") { dismissOptions(); return; }
        if (k === "Enter" || k === " ") {
          e.preventDefault();
          if (activeSelect === select) pickOption(optionIndex);
          else expandOptions(select);
          return;
        }
        if (!["ArrowUp","ArrowDown","Home","End"].includes(k) && k.length !== 1) return;
        e.preventDefault();
        if (activeSelect !== select) expandOptions(select);
        if (!activeSelect) return;
        if (k === "Home") markOption(0);
        else if (k === "End") markOption(select.length-1);
        else if (k === "ArrowDown" || k === "ArrowUp") markOption(optionIndex + (k === "ArrowDown" ? 1 : -1));
        else {
          searchPrefix = (e.timeStamp-lastKeyTime > 600 ? "" : searchPrefix) + k.toLowerCase();
          lastKeyTime = e.timeStamp;
          markOption(Array.from(select.options).findIndex(o => o.label.toLowerCase().startsWith(searchPrefix)));
        }
      };
    }
    function syncReportControls() {
      if (tipTarget && !tipTarget.isConnected) hideHint();
      if (activeSelect && activeSelect.options[0] !== firstOption) dismissOptions();
      for (const select of reportSelects) {
        const name = [select.getAttribute("aria-label"), select.selectedOptions[0]?.label].filter(Boolean).join(", ");
        if (select.parentElement.getAttribute("aria-label") !== name) select.parentElement.setAttribute("aria-label", name);
      }
      // This also covers dynamically inserted ratings and status timestamps.
      for (const el of $$("[title]")) {
        el.dataset.rTip = el.getAttribute("title");
        el.removeAttribute("title");
      }
    }
    function hintFor(el) {
      if (el?.closest?.("[data-viewers]")) return null;
      return el?.closest?.("[data-r-tip],.ring,.split:not(:disabled)");
    }
    function showHint(el,e) {
      if (tipTarget === el) return;
      hideHint();
      if (!el || activeSelect) return;
      const text = el.dataset.rTip || el.getAttribute("aria-label")?.replace(". Show play history","\nShow play history");
      if (!text) return;
      tipTarget = el;
      openedAt = window.scrollY;
      const [label,...lines] = text.split("\n");
      reportTip.textContent = label;
      if (lines.length) {
        const detail = document.createElement("small");
        detail.textContent = lines.join("\n");
        reportTip.append(detail);
      }
      if (!el.hasAttribute("aria-describedby") && !el.hasAttribute("aria-label")) el.setAttribute("aria-describedby",reportTip.id);
      (el.closest("dialog") || root).append(reportTip);
      reportTip.hidden = false;
      const r = el.getBoundingClientRect(), w = reportTip.offsetWidth, h = reportTip.offsetHeight;
      const onArc = e.type === "pointerover" && el.matches(".ring");
      const x = onArc ? e.clientX : r.left + r.width/2;
      const above = (onArc ? e.clientY : r.top) - h - 11;
      const left = Math.max(8,Math.min(innerWidth - w - 8,x - w/2));
      reportTip.classList.toggle("below",above < 8);
      reportTip.style.left = left + "px";
      reportTip.style.top = (above < 8 ? (onArc ? e.clientY : r.bottom) + 11 : above) + "px";
      reportTip.style.setProperty("--pointer", Math.max(13,Math.min(w-13,x-left)) + "px");
    }
    const controlEvents = {signal:signal.signal};
    root.addEventListener("pointerover", e => {
      if (e.pointerType !== "touch") showHint(hintFor(e.target), e);
    }, controlEvents);
    root.addEventListener("pointerout", e => {
      if (e.pointerType !== "touch" && tipTarget && !tipTarget.contains(e.relatedTarget)) hideHint();
    }, controlEvents);
    root.addEventListener("focusin", e => {
      if (!e.target.matches(":focus-visible")) return;
      showHint(hintFor(e.target),e);
    }, controlEvents);
    root.addEventListener("focusout", hideHint, controlEvents);
    root.addEventListener("click", e => {
      const el = e.target.closest("[data-r-tap]");
      if (el) showHint(el,e); else hideHint();
    }, controlEvents);
    root.addEventListener("keydown", e => { if (e.key === "Escape") clearReportControls(); }, controlEvents);
    document.addEventListener("pointerdown", e => {
      const path = e.composedPath();
      if (activeSelect && !path.includes(activeSelect.parentElement) && !path.includes(reportOptions)) dismissOptions();
      if (!path.includes(tipTarget)) hideHint();
    }, {capture:true,signal:signal.signal});
    window.addEventListener("scroll", () => { if (openedAt !== window.scrollY) clearReportControls(); }, controlEvents);
    window.addEventListener("resize", clearReportControls, controlEvents);
    root.addEventListener("scroll", e => { if (e.target.contains(tipTarget) || e.target.contains(activeSelect)) clearReportControls(); }, {capture:true,signal:signal.signal});
    syncReportControls();


    function paintStyles() {
      for (const el of $$("[data-visual]")) {
        for (const part of el.dataset.visual.split(";")) {
          const i = part.indexOf(":");
          if (i < 0) continue;
          const key = part.slice(0, i);
          if (["--c","--t","--u","--delay","width","color","animation","animation-delay","grid-column","stroke-dasharray"].includes(key)) {
            el.style.setProperty(key, part.slice(i + 1));
          }
        }
        el.removeAttribute("data-visual");
      }
      syncReportControls();
    }
    function avatar(i) {
      const [, initials, color, id] = users[i];
      const fallback = id === "0" ? fallbackIcon : esc(initials);
      const path = `${endpoint}/avatar?id=${encodeURIComponent(id)}&version=${encodeURIComponent(version)}`;
      const img = id !== "0" && !window.TautWeeklyPreviewDemo && !failedPhotos.has(id)
        ? `<img loading="lazy" decoding="async" alt="" class="portrait" referrerpolicy="no-referrer" src="${esc(path)}">` : "";
      return `<span class="avatar" data-profile="${esc(id)}" aria-hidden="true" data-visual="--u:${color}"><span class="placeholder">${fallback}</span>${img}</span>`;
    }
    const failedPhotos = new Set();
    root.addEventListener("error", e => {
      const img = e.target;
      if (img.matches?.("img.portrait")) failedPhotos.add(img.parentElement.dataset.profile);
      if (img.matches?.("img.art")) {
        const item = artwork.get(img.dataset.art);
        if (item && item.image === img.getAttribute("src")) {
          item.image = "";
          item.expires = 0;
        }
      }
      if (img.matches?.("img.portrait,img.art")) img.remove();
    }, { capture:true, signal:signal.signal });

    function isKnown(i) { return users[i]?.[3] !== "0"; }
    const safeInt = (n, max) => Math.max(0, Math.min(Number.isSafeInteger(n) ? n : 0, max));
    const dayMillis = 86400000;
    const colors = ["#f8b83e","#73b4ff","#58d9ac","#ba9cfd","#ff917e","#9ed5ff","#e4a5db","#a2d47b"];
    function buildRows(rows, active) {
      const ids = new Map(users.map((u,i) => [u[3], i]));
      const output = [];
      for (const item of rows || []) {
        const d = active ? 59 : 59 + (Date.parse(item.day) - today) / dayMillis;
        if (!Number.isInteger(d) || d < 0 || d > 59) continue;
        const uid = String(item.userId || "0");
        const name = uid === "0" ? "Unknown" : item.user || "Unnamed user";
        if (!ids.has(uid)) {
          const initials = name.split(/\s+/).slice(0,2).map(w => Array.from(w)[0]).join("").toUpperCase();
          ids.set(uid, users.length);
          users.push([name, initials, uid === "0" ? grey : colors[users.length % colors.length], uid]);
        }
        const mediaId = String(item.mediaId || "");
        const m = ["movie","episode","track"].indexOf(item.type);
        if (m < 0) continue;
        if (mediaId && m !== 2 && !artwork.has(mediaId)) {
          artwork.set(mediaId, {id: mediaId, title:item.mediaTitle || item.title, kind:m, scores:[]});
        }
        const episodeId = m === 1 && item.episodeId !== mediaId ? String(item.episodeId || "") : "";
        if (episodeId && !artwork.has(episodeId)) {
          artwork.set(episodeId, {id: episodeId, parent:mediaId, title:item.episodeTitle, kind:3, scores:[]});
        }
        const hr=safeInt(item.hour,23),min=safeInt(item.minute,59);
        const type = streams.indexOf(item.stream);
        output.push({
          d, hr, min, started:Number(item.started)||0, at:d*1440+hr*60+min, u:ids.get(uid), m, mediaId, eventId:String(item.id),
          title:item.title || "Untitled", lib:item.library || "Unknown", s:type < 0 ? 3 : type,
          player:item.player || "Unknown", platform:item.platform || "Unknown", sec:safeInt(item.duration, 31536000),
          episodeId, season:item.season, episode:item.episode, episodeTitle:item.episodeTitle,
          percent:Number.isFinite(item.percentComplete)?Math.max(0,Math.min(100,item.percentComplete)):null,
          progress:safeInt(item.progress,31536000), playState:item.state,
          ...(active && {bandwidth:item.bandwidth,qualityProfile:item.qualityProfile,videoResolution:item.videoResolution,
            videoCodec:item.videoCodec,throttled:item.throttled})
        });
      }
      return output;
    }
    const paths={
      users:'M15 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M16 4a3.5 3.5 0 0 1 0 6.7M22 21v-2a4 4 0 0 0-3-3.8',
      database:'M4 5c0-4.5 16-4.5 16 0s-16 4.5-16 0v14c0 4.5 16 4.5 16 0V5M4 12c0 4.5 16 4.5 16 0', library:'M4 4v16M9 4v16M14 5l5-1 3 15-5 1z',down:'m6 9 6 6 6-6',up:'m6 15 6-6 6 6',left:'m15 6-6 6 6 6',right:'m9 6 6 6-6 6',arrow:'M4 12h16m-6-6 6 6-6 6',
      play:'M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0M10 8l6 4-6 4Z', clock:'M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0M12 6v6l4 2', bolt:'M13.5 2 4 14h7l-.5 8L20 10h-7z',lock:'M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2M7 10V7a5 5 0 0 1 10 0v3M12 14v3',search:'M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0m-2 6 5 5',close:'M6 6l12 12M6 18 18 6',chart:'M3 3v18h18M7 16v-5m5 5V5m5 11V8',grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',history:'M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2'
    };
    const icon=k=>`<svg class="ic" aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[k]}"/></svg>`;
    $$('[data-icon]').forEach(e=>e.innerHTML=icon(e.dataset.icon));
    const gold='#f8b83e',blue='#73b4ff',mint='#58d9ac',purple='#ba9cfd',coral='#ff917e',grey='#acb3ba';
    const fallbackIcon='<svg class="ic" aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21v-1a8 6 0 0 1 16 0v1"/></svg>';
    function decorateSeries(s){return state.group==='users'&&s.i>=0?avatar(s.i):`<i data-visual="color:${s.color}"></i>`}

    const streams=['Direct Play','Direct Stream','Transcode','Unknown'],streamColors=[mint,blue,coral,grey],media=['Movies','TV','Music'],mediaColors=[gold,blue,mint];
    const labels=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'],times=['12 AM','4 AM','8 AM','12 PM','4 PM','8 PM'];
    const date=d=>new Date(today+(d-59)*dayMillis),fmt=(d,full=false)=>date(d).toLocaleDateString('en-US',{month:'short',day:'numeric',...(full?{year:'numeric'}:{}),timeZone:'UTC'}),weekday=d=>(date(d).getUTCDay()+6)%7;
    const hour=h=>(h%12||12)+(h<12?' AM':' PM'),stamp=r=>`${r.hr%12||12}:${('0'+r.min).slice(-2)} ${r.hr<12?'AM':'PM'}`;
    const total=arr=>arr.reduce((sum,r)=>sum+r.sec,0),duration=sec=>{const n=Math.round(sec/60);return n>=60?`${Math.floor(n/60)}h${n%60?' '+n%60+'m':''}`:`${n}m`};
    const by=(a,f)=>Array.from(new Set(a.map(f))),arr=(n,f)=>Array.from({length:n},(_,i)=>f(i)),person=i=>`${avatar(i)}<span class="name">${esc(users[i][0])}</span>`;
    const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
    const state={period:30,users:[],group:'media',metric:'plays',lib:'',mediaId:'',episodeKey:'',knownOnly:false,day:null,slot:null,stream:'',query:'',selectedTitle:null,sort:'at',dir:-1,page:0};
    let current=[],daily=[],series=[],shown=[],bounds,hover=null,active=0,heatCursor=19,chartResize,resizeFrame;
    const unit=()=>state.metric==='plays'?'Plays':'Watch time',value=rows=>state.metric==='plays'?rows.length:total(rows)/3600,pretty=rows=>state.metric==='plays'?num(rows.length):duration(total(rows)),filtered=r=>(!state.users.length||state.users.includes(r.u))&&(!state.lib||state.lib===r.lib);
    function groupActivity(rows){
     const all=new Map();
     for(const r of rows){
      if(r.m!==0&&r.m!==1)continue;
      const item=artwork.get(r.mediaId);
      if(!item)continue;
      if(!all.has(item.id))all.set(item.id,{item,m:r.m,n:0,people:new Set(),rows:[],sec:0,recent:0});
      const a=all.get(item.id);a.rows.push(r);a.n++;a.sec+=r.sec;a.recent=Math.max(a.recent,r.at);
      if(users[r.u][3]!=='0')a.people.add(r.u);
     }
     const group=Array.from(all.values()),movies=group.filter(a=>a.m===0);
     const metric=state.metric==='time'?'sec':'n';
     const watched=(a,b)=>b[metric]-a[metric]||b.recent-a.recent||a.item.title.localeCompare(b.item.title);
     const popular=(a,b)=>b.people.size-a.people.size||watched(a,b);
     return [movies.slice().sort(watched),movies.filter(a=>a.people.size).sort(popular),group.filter(a=>a.m===1).sort(watched)];
    }


    function scoreBadges(item){
     const [critic,popcorn]=item.scores;
     if(!Number.isFinite(critic)&&!Number.isFinite(popcorn)&&Number.isFinite(item.rating)){
       const percent=Math.round(item.rating*10);
       return `<span class="scores"><span class="rating" title="Source rating" aria-label="Source rating ${percent}%"><span aria-hidden="true">★</span>${percent}%</span></span>`;
     }
     const mark=(key,text,name)=>`<span class="rating" title="${name} · ${text}" aria-label="${name} ${text}"><img alt="" src="${badges[key]}">${text}</span>`;
     if(item.kind===1)return Number.isFinite(critic)?`<span class="scores tvScore">${mark('imdb',critic.toFixed(1),'IMDb series rating out of 10')}</span>`:'';
     if(!Number.isFinite(critic)&&!Number.isFinite(popcorn))return "";
     return `<span class="scores">${Number.isFinite(critic)?mark(critic>=60?'rt_ripe':'rt_rotten',critic+'%','Rotten Tomatoes critics'):''}${Number.isFinite(popcorn)?mark(popcorn>=60?'rt_upright':'rt_spilled',popcorn+'%','Rotten Tomatoes audience'):''}</span>`;
    }

    function poster(item) {
      if (!item) return "";
      const image = item.image ? `<img loading="lazy" alt="" class="art" data-art="${esc(item.id)}" decoding="async" src="${esc(item.image)}">` : "";
      return `<span class="cover">${icon(item.kind?'grid':'play')}${image}</span>`;
    }
    let chosenPanel=0;
    const labelsByPanel=['Most watched movies','Most popular movies','Most watched TV shows'],tabNames=['Movies','Popular','TV shows'];

    // Expansion is local to the filter selection. Retain it across background refreshes.
    const expansion = new Map();
    const viewerRows = new Map();
    const episodeKey = r => JSON.stringify([r.mediaId,r.season,r.episode,r.episodeId||r.episodeTitle||r.title]);


    function progressIndicator(percent) {
      if (percent == null) return "";
      const label = `${percent}% watched`;
      return `<button type="button" class="playProgress" aria-label="${label}" data-r-tip="${label}" data-r-tap>
        <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="2"/>
        <circle cx="10" cy="10" r="4" fill="none" stroke="currentColor" stroke-width="8" pathLength="100" stroke-dasharray="${percent} 100" transform="rotate(-90 10 10)"/></svg></button>`;
    }

    function episodeScore(id) {
      const score = artwork.get(id)?.scores[0];
      return Number.isFinite(score) ? `<span class="rating episodeRating" aria-label="IMDb episode rating ${score} out of 10"><img src="${badges.imdb}" alt="">${score.toFixed(1)}</span>` : "";
    }

    // Keep each episode's audience separate from its show's audience. Repeat
    // plays count toward completion and time but never produce extra badges.
    function episodeRow(plays,label) {
      const r=plays[0], code=r.episode==null ? "" : `E${String(r.episode).padStart(2,"0")}`;
      const title=r.episodeTitle||r.title, key=episodeKey(r);
      const art=plays.find(p=>p.episodeId)?.episodeId || "";
      const caption=`${label} ${code} · ${title}`;
      const people=by(plays,p=>p.u).filter(isKnown);
      let fans="";
      if (people.length > 1) {
        viewerRows.set(key,plays);
        fans=`<button class="fanstack epFans" data-viewers="${esc(key)}" aria-expanded="false"
          aria-label="${esc(caption)}, ${people.length} viewers. View plays and watch time">
          ${people.slice(0,3).map(avatar).join('')}${people.length>3?`<span class="fanMore">+${people.length-3}</span>`:""}</button>`;
      }
      const known=plays.filter(p=>p.percent!=null);
      const finished=known.filter(p=>p.percent>=90).length;
      const viewers=people.length ? `${people.length} ${people.length===1?'viewer':'viewers'}` : 'No identified viewers';
      const summary=`${title}\n${plays.length} ${plays.length===1?'play':'plays'} · ${viewers} · ${duration(total(plays))}`+
        (known.length ? `\n${finished}/${known.length} finished (≥90% watched)` : '');
      return `<div class="episodeRow" data-people="${people.join(',')}" data-episode-art="${esc(art)}">
        <button class="episodeLink" data-episode="${esc(key)}" data-r-tip="${esc(caption)}&#10;View play history" aria-controls="history">
          <span class="epCode">${code}</span><span class="epName">${esc(title)}</span>
        </button>
        ${fans}<span class="epScore">${episodeScore(art)}</span>
        <button class="episodeNumber" aria-label="${esc(summary)}" data-r-tip="${esc(summary)}" data-r-tap><b>${pretty(plays)}</b></button>
      </div>`;
    }

    function audienceButtons(row,k,showTree) {
      const {item,people,rows}=row;
      if (!k || !people.size) return "";
      const viewers=[...people].sort((a,b)=>a-b);
      const count=viewers.length, id=esc(item.id), extra=count>4?`<span class="fanMore">+${count-4}</span>`:"";
      const summary=`<button class="fanstack" data-viewers="${id}" aria-expanded="false"
        aria-label="${esc(item.title)}, ${count} ${count===1?'viewer':'viewers'}. View plays and watch time">
        ${showTree?'':viewers.slice(0,4).map(avatar).join('')}${extra}</button>`;
      viewerRows.set(item.id,rows);
      if (!showTree) return summary;
      const buttons=viewers.slice(0,4).map(i=>{
        const plays=rows.filter(p=>p.u===i), who=users[i][0];
        const tip=`${who} · ${plays.length} ${plays.length===1?'play':'plays'} · ${duration(total(plays))}\nSelect to highlight episodes`;
        return `<button class="seriesViewer" data-who="${i}" data-r-tip="${esc(tip)}" data-r-tap
          aria-pressed="false" aria-label="${esc(item.title)}. Highlight episodes watched by ${esc(who)}">${avatar(i)}</button>`;
      });
      return `<span class="chooseViewer">${buttons.join("")}${extra?summary:""}</span>`;
    }

    // A pin survives a refresh by stable user ID. Array indices may change.
    let viewerPin=null;
    function highlightEpisodes(target) {
      for (const button of $$('#leader2 .seriesViewer')) {
        const selected=viewerPin && button.closest('.leader').dataset.media===viewerPin.media &&
          users[Number(button.dataset.who)]?.[3]===viewerPin.user;
        button.setAttribute("aria-pressed", String(!!selected));
        if (!target && selected) target=button;
      }
      const fold=target?.closest('.leader').querySelector('.showFold');
      const tree=fold && $(fold.getAttribute('aria-controls'));
      for (const row of $$('#leader2 .episodeRow')) {
        const active=tree?.contains(row);
        const match=active && row.dataset.people.split(',').includes(target.dataset.who);
        row.classList.toggle('lit',!!match);
        row.classList.toggle('dim',!!active&&!match);
      }
    }
    function setExpanded(button,open) {
      button.setAttribute('aria-expanded',String(open));
      $(button.getAttribute('aria-controls')).hidden=!open;
      expansion.set(button.dataset.fold,open);
    }
    function seriesDetails(group, index, open) {
      const seasons = new Map();
      for (const row of group.rows) {
        const season = row.season ?? -1;
        if (!seasons.has(season)) seasons.set(season, new Map());
        const episodes = seasons.get(season), key = episodeKey(row);
        if (!episodes.has(key)) episodes.set(key, []);
        episodes.get(key).push(row);
      }
      const id = group.item.id;
      const parts = [...seasons].sort(([a],[b])=>b-a);
      const details = parts.map(([number, episodes], j) => {
        const key = `${id}/${number}`;
        const rows = [...episodes.values()].sort(([a],[b])=>(b.episode??-1)-(a.episode??-1)||b.at-a.at);
        const label = number < 0 ? "Other episodes" : number ? `Season ${number}` : "Specials";
        const open = expansion.get(key) ?? j===0;
        const body = `episodes-${index}-${j}`;
        const limit = expansion.get(key+"/limit") || 12;
        return `<div class="seasonBlock">
          <button class="seasonHead" data-fold="${esc(key)}" aria-controls="${body}" aria-expanded="${open}">
            ${icon('right')}<span>${label}</span><b>${pretty(rows.flat())}</b>
          </button>
          <div class="seasonBody" id="${body}" ${open?'':'hidden'}>
          ${rows.slice(0,limit).map(plays=>episodeRow(plays,label)).join('')}
          ${rows.length>limit?`<button class="link moreEpisodes" data-more-episodes="${esc(key)}">Show more episodes</button>`:""}
          </div></div>`;
      }).join("");
      return `<div id="seasons-${index}" class="seasonTree" ${open?'':'hidden'}>${details}</div>`;
    }

    function topRow(row,k,index,grid) {
      const {item,people,n,sec}=row, pop=k===1, tv=k===2;
      const amount=pop?people.size:state.metric==='time'?duration(sec):n;
      const explanation=pop?`${amount} distinct users`:state.metric==='time'?`${amount} watched`:`${n} ${n===1?'play':'plays'}`;
      const tip=`${esc(item.title)} · ${esc(explanation)}&#10;View play history`;
      const id=esc(item.id);
      const showTree=tv&&row.rows.some(r=>r.episodeTitle || r.episode!=null);
      const open=expansion.get(item.id)??(grid||index===0);
      const audience=audienceButtons(row,k,showTree);
      const content=`<div class="leader" data-media="${id}" data-list="${k}" data-visual="--delay:${30*index}ms">
        <button class="mediaLink" data-r-tip="${tip}" aria-label="${esc(item.title)}, ${esc(explanation)}. View play history">
          <span class="ranknum">${index+1}</span>${poster(item)}
          <span class="filmText"><span class="filmName">${esc(item.title)}</span>${scoreBadges(item)}</span>
        </button>
        <span class="leaderCount">${audience}<button class="titleAmount" data-r-tip="${tip}" aria-label="${esc(item.title)}, ${esc(explanation)}. View play history"><b>${amount}</b></button></span>
        ${showTree?`<button class="showFold" aria-controls="seasons-${index}" aria-expanded="${open}" data-fold="${id}" aria-label="${esc(item.title)} seasons">${icon('down')}</button>`:""}
      </div>${showTree?seriesDetails(row,index,open):""}`;
      return grid ? `<section class="panel showCard" aria-label="${esc(item.title)}">${content}</section>` : content;
    }


    // Summary cards are computed on demand from the same filtered rows as the ranking.
    const summary = document.createElement("div");
    summary.className="audienceCard";
    summary.id="viewerSummary";
    summary.hidden=true;
    summary.setAttribute("role","tooltip");
    root.append(summary);
    let viewerTarget, viewerTimer, viewerScrollY, pinned=false;
    function closeViewers() {
      clearTimeout(viewerTimer);
      if(viewerTarget) {
        viewerTarget.removeAttribute('aria-describedby');
        if(viewerTarget.matches('.fanstack'))viewerTarget.setAttribute("aria-expanded","false");
      }
      viewerTarget=null;
      pinned=false;
      summary.hidden=true;
      summary.replaceChildren();
    }
    function showViewers(target,pin=false) {
      clearTimeout(viewerTimer);
      if(target===viewerTarget){pinned ||= pin;return;}
      closeViewers();
      const id=target.dataset.viewers;
      const rows=id?viewerRows.get(id):current.filter(r=>r.u===Number(target.dataset.user));
      if(!rows?.length)return;
      const totals=new Map();
      for(const row of rows) {
        const item=totals.get(row.u)||{i:row.u,n:0,sec:0};
        item.n++;item.sec+=row.sec;totals.set(row.u,item);
      }
      const list=[...totals.values()].sort((a,b)=>b.n-a.n||b.sec-a.sec);
      const metric=(n,sec)=>`${num(n)} ${n===1?'play':'plays'} · ${duration(sec)}`;
      const episode=target.classList.contains("epFans");
      const popular=episode||target.closest('[data-list="1"]');
      summary.innerHTML=(id?`<strong>${esc(episode ? rows[0].episodeTitle||rows[0].title : artwork.get(id)?.title)}</strong>`:"")+
        list.filter(({i})=>!popular||isKnown(i)).map(({i,n,sec})=>`<div class="row">${avatar(i)}<span>${esc(users[i][0])}</span><b>${metric(n,sec)}</b></div>`).join('');
      paintStyles();
      viewerTarget=target;pinned=pin;viewerScrollY=window.scrollY;
      target.setAttribute("aria-describedby",summary.id);
      if(id)target.setAttribute("aria-expanded","true");
      summary.hidden=false;
      const r=target.getBoundingClientRect(),w=summary.offsetWidth,h=summary.offsetHeight;
      const left=Math.max(8,Math.min(innerWidth-w-8,r.left+(r.width-w)/2));
      const top=r.top>=h+12?r.top-h-8:Math.min(innerHeight-h-8,r.bottom+8);
      summary.style.left=left+"px";
      summary.style.top=Math.max(8,top)+"px";
      summary.scrollTop=0;
    }
    const listen=(node,name,fn,options={})=>node.addEventListener(name,fn,{signal:signal.signal,...options});
    listen(root,'pointerover',e=>{
      if(e.pointerType==='touch')return;
      if(summary.contains(e.target)){clearTimeout(viewerTimer);return;}
      const target=e.target.closest('[data-viewers]');
      if(target)showViewers(target);
    });
    listen(root,'pointerout',e=>{
      if(pinned||!viewerTarget||e.pointerType==='touch')return;
      if(viewerTarget.contains(e.relatedTarget)||summary.contains(e.relatedTarget))return;
      if(viewerTarget.contains(e.target)||summary.contains(e.target))viewerTimer=setTimeout(closeViewers,180);
    });
    listen(root,'focusin',e=>{
      if(e.target.matches('[data-viewers]:focus-visible'))showViewers(e.target);
      else if(viewerTarget&&!viewerTarget.contains(e.target))closeViewers();
    });
    listen(root,'click',e=>{
      const target=e.target.closest('.fanstack');
      if(target)target===viewerTarget&&pinned?closeViewers():showViewers(target,true);
    });
    listen(root,'keydown',e=>{
      if(e.key==='Escape')closeViewers();
      if(viewerTarget && e.target===viewerTarget && summary.scrollHeight>summary.clientHeight){
        const dy={ArrowUp:-40,ArrowDown:40,PageUp:-summary.clientHeight,PageDown:summary.clientHeight}[e.key];
        if(dy){e.preventDefault();summary.scrollTop+=dy;}
      }
    });
    listen(document,'pointerdown',e=>{
      if(viewerTarget&&!e.composedPath().includes(viewerTarget)&&!e.composedPath().includes(summary))closeViewers();
    },{capture:true});
    listen(window,'resize',closeViewers);
    listen(window,'scroll',()=>{if(viewerTarget&&window.scrollY!==viewerScrollY)closeViewers()});
    listen(root,'scroll',e=>{if(viewerTarget&&e.target.contains(viewerTarget))closeViewers()},{capture:true});

    for (const event of ['pointerover','pointerout','focusin','focusout']) {
      listen($('leaders'),event,e=>{
        const button=e.target.closest('.seriesViewer');
        if (!button || e.pointerType==='touch' || button.contains(e.relatedTarget)) return;
        highlightEpisodes(event==='pointerover'||event==='focusin'?button:null);
      });
    }
    listen(root,'keydown',e=>{
      if (e.key==='Escape' && viewerPin) {viewerPin=null;highlightEpisodes();}
    });
    function selectPanel(k){
     chosenPanel=k;
     $$('#titlesMenu button').forEach(b=>b.setAttribute('aria-pressed',String(Number(b.dataset.pane)===k)));
     $$('#leaders .leaderPanel').forEach(p=>p.classList.toggle('chosen',Number(p.dataset.pane)===k));
    }

    function viewerTotals() {
      const plays=data.filter(filtered);
      // The server's timestamp is authoritative, including when the snapshot
      // is read in a different browser timezone. Older snapshots store minutes.
      const zone=$("asOf").dateTime.match(/(?:Z|[+-]\d\d:\d\d)$/)?.[0]||"Z";
      const localMidnight=Date.parse(date(59).toISOString().slice(0,10)+"T00:00:00"+zone);
      const recent=r=>r.started ? r.started*1000 : localMidnight+(r.at-59*1440)*60000;
      return [1,7,30,60].map((n,i)=>{
        const rows=plays.filter(r=>i?r.d>=60-n:recent(r)>updated-dayMillis&&recent(r)<=updated);
        return `<div class="viewerTotal"><span>${i?`Last ${n} days`:"Last 24 hours"}</span>
          <div><b>${num(rows.length)}</b> ${rows.length===1?"play":"plays"} <span>·</span> <strong>${duration(total(rows))}</strong></div></div>`;
      }).join("");
    }

    function viewerStats() {
      const viewer=$("viewerPanel"), i=state.users[0];
      const same=viewer.dataset.profile===users[i][3];
      const offset=same?$("recentList")?.scrollLeft:0;
      const position=same?$("deviceList")?.scrollTop:0;
      const players=new Map();
      for (const r of current) {
        const key=JSON.stringify([r.player,r.platform]);
        if (!players.has(key)) players.set(key,{player:r.player,platform:r.platform,count:0,seconds:0});
        const p=players.get(key);
        p.count++;
        p.seconds+=r.sec;
      }
      const devices=Array.from(players.values()).sort((a,b)=>b.count-a.count||b.seconds-a.seconds);
      const target=document.createElement("template");
      const recent=current.slice().sort((a,b)=>b.at-a.at||b.started-a.started).slice(0,12);
      const playerIcon=platform=>{
        if (/ios|iphone|android(?! tv)|phone|ipad/i.test(platform)) return '<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 18h2"/>';
        if (/chrome|firefox|web browser|windows|macos|safari/i.test(platform)) return '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v3M7 20h10"/>';
        return '<rect x="2" y="4" width="20" height="14" rx="3"/><path d="m7 18-2 3m12-3 2 3"/>';
      };
      target.innerHTML=`<section class="panel viewerSummary">
        <div class="viewerName">${avatar(i)}<div><h2>${esc(users[i][0])}</h2><small>Viewing history</small></div></div>
        <div id="viewerTotals">${viewerTotals()}</div></section>
        <div class="viewerGrid">
          <section class="panel devices"><div class="row spread"><h2>Player stats</h2><span class="unit">${state.period} days</span></div>
          <div id="deviceList" tabindex="0" role="group" aria-label="Players by play count">${devices.map((p,j)=>`<div class="deviceEntry">
          <span class="deviceIcon" data-visual="--u:${colors[(j+1)%colors.length]}"><svg viewBox="0 0 24 24" class="ic" aria-hidden="true">${playerIcon(p.platform)}</svg></span>
          <div><b title="${esc(p.player)}">${esc(p.player)}</b><small>${esc(p.platform)}</small></div>
          <div><b>${num(p.count)} ${p.count===1?"play":"plays"}</b><small>${duration(p.seconds)}</small></div></div>`).join("")||'<p class="empty">No plays in this period.</p>'}</div></section>
          <section class="panel recentPanel"><div class="row spread"><h2>Recently played</h2>
            <div class="row recentControls"><button type="button" aria-label="Previous titles" data-shift="-1">${icon('left')}</button>
            <button type="button" aria-label="Next titles" data-shift="1">${icon('right')}</button></div></div>
            <div id="recentList">${recent.map(r=>`<button type="button" class="recentPlay" data-media="${esc(r.mediaId)}" data-event="${esc(r.eventId)}" title="${esc(r.title)} · ${fmt(r.d)} · ${stamp(r)}">
              ${poster(artwork.get(r.mediaId)||{kind:r.m})}<b>${esc(r.title)}</b><small>${fmt(r.d)} · ${stamp(r)}</small></button>`).join("")||'<p class="empty">No recently played titles.</p>'}</div>
          </section>
        </div>`;
      if (same) retainCovers(viewer,target.content);
      viewer.replaceChildren(target.content);
      viewer.dataset.profile=users[i][3];
      const strip=$("recentList");
      strip.scrollLeft=offset||0;
      $("deviceList").scrollTop=position||0;
      strip.onscroll=updateArrows;
      updateArrows();
    }
    function updateArrows() {
      const strip=$("recentList");
      if (!strip) return;
      const at=strip.scrollLeft, end=strip.scrollWidth-strip.clientWidth;
      for (const b of $$(".recentControls button")) {
        b.disabled=b.dataset.shift==="1"?at>=end-1:at<=1;
      }
    }
    $("viewerPanel").onclick=e=>{
      const button=e.target.closest("button");
      if (!button) return;
      const strip=$("recentList");
      if (button.dataset.shift) {
        strip.scrollBy({left:Number(button.dataset.shift)*strip.clientWidth*.83,behavior:motion.matches?"instant":"smooth"});
      } else {
        const play=current.find(r=>r.eventId===button.dataset.event);
        if (play) showPlay(play);
      }
    };


    function topLists(){
     closeViewers();
     viewerRows.clear();
     const scroll=$('leader2')?.querySelector('.leaderRows')?.scrollTop || 0;
     const individual = state.users.length === 1 && isKnown(state.users[0]);
     $('viewerPanel').hidden = !individual;
     if (individual) {
       $('leaderSection').hidden=true;
       $('leaders').replaceChildren();
       $('titlesMenu').replaceChildren();
       viewerStats();
       return;
     }
     $('viewerPanel').replaceChildren();
     const groups=groupActivity(current);
     const visible=[0,1,2].filter(k=>groups[k].length || k===1&&groups[0].length);
     const node=$('leaderSection');node.hidden=!visible.length;node.dataset.count=visible.length;
     if(!visible.length){$('leaders').replaceChildren();$('titlesMenu').replaceChildren();return}
     if(!visible.includes(chosenPanel))chosenPanel=visible[0];
     $('titlesMenu').innerHTML=visible.map(k=>`<button data-pane="${k}" aria-controls="leader${k}">${tabNames[k]}</button>`).join('');
     const template=document.createElement('template');
     template.innerHTML=visible.map(k=>{
       const grid=k===2&&visible.length===1;
       const title=labelsByPanel[k],rows=groups[k].slice(0,grid?12:5),caption=k===1?'Users':state.metric==='time'?'Time':'Plays';
       const none=k===1?'No identified viewers in this selection.':'No matching plays in this selection.';
       const cols=rows.length===1?1:rows.length===2||rows.length===4?2:3;
       const controls=k===2&&rows.some(row=>row.rows.some(r=>r.episodeTitle||r.episode!=null))?
         '<div class="foldTools"><button data-fold-all="open">Expand all</button><button data-fold-all="close">Collapse all</button></div>':'';
       return `<section id="leader${k}" data-pane="${k}" class="panel leaderPanel${grid?' adaptive':''}" aria-labelledby="leadHeading${k}">
       <div class="row spread leadHead"><h2 id="leadHeading${k}">${title}</h2>${controls}<span class="unit">${caption}</span></div>
       <div class="leaderRows" data-cols="${cols}">${rows.map((row,i)=>topRow(row,k,i,grid)).join('')||`<div class="empty">${none}</div>`}</div></section>`;
     }).join('');
     for (const column of template.content.querySelectorAll(".leaderPanel")) {
       retainCovers($(column.id),column);
     }
     $('leaders').replaceChildren(template.content);
     selectPanel(chosenPanel);
     if(viewerPin)highlightEpisodes();
     const list=$('leader2')?.querySelector('.leaderRows');
     if(list){
       list.scrollTop=scroll;
       list.onscroll=requestArt;
     }
    }
    function openMedia(id,kind){
     clearHistory();state.mediaId=id;state.knownOnly=kind===1;
     historyTable();$('history').focus({preventScroll:true});reveal($('history'));
    }
    $('titlesMenu').onclick=e=>{const b=e.target.closest('button[data-pane]');if(b){selectPanel(Number(b.dataset.pane));requestArt()}};

    $('leaders').onclick=e=>{
      const button=e.target.closest('button');
      if(!button||button.matches('.fanstack'))return;
      const {fold,foldAll,episode,moreEpisodes,who}=button.dataset;
      if(who!=null){
        const leader=button.closest('.leader');
        viewerPin=button.getAttribute('aria-pressed')==='true'?null:{media:leader.dataset.media,user:users[Number(who)][3]};
        if(viewerPin)setExpanded(leader.querySelector('.showFold'),true);
        highlightEpisodes();
        requestArt();
      }else if(foldAll){
        for(const el of $$('#leader2 [data-fold]'))setExpanded(el,foldAll==='open');
        requestArt();
      }else if(fold){
        setExpanded(button,button.getAttribute('aria-expanded')!=='true');
        requestArt();
      }else if(moreEpisodes){
        const key=moreEpisodes+'/limit',limit=expansion.get(key)||12;
        expansion.set(key,limit+12);
        const season=button.closest('.seasonBody').id;
        topLists();paintStyles();requestArt();
        $(season).querySelectorAll('.episodeLink')[limit]?.focus();
      }else if(episode){
        const row=current.find(r=>r.m===1&&episodeKey(r)===episode);
        if(!row)return;
        clearHistory();
        state.mediaId=row.mediaId;
        state.episodeKey=episode;
        historyTable();$('history').focus({preventScroll:true});reveal($('history'));
      }else{
        const leader=button.closest('.leader');
        if(leader)openMedia(leader.dataset.media,Number(leader.dataset.list));
      }
    };


    function line(v,x,y){
     const p=v.map((a,i)=>[+x(i).toFixed(2),+y(a).toFixed(2)]);let path='M'+p[0];
     const slope=i=>{const a=p[i][1]-(p[i-1]||p[i])[1],b=(p[i+1]||p[i])[1]-p[i][1];return a*b<=0?0:2*a*b/(a+b)};
     for(let i=1;i<p.length;i++){
      const [a,b]=p[i-1],[c,d]=p[i],k=(c-a)/3;
      path+=` C${+(a+k).toFixed(2)},${+(b+slope(i-1)/3).toFixed(2)} ${+(c-k).toFixed(2)},${+(d-slope(i)/3).toFixed(2)} ${c},${d}`;
     }
     return path;
    }
    const gradient=(id,c,a)=>`<linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop stop-color="${c}" stop-opacity="${a}"/><stop offset="1" stop-color="${c}" stop-opacity="0.01"/></linearGradient>`;
    const titleSorts={plays:'Total plays',watch:'Watch time',viewers:'Active users',direct:'Direct Play'};
    function metrics(){
     const daysWithUsers=by(current.filter(r=>isKnown(r.u)),r=>r.d).length;
     const direct=current.filter(r=>r.s===0).length;
     const prev=data.filter(r=>r.d>=60-2*state.period&&r.d<60-state.period&&filtered(r));
     const stats=[['Total plays','play',gold,r=>r.length,num],['Watch time','clock',blue,total,duration],['Active users','users',purple,r=>by(r.filter(x=>isKnown(x.u)),x=>x.u).length,num],['Direct Play','bolt',mint,r=>r.length?r.filter(x=>!x.s).length/r.length*100:0,n=>current.length?n.toFixed(1)+'%':'—']];
     $('metrics').innerHTML=stats.map(([name,ic,c,calc,show],i)=>{
       const v=calc(current),old=calc(prev),diff=i===3?v-old:old?(v/old-1)*100:0,change=Math.round(diff*10)/10,
       secondary=[`${(v/state.period).toFixed(1)} plays per day`,`${duration(v/state.period)} per day`,`${daysWithUsers} ${daysWithUsers===1?"day":"days"} with users`,`${direct} direct ${direct===1?"play":"plays"}`][i],
       sub=state.period>30||!old||!current.length?secondary:i===2?`${v===old?'Same as':Math.abs(v-old)+(v>old?' more than':' fewer than')} prior ${state.period} days`:`<span class="delta ${change<0?'neg':''}">${change>0?'↑ ':change<0?'↓ ':''}${Math.abs(change)}${i===3?' pp':'%'}</span>vs prior ${state.period} days`,
       values=daily.map(calc),
       lo=Math.min(...values),hi=Math.max(...values),path=line(values,x=>x*96/(values.length-1)+2,y=>hi===lo?20:32-(y-lo)*28/(hi-lo));
       const key=Object.keys(titleSorts)[i];
       return `<button class="stat" data-order="${key}" aria-controls="history" title="Sort history by ${name} per title" data-visual="--c:${c}"><span class="row">${icon(ic)}${name}</span><strong data-amount="${v}">${show(v)}</strong><small>${sub}</small><svg aria-hidden="true" class="spark" viewBox="0 0 100 40" preserveAspectRatio="none">${gradient('sp'+i,c,'.26')}<path fill="url(#sp${i})" d="${path} L98,40 H2Z"/><path d="${path}" pathLength="1" fill="none" stroke="${c}" stroke-width="1.8" stroke-dasharray="1" data-visual="animation:draw .6s ease-out both" vector-effect="non-scaling-stroke"/></svg></button>`;
     }).join('');
    }

    function groupSeries() {
      const g=state.group;
      const collection=new Map();
      for (const row of current) {
        const i=g==='media'?row.m:g==='stream'?row.s:g==='users'?row.u:0;
        if (!collection.has(i)) {
          const name=g==='media'?media[i]:g==='stream'?streams[i]:g==='users'?users[i][0]:'All plays';
          const color=g==='stream'?streamColors[i]:g==='users'?users[i][2]:mediaColors[i];
          collection.set(i,{name,color,i,rows:[],buckets:arr(state.period,()=>[])});
        }
        const s=collection.get(i);
        s.rows.push(row);
        s.buckets[row.d-60+state.period].push(row);
      }
      series=Array.from(collection.values()).sort((a,b)=>a.i-b.i);
      // Bound the number of SVGs on large servers without losing any activity.
      if (g==='users' && series.length>8) {
        series.sort((a,b)=>value(b.rows)-value(a.rows));
        const others=series.splice(7);
        const buckets=arr(state.period,i=>others.flatMap(s=>s.buckets[i]));
        series.push({name:'Other users',i:-1,color:grey,buckets,rows:buckets.flat()});
      }
      $('legend').innerHTML=series.map(s=>`<span class="leg">${decorateSeries(s)}${esc(s.name)}</span>`).join('');
    }


    function chart(animate=true){
     const plot=$('plot'),w=plot.clientWidth,h=plot.clientHeight;
     if(!w||!h)return;
     const max=Math.max(1,...series.flatMap(s=>s.buckets.map(value))),inc=[.25,.5,1,2,3,4,5,6,8,10,12,15,20,25,30,40,50,100,200,500,1000].find(v=>(state.metric==='time'||v>=1)&&v*4>=max)||Math.ceil(max/4);
     const left=state.metric==='time'?41:23,right=18,top=15,bottom=h-29;
     const x=i=>left+(w-left-right)*i/(state.period-1),y=n=>bottom-(bottom-top)*n/(inc*4);
     bounds={left,right,w,h,x,y,top,bottom};hover=null;active=state.period-1;
     const marks=Math.min(state.period,Math.max(3,Math.floor(w/72)));
     const grid=arr(5,i=>`<line x1="${left}" y1="${y(i*inc)}" x2="${w-right}" y2="${y(i*inc)}" class="grid"/><text class="axis" x="${left-9}" y="${y(i*inc)+4}" text-anchor="end">${+(i*inc).toFixed(2)}${state.metric==='time'?'h':''}</text>`).join('')+arr(marks,k=>{const i=Math.round(k*(state.period-1)/(marks-1));return `<text class="axis" x="${x(i)}" y="${h-5}" text-anchor="${k===0?'start':k===marks-1?'end':'middle'}">${fmt(60-state.period+i)}</text>`}).join('');
     let shapes='',strokes='';
     series.forEach((s,k)=>{
        const d=line(s.buckets.map(value),x,y),end=x(state.period-1),color=s.color;
        shapes+=gradient('fill'+k,color,series.length>3?.105:.225)+`<path data-curve="area${s.i}" d="${d} L${end},${bottom} H${left}Z" fill="url(#fill${k})" data-visual="${animate?'animation:fade .58s ease both':''}"/>`;
        strokes+=`<path data-curve="line${s.i}" class="trace" pathLength="1" stroke="${color}" d="${d}" data-visual="${animate?`stroke-dasharray:1;animation:draw .72s cubic-bezier(.22,.7,.16,1) ${k*.055}s both`:''}"/>`;
        strokes+=`<circle data-curve="point${s.i}" cx="${end}" cy="${y(value(s.buckets.at(-1)))}" r="3.4" stroke="#151717" stroke-width="1.5" fill="${color}"/>`;
     });
     plot.innerHTML=`<svg class="plot" aria-hidden="true">${grid}${shapes}${strokes}<g class="hair" id="hair"></g></svg><div class="tip" id="tip" hidden></div>`+(series.length?'':'<div class="noPlot">No plays for these filters</div>');
     plot.setAttribute('aria-valuemax',state.period);plot.setAttribute('aria-valuenow',active+1);plot.setAttribute('aria-valuetext',activityText(active));
    }
    function activityText(i){return fmt(60-state.period+i)+', '+daily[i].length+' plays, '+duration(total(daily[i]))}
    function atPointer(e){
     const {w,left,right}=bounds;
     return Math.max(0,Math.min(state.period-1,Math.round((e.clientX-$('plot').getBoundingClientRect().left-left)/(w-left-right)*(state.period-1))));
    }
    function inspect(i){
     if(i===hover||!bounds)return;
     active=i;hover=i;
     const {x,y,top,bottom,w}=bounds,X=x(i),tip=$('tip');
     $('plot').setAttribute('aria-valuenow',i+1);$('plot').setAttribute('aria-valuetext',activityText(i));
     $('hair').innerHTML=`<line x1="${X}" x2="${X}" y1="${top}" y2="${bottom}" stroke="#939897" stroke-dasharray="4 3"/>`+series.map(s=>`<circle cx="${X}" cy="${y(value(s.buckets[i]))}" r="4.25" fill="${s.color}" stroke="#101111" stroke-width="2"/>`).join('');
     tip.innerHTML=`<b>${labels[weekday(60-state.period+i)]}, ${fmt(60-state.period+i)}</b>`+series.map(s=>`<div class="row spread"><span class="row">${decorateSeries(s)}${esc(s.name)}</span><b>${pretty(s.buckets[i])}</b></div>`).join('')+`<div class="row spread">Total <b>${pretty(daily[i])}</b></div>`;
     paintStyles();tip.hidden=false;tip.style.top='5px';tip.style.left=Math.max(0,Math.min(w-tip.offsetWidth,X+tip.offsetWidth+16<w?X+13:X-tip.offsetWidth-13))+'px';
    }
    function clearTip(){hover=null;if($('hair')){$('hair').replaceChildren();$('tip').hidden=true}}
    $('plot').onpointermove=e=>{if(e.pointerType!=='touch')inspect(atPointer(e))};
    $('plot').onpointerleave=clearTip;$('plot').onblur=clearTip;
    $('plot').onfocus=()=>{if($('plot').matches(':focus-visible'))inspect(active)};
    $('plot').onkeydown=e=>{
     const k=e.key;if(k==='Enter'||k===' '){e.preventDefault();drill(60-state.period+active,null);return}
     if(k==='Escape'){clearTip();return}
     if(!['Home','End','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(k))return;
     e.preventDefault();inspect(k==='Home'?0:k==='End'?state.period-1:Math.min(state.period-1,Math.max(0,active+(['ArrowLeft','ArrowDown'].includes(k)?-1:1))));
    };
    $('plot').onclick=e=>drill(60-state.period+atPointer(e),null);
    function titleRanking(){
      const groups=new Map();
      for(const r of current){if(!groups.has(r.title))groups.set(r.title,[]);groups.get(r.title).push(r)}
      const titles=Array.from(groups,([title,rows])=>({title,rows})).sort((a,b)=>value(b.rows)-value(a.rows));
      $('rankTitle').textContent='Top titles';$('rankUnit').textContent=unit();
      $('ranking').innerHTML=titles.slice(0,5).map(({title,rows},j)=>`<button class="rank" data-title="${esc(title)}" data-visual="--u:${users[state.users[0]][2]}"><span class="titleRank">${j+1}</span><span class="rail"><span class="row spread"><span class="name">${esc(title)}</span><b>${pretty(rows)}</b></span><span class="bar"><span data-visual="width:${value(rows)*100/(value(titles[0].rows)||1)}%;animation-delay:${.055*j}s"></span></span></span></button>`).join('')||'<div class="empty">No matching titles.</div>';
      $('unknown').textContent=titles.length+' distinct title'+(titles.length===1?'':'s');
    }
    function ranking(){
     if(state.users.length===1)return titleRanking();
     const buckets = new Map();
     for (const row of current) {
       if (!isKnown(row.u)) continue;
       if (!buckets.has(row.u)) buckets.set(row.u, []);
       buckets.get(row.u).push(row);
     }
     const list=$('ranking'),scroll=report.classList.contains('synced')?list.scrollTop:0;
     const sorted = Array.from(buckets, ([i,rows]) => ({u:users[i],i,rows,amount:value(rows)}))
       .sort((a,b)=>b.amount-a.amount);
     $('rankTitle').textContent=state.users.length?'Selected users':'Top users';$('rankUnit').textContent=unit();
     list.innerHTML=sorted.map(({u,i,rows,amount},j)=>`<button class="rank" data-viewers="" data-user="${i}" aria-label="Filter by ${esc(u[0])}, ${pretty(rows)} ${unit()}" data-visual="--u:${u[2]}">${avatar(i)}<span class="rail"><span class="row spread"><span class="name">${esc(u[0])}</span><b>${pretty(rows)}</b></span><span class="bar"><span data-visual="width:${amount*100/(sorted[0].amount||1)}%;animation-delay:${.055*Math.min(j,4)}s"></span></span></span></button>`).join('')||'<div class="empty">No named users in this selection.</div>';
     list.scrollTop=scroll;
     const unknown=current.filter(r=>!isKnown(r.u));$('unknown').textContent=unknown.length?`${pretty(unknown)} ${state.metric==='plays'?(unknown.length===1?'unidentified play':'unidentified plays'):'unidentified'}`:`${buckets.size} named ${buckets.size===1?"user":"users"}`;
    }
    const shades=['#252727','#4d3a17','#81591a','#af771a','#e69e24','#ffd26a'];
    $('steps').innerHTML=shades.map(c=>`<span class="step" data-visual="--t:${c}"></span>`).join('');
    function heat(){
     const buckets=arr(168,()=>[]);
     current.forEach(r=>buckets[weekday(r.d)*24+r.hr].push(r));
     const v=buckets.map(value),max=Math.max(...v),peak=v.indexOf(max);
     let cells='';
     const cap=i=>`${labels[Math.floor(i/24)]} · ${hour(i%24)} · ${state.metric==='time'?pretty(buckets[i]):buckets[i].length+(buckets[i].length===1?' play':' plays')}`;
     for(let i=0;i<168;i++){
      if(i%24===0)cells+=`<span class="day">${labels[i/24]}</span>`;
      const color=shades[v[i]===0?0:Math.ceil(Math.sqrt(v[i]/max)*5)];
      cells+=`<button class="box" tabindex="${i===heatCursor?0:-1}" data-slot="${i}" data-visual="--t:${color};animation-delay:${(i%24)*.012}s" aria-label="${cap(i)}" title="${cap(i)}"></button>`;
     }
     $('heatmap').innerHTML=cells+'<span></span>'+times.map(t=>`<span class="hr" data-visual="grid-column:span 4">${t}</span>`).join('');
     const label=max?'Peak hour · '+cap(peak):'No plays in this selection';
     $('heatHint').textContent=label;
     $('heatmap').onpointerover=e=>{if(e.target.dataset.slot)$('heatHint').textContent=cap(+e.target.dataset.slot)};
     $('heatmap').onpointerleave=()=>{$('heatHint').textContent=label};
     $('heatmap').onfocusin=e=>{if(e.target.dataset.slot){$('heatHint').textContent=cap(+e.target.dataset.slot);heatCursor=+e.target.dataset.slot}};
    }
    $('heatmap').onkeydown=e=>{
     const delta={ArrowUp:-24,ArrowDown:24,ArrowLeft:-1,ArrowRight:1}[e.key];if(!delta)return;
     e.preventDefault();const next=Math.max(0,Math.min(167,heatCursor+delta));
     $('heatmap').querySelector('[tabindex="0"]').tabIndex=-1;
     const b=$('heatmap').querySelector(`[data-slot="${next}"]`);b.tabIndex=0;b.focus();
    };
    $('heatmap').onclick=e=>{if(e.target.dataset.slot)drill(null,+e.target.dataset.slot)};
    function donut(){
     const wheel=$('wheel'),splits=$('splits'),all=value(current),stats=[];
     // Split each arc in two so a single stream can also cover a full circle.
     const point=t=>[75+61*Math.sin(2*Math.PI*t),75-61*Math.cos(2*Math.PI*t)].map(n=>n.toFixed(4)).join(' ');
     const path=(from,to)=>`M ${point(from)} A 61 61 0 0 1 ${point((from+to)/2)} A 61 61 0 0 1 ${point(to)}`;
     let arc='',offset=0,split='';
     streams.forEach((name,i)=>{
       const rows=current.filter(r=>r.s===i),portion=all?value(rows)/all:0,col=streamColors[i];
       const amount=pretty(rows),share=all?(portion*100).toFixed(1)+'%':'-';
       const detail=`${name} · ${amount}${state.metric==='plays'?(rows.length===1?' play':' plays'):''} · ${share}`;
       const label=`${detail}. Show play history`;
       stats.push({amount,share,detail});
       if(portion){
         const end=offset+portion,gap=portion===1?0:Math.min(.004,portion*.12);
         arc+=`<g class="ring" data-segment="${i}" role="button" tabindex="0" aria-label="${label}" aria-controls="history">
          <path d="${path(offset,end)}" stroke="transparent" stroke-width="28" pointer-events="stroke"/>
          <path data-curve="ring${i}" class="arc" pathLength="100" d="${path(offset+gap,end-gap)}" stroke="${col}" stroke-width="14" pointer-events="none"/>
         </g>`;
         offset=end;
       }
       if(name!=="Unknown"||rows.length)split+=`<button class="split" data-stream="${i}" aria-label="${label}" aria-controls="history"${rows.length?'':' disabled'}><span><i data-visual="color:${col}"></i>${name}</span><b>${share}</b></button>`;
     });
     $('streamUnit').textContent=unit();
     wheel.innerHTML=`<svg viewBox="0 0 150 150" fill="none" role="group" aria-label="Stream type breakdown"><circle cx="75" cy="75" r="61" stroke="#282a2a" stroke-width="14"/>${arc}<text id="streamValue" x="75" y="76" fill="#f6f4ef" text-anchor="middle" font-weight="700"/><text id="streamShare" x="75" y="95" fill="#b3b4b1" text-anchor="middle" font-size="12"/></svg>`;
     if(!motion.matches&&!report.classList.contains('synced')&&wheel.animate)$$('#wheel .arc').forEach((el,i)=>{
       el.animate([{strokeDasharray:'0 100'},{strokeDasharray:'100 100'}],{duration:540,delay:80*i,fill:'both',easing:'cubic-bezier(.2,.72,.3,1)'});
     });
     splits.innerHTML=split;
     const items=$$('#wheel .ring,#splits .split'),rings=$$('#wheel .ring');
     const index=el=>el.dataset.segment??el.dataset.stream;
     const totalLabel=pretty(current);
     function highlight(el){
       const id=el&&index(el),stat=stats[id],amount=stat?.amount??totalLabel;
       for(const item of items)item.classList.toggle('is-active',index(item)===id);
       $('streamValue').textContent=amount;
       $('streamValue').setAttribute('font-size',Math.min(state.metric==='time'?18:26,148/amount.length));
       $('streamShare').textContent=stat?.share??unit();
       $('streamHint').textContent=stat?.detail??(current.length?'Select a stream type for play history':'No matching plays.');
     }
     const target=el=>el?.closest?.('.ring,.split:not(:disabled)');
     highlight(null);
     for(const item of items){
       item.onfocus=()=>highlight(item);
       item.onblur=e=>highlight(target(e.relatedTarget));
     }
     for(const parent of [wheel,splits]){
       parent.onpointerover=e=>highlight(target(e.target));
       parent.onpointerleave=()=>highlight(target(root.activeElement));
     }
     wheel.onclick=e=>{const ring=target(e.target);if(ring)drill(null,null,streams[index(ring)])};
     wheel.onkeydown=e=>{
       const pos=rings.indexOf(e.target);
       if(pos<0)return;
       if(e.key==='Enter'||e.key===' '){e.preventDefault();drill(null,null,streams[index(e.target)]);return}
       const step={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[e.key];
       if(step){e.preventDefault();rings[(pos+step+rings.length)%rings.length].focus()}
     };
    }


    const columns={u:'User',title:'Title',lib:'Library',player:'Player',platform:'Platform',s:'Stream',sec:'Duration',at:'Played'},pageSize=8;
    const sortBy=(r,k)=>k==='u'?users[r.u][0]:k==='s'?streams[r.s]:k==='platform'?r.platform:k==='lib'?r.lib:r[k];
    const sortOptions=choices=>Object.entries(choices).map(([id,label])=>`<option value="${id}">${label}</option>`).join('');
    $('sort').innerHTML=sortOptions(columns)+'<optgroup label="Per title">'+sortOptions(titleSorts)+'</optgroup>';
    // Group only the plays that survive the history filters, before pagination.
    // Keep every play accessible and order ties by most recent activity.
    const titleKey=r=>r.mediaId||JSON.stringify([r.lib,r.m,r.title]);
    let rankedTitles=[];
    function orderTitles(rows,key,dir){
      const groups=new Map();
      for(const row of rows){
        const id=titleKey(row);
        if(!groups.has(id))groups.set(id,{id,title:artwork.get(id)?.title||row.title,lib:row.lib,
          plays:0,watch:0,viewers:new Set(),direct:0,recent:0});
        const g=groups.get(id);
        g.plays++;g.watch+=row.sec;
        if(isKnown(row.u))g.viewers.add(row.u);
        if(row.s===0)g.direct++;
        g.recent=Math.max(g.recent,row.at);
      }
      for(const g of groups.values()){
        g.viewers=g.viewers.size;
        g.direct=100*g.direct/g.plays;
      }
      return Array.from(groups.values()).sort((a,b)=>dir*(a[key]-b[key])||b.recent-a.recent);
    }
    function titleRow(group,i){
      const values={plays:num(group.plays),watch:duration(group.watch),viewers:num(group.viewers),direct:group.direct.toFixed(1)+'%'};
      return `<tr><td><button class="titlebtn" data-ranked="${i}" aria-label="See plays for ${esc(group.title)}">${esc(group.title)}</button><small>${esc(group.lib)}</small></td>`+
       Object.entries(values).map(([key,value])=>`<td class="${key===state.sort?'titleTotal':''}" data-column="${key}" data-amount="${group[key]}"><span>${titleSorts[key]}</span>${value}</td>`).join('')+'</tr>';
    }
    function tag(name,action,userIndex){return `<button class="chip" data-clear="${action}" aria-label="Remove ${esc(name)} filter">${userIndex===undefined?'':avatar(userIndex)}${esc(name)}${icon('close')}</button>`}
    function historyTable(){
     if(viewerTarget && $("rows").contains(viewerTarget))closeViewers();
     const {day,slot,query,stream,sort,dir}=state;
     const perTitle=Object.hasOwn(titleSorts,sort);
     const table=$('rows').closest('table');
     table.classList.toggle('byTitle',perTitle);
     table.setAttribute('aria-label',perTitle?'Playback totals by title':'Individual plays');
     $('th').innerHTML='<tr>'+(perTitle?'<th scope="col">Title</th>':'')+Object.entries(perTitle?titleSorts:columns).map(([key,label])=>`<th scope="col" ${sort===key?`aria-sort="${dir>0?'ascending':'descending'}"`:''}><button data-sort="${key}">${label}<span aria-hidden="true">${sort===key?(dir===1?'↑':'↓'):'↕'}</span></button></th>`).join('')+'</tr>';
     $('sort').value=sort;$('reverse').textContent=dir===1?'Ascending ↑':'Descending ↓';
     for(const card of $$('#metrics [data-order]'))card.setAttribute('aria-pressed',String(card.dataset.order===sort));
     $('titleOrder').hidden=!perTitle&&!state.selectedTitle;
     $('recentOrder').textContent=perTitle?'Individual plays':'Back to titles';
     $('orderName').textContent=perTitle?'Ranked by title':state.selectedTitle?.title||'';
     const filter=query.trim().toLowerCase();
     shown=current.filter(r=>(!state.selectedTitle||titleKey(r)===state.selectedTitle.id)&&(!state.mediaId||r.mediaId===state.mediaId)&&(!state.episodeKey||episodeKey(r)===state.episodeKey)&&(!state.knownOnly||users[r.u][3]!=='0')&&(day===null||r.d===day)&&(slot===null||weekday(r.d)*24+r.hr===slot)&&(!stream||streams[r.s]===stream)&&(!filter||[r.title,users[r.u][0],r.lib,r.player,r.platform,streams[r.s],fmt(r.d)].join(' ').toLowerCase().includes(filter)));
     rankedTitles=perTitle?orderTitles(shown,sort,dir):[];
     if(!perTitle)shown.sort((a,b)=>{
       const x=sortBy(a,sort),y=sortBy(b,sort);return dir*(typeof x==='string'?x.localeCompare(y,'en',{numeric:true}):x-y)||b.at-a.at;
     });
     const n=perTitle?rankedTitles.length:shown.length, pages=Math.max(1,Math.ceil(n/pageSize));
     state.page=Math.min(pages-1,Math.max(0,state.page));
     const start=state.page*pageSize;
     $('count').textContent=num(shown.length);
     $('drill').hidden=!state.mediaId&&day===null&&slot===null&&!stream&&!filter;
     $('drill').innerHTML=(state.mediaId?tag((state.episodeKey ? shown[0]?.title || 'Selected episode' : artwork.get(state.mediaId)?.title || 'Selected title')+(state.knownOnly?' · Identified viewers':''),'media'):'')+(day!==null?tag(fmt(day,true),'day'):'')+(slot!==null?tag(labels[Math.floor(slot/24)]+' · '+hour(slot%24),'slot'):'')+(stream?tag(stream,'stream'):'')+'<button class="link" data-clear="history">Clear history filters</button>';
     const body=perTitle?rankedTitles.slice(start,start+pageSize).map((group,k)=>titleRow(group,start+k)).join(''):shown.slice(start,start+pageSize).map((r,k)=>`<tr data-play="${esc(r.eventId)}">
     <td><button class="person" data-viewers="" data-user="${r.u}" aria-label="Filter by ${esc(users[r.u][0])}">${person(r.u)}</button></td>
     <td><button class="titlebtn" data-index="${start+k}">${esc(r.title)}</button><small class="stacked">${esc(r.lib)}</small></td><td class="extra">${esc(r.lib)}</td>
     <td>${esc(r.player)}<small class="stacked">${esc(r.platform)}</small></td><td class="extra">${esc(r.platform)}</td><td class="streamText"><i data-visual="color:${streamColors[r.s]}"></i>${streams[r.s]}</td>
     <td><span class="playDuration">${duration(r.sec)}${progressIndicator(r.percent)}</span></td><td>${fmt(r.d)}<small>${stamp(r)}</small></td></tr>`).join('');
     $('rows').innerHTML=body||'<tr><td colspan="'+(perTitle?5:8)+'" class="empty">No matching plays. <button data-clear="reset" class="link">Reset filters</button></td></tr>';
     paintStyles();$('prev').disabled=state.page===0;$('next').disabled=state.page+1===pages;
     $('pageText').textContent=n?`${start+1}–${Math.min(n,start+pageSize)} of ${num(n)} ${perTitle?'titles':'plays'}`:perTitle?'0 titles':'0 plays';
     $('pageNo').textContent=`${state.page+1} / ${pages}`;
    }
    function clearHistory(){
     if(Object.hasOwn(titleSorts,state.sort))Object.assign(state,{sort:'at',dir:-1});
     Object.assign(state,{selectedTitle:null,mediaId:'',episodeKey:'',knownOnly:false,day:null,slot:null,stream:'',query:'',page:0});$('q').value='';$('stream').value='';
    }
    function drill(day,slot,stream=''){
     clearHistory();Object.assign(state,{day,slot,stream});$('stream').value=stream;historyTable();$('history').focus({preventScroll:true});reveal($('history'));
    }
    function showPlay(r){
     const art=artwork.get(r.mediaId);
     $('playInfo').innerHTML=(art?`<div class="mediaDetail">${poster(art)}<div><h3>${esc(r.title)}</h3>${r.m===1?episodeScore(r.episodeId):scoreBadges(art)}</div></div>`:`<h3>${esc(r.title)}</h3>`)+Object.entries({'User':users[r.u][0],'Library':r.lib,'Started':`${fmt(r.d)} · ${stamp(r)} server time`,'Watch time':duration(r.sec),'Player':r.player,'Platform':r.platform,'Stream type':streams[r.s]}).map(([k,v])=>`<div class="row spread"><span>${k}</span><b class="row">${k==='User'?avatar(r.u):''}${esc(v)}${k==='Watch time'?progressIndicator(r.percent):''}</b></div>`).join('')+`<div id="criticReviews"></div><button class="primary" data-user="${r.u}">Show ${esc(users[r.u][0])} activity</button>`;
     playingDetail=r;
     $('detail').showModal();
     updateDetail();
     requestArt();
    }
    function update(fresh=true,sync=false){
     if(fresh){expansion.clear();viewerPin=null;}
     $('reports').classList.toggle('synced',sync);
     if(fresh)clearHistory();
     current=data.filter(r=>r.d>=60-state.period&&filtered(r));
     daily=arr(state.period,()=>[]);current.forEach(r=>daily[r.d-60+state.period].push(r));
     $('rangeLabel').textContent=`${fmt(60-state.period)} – ${fmt(59,true)}`;
     $('lib').value=state.lib;$('group').value=state.group;
     $('userLabel').textContent=state.users.length===0?'All users':state.users.length===1?users[state.users[0]][0]:state.users.length+' users';
     $('applied').hidden=!state.users.length&&!state.lib;
     $('applied').innerHTML=state.users.map(i=>tag(users[i][0],'u'+i,i)).join('')+(state.lib?tag(state.lib,'library'):'')+'<button class="link" data-clear="reset">Reset filters</button>';
     for(const [id,v] of [['range',state.period],['metric',state.metric]])$$('#'+id+' button').forEach(b=>b.setAttribute('aria-pressed',String(v)===b.dataset.value));
     metrics();topLists();groupSeries();ranking();heat();donut();historyTable();chart(!sync);
     paintStyles();
     if(!sync)paintSessions();
     requestArt();
    }
    function picker(open=true){
     $('picker').hidden=!open;$('userBtn').setAttribute('aria-expanded',open);
     if(open){
      $('choices').innerHTML=users.map(([name],i)=>`<label>${person(i)}<input type="checkbox" value="${i}" ${state.users.includes(i)?'checked':''}></label>`).join('');
      paintStyles();$('choices').querySelector('input')?.focus({preventScroll:true});
     }
    }
    function applyUsers(ids,compare=false){
     state.users=ids.length>1&&ids.length===users.length?[]:ids;
     if(compare||state.users.length>1)state.group='users';else if(state.group==='users')state.group='media';
     picker(false);update();
    }
    function sortTable(k){
     state.dir=k===state.sort?-state.dir:Object.hasOwn(titleSorts,k)||k==='at'||k==='sec'?-1:1;
     if(Object.hasOwn(titleSorts,k))state.selectedTitle=null;
     state.sort=k;state.page=0;historyTable();
    }
    $('metrics').onclick=e=>{
      const card=e.target.closest('[data-order]');
      if(!card)return;
      sortTable(card.dataset.order);
      $('history').focus({preventScroll:true});reveal($('history'));
    };
    $('recentOrder').onclick=()=>{
      const back=state.selectedTitle;
      Object.assign(state,{selectedTitle:null,sort:back?.sort||'at',dir:back?.dir||-1,page:back?.page||0});
      historyTable();$('history').focus({preventScroll:true});
    };
    $('userBtn').onclick=()=>picker($('picker').hidden);
    $('compare').onclick=()=>{state.group='users';update(false);reveal($('reports'));picker(true)};
    $('done').onclick=()=>{applyUsers($$('#choices input:checked').map(b=>+b.value));$('userBtn').focus({preventScroll:true})};
    $('all').onclick=()=>{applyUsers([],state.group==='users');$('userBtn').focus({preventScroll:true})};
    root.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('picker').hidden){picker(false);$('userBtn').focus()}}, {signal:signal.signal});
    root.addEventListener('pointerdown',e=>{if(!e.target.closest('.popwrap')&&!$('picker').hidden)picker(false)}, {signal:signal.signal});
    root.addEventListener('click',e=>{
     const b=e.target.closest('button');if(!b)return;
     const {clear,user,index,sort,stream}=b.dataset;
     if(user!==undefined && e.pointerType==='touch' && b.hasAttribute('data-viewers') && e.target.closest('.avatar')){
       if(viewerTarget===b&&pinned)closeViewers();else showViewers(b,true);
       return;
     }
     if(user!==undefined){if($('detail').open)$('detail').close();applyUsers([+user]);reveal($('reports'))}
     if(b.dataset.title){clearHistory();$('q').value=state.query=b.dataset.title;historyTable();$('history').focus({preventScroll:true});reveal($('history'))}
     if(index!==undefined)showPlay(shown[+index]);
     if(b.dataset.ranked!==undefined){
       const {id,title}=rankedTitles[+b.dataset.ranked];
       const {sort,dir,page}=state;
       state.selectedTitle={id,title,sort,dir,page};
       sortTable('at');$('history').focus({preventScroll:true});reveal($('history'));
     }
     if(sort){sortTable(sort);$('th').querySelector('[aria-sort] button').focus({preventScroll:true})}
     if(stream!==undefined)drill(null,null,streams[+stream]);
     if(clear){
      if(clear==='history'){clearHistory();historyTable()}
      else if(clear==='media'){state.mediaId='';state.episodeKey='';state.knownOnly=false;state.page=0;historyTable()}
      else if(['day','slot','stream'].includes(clear)){state[clear]=clear==='stream'?'':null;$('stream').value=state.stream;state.page=0;historyTable()}
      else if(clear==='reset'){state.lib='';applyUsers([])}
      else if(clear==='library'){state.lib='';update()}
      else applyUsers(state.users.filter(i=>i!==+clear.slice(1)));
     }
    }, {signal:signal.signal});
    $('lib').onchange=e=>{state.lib=e.target.value;update()};
    $('group').onchange=e=>{state.group=e.target.value;groupSeries();chart();paintStyles()};
    $('metric').onclick=e=>{if(e.target.dataset.value){state.metric=e.target.dataset.value;update(false)}};
    $('range').onclick=e=>{if(e.target.dataset.value){state.period=+e.target.dataset.value;update()}};
    $('stream').onchange=e=>{state.stream=e.target.value;state.page=0;historyTable()};
    $('q').oninput=e=>{state.query=e.target.value;state.page=0;historyTable()};
    $('prev').onclick=()=>{state.page--;historyTable()};
    $('next').onclick=()=>{state.page++;historyTable()};
    $('sort').onchange=e=>sortTable(e.target.value);$('reverse').onclick=()=>sortTable(state.sort);
    const ease=t=>t*t*(3-2*t);
     function flash(el,color){
       if(!el||motion.matches||!el.animate)return;
       el.animate([{color:getComputedStyle(el).color},{color,offset:.2},{color,offset:.68},{color:getComputedStyle(el).color}],{duration:1550,easing:'ease-in-out'});
     }
     const numeric=/-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi;
     function curves(){
       const map=new Map($$('[data-curve]').map(el=>[el.dataset.curve,el]));
       $$('#metrics .spark path').forEach((e,i)=>map.set('spark'+i,e));
       return map;
     }
     function morph(from,to,attr,queue){
       const a=from.getAttribute(attr),b=to.getAttribute(attr);
       if(!a||!b||a===b||a.replace(numeric,'#')!==b.replace(numeric,'#'))return;
       const start=a.match(numeric).map(Number),end=b.match(numeric).map(Number);
       if(start.length!==end.length)return;
       queue.push(f=>{
         let i=0;
         to.setAttribute(attr,f===1?b:b.replace(numeric,()=>{const k=i++;return +(start[k]+(end[k]-start[k])*f).toFixed(3)}));
       });
     }
     const rowKey=e=>e.dataset.media?'media-'+e.dataset.list+'-'+e.dataset.media:e.dataset.play?'play-'+e.dataset.play:'rank-'+(e.dataset.title??e.dataset.user);
     const rowSet=()=>$$('.leader,.rank,#rows tr[data-play]');
     function rememberFocus(){
       const f=root.activeElement;
       if(!report.contains(f))return ()=>{};
       const row=f.closest('.leader,.rank,tr[data-play]'),key=row&&rowKey(row);
       const viewer=f.classList.contains("seriesViewer")?f.querySelector('.avatar').dataset.profile:null;
       const episode=f.closest('.episodeRow')?.querySelector('.episodeLink').dataset.episode;
       const attr=['episode','fold','fold-all','sort','order','ranked','slot','pane','stream','segment','clear'].find(a=>f.hasAttribute('data-'+a));
       return ()=>{
         if(f.isConnected)return;
         let match=key?rowSet().find(e=>rowKey(e)===key):attr?$$('[data-'+attr+']').find(el=>el.getAttribute('data-'+attr)===f.getAttribute('data-'+attr)):null;
         if(episode)match=$$('.episodeLink').find(b=>b.dataset.episode===episode)?.closest('.episodeRow')?.querySelector('.'+f.classList[0]);
         if(match?.classList.contains('leader'))match=viewer?[...match.querySelectorAll('.seriesViewer')].find(b=>b.querySelector('.avatar').dataset.profile===viewer):match.querySelector('.'+f.classList[0]);
         if(match?.tagName==='TR'&&f.classList.contains('playProgress'))match=match.querySelector('.playProgress');
         if(match?.tagName==='TR')match=match.querySelector(f.classList.contains('titlebtn')?'.titlebtn':'.person');
         (match||$('history')).focus({preventScroll:true});
       };
     }
     function refreshCharts(){
       const focus=rememberFocus(),tip=hover,selected=active;
       const before=$$('.stat strong'),prev=curves(),queue=[];
       const rows=new Map(rowSet().map(e=>[rowKey(e),{top:e.getBoundingClientRect().top,bar:e.querySelector('.bar span')?.style.width,count:e.querySelector('b')?.textContent}]));
       const oldHeat=$$('#heatmap .box').map(e=>e.style.getPropertyValue('--t'));
       update(false,true);focus();
       if(tip!==null)inspect(tip);
       else if(selected!==active){active=selected;$('plot').setAttribute('aria-valuenow',active+1);$('plot').setAttribute('aria-valuetext',activityText(active))}
       if(motion.matches)return;
       const easing='cubic-bezier(.2,.65,.22,1)';
       const minutes=n=>{const m=Math.round(n/60);return m>=60?Math.floor(m/60)+'h '+String(m%60).padStart(2,'0')+'m':m+'m'};
       const fmt=[n=>num(Math.round(n)),minutes,n=>num(Math.round(n)),n=>n.toFixed(1)+'%'];
       $$('.stat strong').forEach((node,i)=>{
         const old=before[i],start=+old.dataset.amount,end=+node.dataset.amount,final=node.textContent;
         if(old.textContent===final)return;
         const card=node.closest('.stat'),color=getComputedStyle(card).getPropertyValue('--c').trim();
         const light='inset 0 0 0 1px '+color+'b0, inset 0 0 32px '+color+'20';
         card.animate([{boxShadow:'none'},{boxShadow:light,offset:.21},{boxShadow:light,offset:.48},{boxShadow:'none'}],{duration:1750,easing:'ease-in-out'});
         if(i!==1)node.animate([{transform:'none',opacity:1},{transform:'translateY(-4px)',opacity:.58,offset:.49},{transform:'translateY(4px)',opacity:.58,offset:.51},{transform:'none',opacity:1}],{duration:1050,easing:'linear'});
         flash(node,color);
         const diff=end-start;
         if(diff&&old.textContent!=='–'&&old.textContent!=='—'){
           const badge=document.createElement('span');badge.className='updateNote';badge.setAttribute('aria-hidden','true');
           badge.textContent=(diff>0?'+':'−')+(i===3?Math.abs(Number(final.slice(0,-1))-Number(old.textContent.slice(0,-1))).toFixed(1)+' pp':i===1?duration(Math.abs(diff)):fmt[i](Math.abs(diff)))+[' play'+(Math.abs(diff)===1?'':'s'),' watched',' user'+(Math.abs(diff)===1?'':'s'),' Direct Play'][i];
           const small=card.querySelector('small'),normal=document.createElement('span');
           normal.className='comparison';normal.append(...small.childNodes);small.append(normal,badge);
           const timing={duration:2900,easing:'linear'};
           normal.animate([{opacity:1,transform:'none'},{opacity:0,transform:'translateY(-100%)',offset:.09},{opacity:0,transform:'translateY(100%)',offset:.90},{opacity:1,transform:'none'}],timing);
           const a=badge.animate([{opacity:0,transform:'translateY(100%)'},{opacity:1,transform:'none',offset:.10},{opacity:1,transform:'none',offset:.90},{opacity:0,transform:'translateY(-100%)'}],timing);
           a.onfinish=()=>badge.remove();
         }
         queue.push(f=>{const text=f===1?final:fmt[i](start+(end-start)*f);if(node.textContent!==text)node.textContent=text});
       });
       curves().forEach((el,id)=>{
         const prior=prev.get(id);
         if(!prior){el.animate([{opacity:0},{opacity:1}],{duration:700});return}
         for(const a of ['d','cy','stroke-dasharray','stroke-dashoffset'])morph(prior,el,a,queue);
       });
       for(const row of rowSet()){
         const old=rows.get(rowKey(row)),pos=row.getBoundingClientRect();
         if(!pos.height)continue;
         if(!old){row.animate([{opacity:.45,backgroundColor:'#e5a00d35'},{opacity:1,backgroundColor:'transparent'}],{duration:1450});continue}
         const dy=old.top-pos.top;
         if(Math.abs(dy)>2&&Math.abs(dy)<350)row.animate([{transform:`translateY(${dy}px)`},{transform:'none'}],{duration:740,easing});
         const bar=row.querySelector('.bar span');
         if(bar&&old.bar&&old.bar!==bar.style.width)bar.animate([{width:old.bar},{width:bar.style.width}],{duration:940,easing});
         const count=row.querySelector('b');if(count&&old.count!==count.textContent)flash(count,'#ffd05e');
       }
       $$('#heatmap .box').forEach((e,i)=>{
         const next=e.style.getPropertyValue('--t');
         if(next!==oldHeat[i])e.animate([{backgroundColor:oldHeat[i]},{backgroundColor:next}],{duration:900,easing});
       });
       const t=performance.now();
       const run=now=>{
         if(!alive()||!report.contains($('metrics'))||!report.classList.contains('synced'))return;
         const f=motion.matches||!canSync()?1:Math.min(1,Math.max(0,(now-t)/1050));
         queue.forEach(fn=>fn(ease(f)));if(f<1)frame=requestAnimationFrame(run);
       };
       cancelAnimationFrame(frame);run(t);
     }


    // Only hydrate visible leaders, active sessions and the selected play.
    // Metadata failures leave useful text and do not block the history table.
    let pendingArt = false, artQueued = false, cycle = 0;
    // Keep decoded covers mounted across a reorder. Never carry them across a
    // clear, a settings change, or a change of title for the same Plex key.
    function retainCovers(previous, next) {
      if (!previous) return;
      const covers = new Map();
      for (const img of previous.querySelectorAll("img.art")) {
        if (!img.naturalWidth) continue;
        if (!covers.has(img.dataset.art)) covers.set(img.dataset.art, []);
        covers.get(img.dataset.art).push(img);
      }
      for (const img of next.querySelectorAll("img.art")) {
        const prior = covers.get(img.dataset.art)?.pop();
        if (prior && artwork.get(img.dataset.art)?.image) img.replaceWith(prior);
      }
    }
    function requestArt() {
      if (!canSync() || busy || !version || artQueued || pendingArt) return;
      artQueued = true;
      queueMicrotask(loadArt);
    }
    let artFrame;
    listen(window,'scroll',()=>{
      if (artFrame || !$('leader2')?.classList.contains('adaptive')) return;
      artFrame=requestAnimationFrame(()=>{artFrame=0;if(alive())requestArt()});
    },{passive:true});
    function visibleMedia() {
      const ids = new Set();
      if (playingDetail) {
        ids.add(playingDetail.mediaId);
        if (playingDetail.episodeId) ids.add(playingDetail.episodeId);
      }
      for (const el of $$(".leader, .recentPlay")) {
        if (el.getClientRects().length) ids.add(el.dataset.media);
      }
      if (!$("sessions").hidden) {
        sessions.filter(filtered).slice(0,20).forEach(r => ids.add(r.mediaId));
      }
      const list = $('leader2')?.querySelector('.leaderRows');
      if (list && list.getClientRects().length) {
        const bounds = list.getBoundingClientRect();
        const grid = !!list.closest('.adaptive');
        for (const button of list.querySelectorAll('.episodeRow[data-episode-art]')) {
          if (!button.dataset.episodeArt || !button.getClientRects().length) continue;
          const rect = button.getBoundingClientRect();
          if (grid ? rect.top < innerHeight+120 && rect.bottom > -120 : rect.top < bounds.bottom+40 && rect.bottom > bounds.top-40) ids.add(button.dataset.episodeArt);
        }
      }
      const now=Date.now();
      return Array.from(ids).filter(id=>{
        const item=artwork.get(id);
        return item && item.attempt!==cycle && !(item.expires>now);
      }).slice(0,20);
    }
    async function loadArt() {
      artQueued=false;
      if (!canSync() || busy || pendingArt || !version) return;
      const ids = visibleMedia();
      if (!ids.length) return;
      const expected = version;
      pendingArt=true;
      // One attempt per refresh for misses. A failed or partial batch must
      // neither spin in finally nor mark missing items as loaded.
      const target=artwork;
      for (const id of ids) target.get(id).attempt=cycle;
      try {
        const response = await post("media",{ids,version});
        if (!alive() || version!==expected || artwork!==target) return;
        for (const row of response.items || []) {
          if (!ids.includes(row.id)) continue;
          const item = artwork.get(row.id);
          const url = String(row.poster || "");
          const local = url.startsWith(endpoint+"/poster?") && !url.includes("\\");
          const demo = window.TautWeeklyPreviewDemo && /^media\/[\w.-]+\.(?:jpg|webp|png)$/i.test(url);
          if (local || demo) item.image=url;
          item.scores = item.kind ? [row.imdb] : [row.critic,row.audience];
          item.rating = row.rating;
          item.reviews = row.reviews || [];
          // Fully matched cards follow the server's ten-minute cache window.
          // A title without a thumbnail can recover on the next refresh.
          item.expires = item.image || item.kind===3 ? Date.now()+600000 : 0;
        }
        for (const el of $$(".leader, .recentPlay")) {
          const item = artwork.get(el.dataset.media);
          if (!item || !ids.includes(item.id)) continue;
          if (!el.querySelector("img.art")) el.querySelector(".cover").outerHTML = poster(item);
          if (el.classList.contains("recentPlay")) continue;
          el.querySelector(".scores")?.remove();
          el.querySelector(".filmText").insertAdjacentHTML("beforeend", scoreBadges(item));
        }
        for (const button of $$(".episodeRow")) {
          const id = button.dataset.episodeArt;
          if (ids.includes(id)) button.querySelector(".epScore").innerHTML=episodeScore(id);
        }
        syncReportControls();
        updateDetail();
        for (const el of $$(".listening")) {
          const item=artwork.get(el.dataset.media);
          if (item && ids.includes(item.id) && !el.querySelector("img.art")) el.querySelector(".cover").outerHTML=poster(item);
        }
      } catch (err) {
        if (err.status === 409 && alive() && expected===version && !busy) invalidate();
      } finally {
        pendingArt=false;
        if (alive() && visibleMedia().length) requestArt();
      }
    }
    function updateDetail() {
      if (!playingDetail || !$("detail").open) return;
      const item = artwork.get(playingDetail.mediaId);
      if (!item) return;
      const heading=$("playInfo").querySelector(".mediaDetail");
      if (heading) heading.innerHTML=poster(item)+`<div><h3>${esc(playingDetail.title)}</h3>${playingDetail.m===1?episodeScore(playingDetail.episodeId):scoreBadges(item)}</div>`;
      $("criticReviews").innerHTML=(item.reviews||[]).filter(r=>r.text&&(r.author||r.source)).map(r=>
        `<blockquote><p>${esc(r.text)}</p><cite>${esc([r.author,r.source].filter(Boolean).join(" · "))}</cite></blockquote>`
      ).join("");
      paintStyles();
    }
    $("detail").addEventListener("close",()=>{playingDetail=null;$("playInfo").replaceChildren()});
    $("closePlay").onclick=()=>$("detail").close();
    function clock(t) {
      return [Math.floor(t/3600)||"",String(Math.floor(t/60)%60).padStart(2,"0"),String(t%60).padStart(2,"0")].filter(Boolean).join(":");
    }
    // A live read contains no history. Full refresh, clear and teardown take
    // priority even if an earlier request is still finishing on the server.
    const activityPeriod=5000;
    let activityTimer, clockTimer, activityRequest, nextActivity=0;
    const tracking=()=>canSync()&&version&&liveAvailable&&!$("sessions").hidden;
    // Bound projection from the last reported position, not the last poll.
    // Repeating a stalled player's offset must not extend the limit.
    function playbackMs(p,now){
      const reported=p.progress*1000;
      return p.playState==="playing"?Math.min(now-p.clockOrigin,reported+period):reported;
    }
    function observeSessions(rows){
      const now=performance.now();
      const previous=new Map(sessions.map(p=>[p.eventId,p]));
      nextActivity=now+activityPeriod;
      sessions=buildRows(rows,true);
      for(const p of sessions){
        if(p.playState!=="playing")continue;
        const old=previous.get(p.eventId);
        // Compare raw offsets to recognize rewinds. A duplicate or a late
        // forward sample should preserve the running clock, including fractions.
        const continuous=old?.playState==="playing"&&old.mediaId===p.mediaId&&
          old.episodeId===p.episodeId&&old.title===p.title&&p.progress>=old.progress;
        const position=continuous?Math.max(p.progress*1000,playbackMs(old,now)):p.progress*1000;
        p.clockOrigin=now-position;
      }
    }
    function stopActivity(){
      clearTimeout(activityTimer);
      clearTimeout(clockTimer);
      activityRequest?.abort();
      activityRequest=null;
    }
    function tickClocks(){
      clearTimeout(clockTimer);
      if(!tracking())return;
      const now=performance.now();
      const cells=$("sessionList").children;
      let delay=Infinity;
      sessions.filter(filtered).forEach((p,i)=>{
        const node=cells[i];
        if(!node||node.dataset.key!==p.eventId)return;
        const ms=playbackMs(p,now);
        const position=Math.floor(ms/1000);
        const n=p.sec?Math.min(position,p.sec):position;
        if(p.playState==="playing"&&(!p.sec||n<p.sec)&&ms<p.progress*1000+period){
          delay=Math.min(delay,1000-ms%1000);
        }
        const time=node.querySelector("time");
        if(time.dataset.seconds===String(n))return;
        time.dataset.seconds=n;
        time.textContent=clock(n)+(p.sec?" / "+clock(p.sec):"");
        node.querySelector(".playBar span").style.transform=`scaleX(${p.sec?n/p.sec:0})`;
      });
      if(Number.isFinite(delay))clockTimer=setTimeout(tickClocks,Math.ceil(delay));
    }
    function scheduleActivity(){
      if(!tracking()) {stopActivity();return;}
      clearTimeout(activityTimer);
      tickClocks();
      if(!busy&&!activityRequest)activityTimer=setTimeout(readActivity,Math.max(0,nextActivity-performance.now()));
    }
    async function readActivity(){
      if(!tracking()||busy||activityRequest||Date.now()-checked>=retry)return;
      const controller=activityRequest=new AbortController();
      try{
        const result=await post("activity",{scope,version},controller.signal);
        if(controller.signal.aborted||!tracking())return;
        if(result.scope!==scope||result.version!==version){invalidate();return;}
        liveAvailable=result.liveAvailable===true&&Array.isArray(result.sessions);
        observeSessions(liveAvailable?result.sessions:[]);
        paintSessions();
      }catch(err){
        if(controller.signal.aborted||!tracking())return;
        if(err.code==="reports-changed"){invalidate();return;}
        if(err.code==="reports-busy")return;
        liveAvailable=false;
        sessions=[];
        paintSessions();
      }finally{
        if(activityRequest===controller){
          activityRequest=null;
          nextActivity=performance.now()+activityPeriod;
          scheduleActivity();
        }
      }
    }
    function sessionDetails(p) {
      const parts=[];
      if(p.s!==3){
        const status=p.s===2&&p.throttled?" (throttled)":"";
        parts.push(`<span class="streamText"><i data-visual="color:${streamColors[p.s]}"></i>${streams[p.s]}${status}</span>`);
      }
      const profile=p.qualityProfile||"";
      const resolution=String(p.videoResolution||"").replace(/^(\d+)$/, "$1p").replace(/^4k$/i,"4K");
      const codec=String(p.videoCodec||"").toUpperCase().replace(/^H26([45])$/, "H.26$1");
      const quality=[profile,profile.toLowerCase().includes(resolution.toLowerCase())?"":resolution,codec].filter(Boolean).join(" ");
      if(quality)parts.push(`<span>${esc(quality)}</span>`);
      if(Number.isSafeInteger(p.bandwidth)&&p.bandwidth>0){
        const rate=p.bandwidth<1000?`${p.bandwidth} kbps`:`${Math.round(p.bandwidth/100)/10} Mbps`;
        parts.push(`<span>Bandwidth ${rate}</span>`);
      }
      return parts.length?`<div class="sessionStats">${parts.join("")}</div>`:"";
    }
    function paintSessions(animate=false) {
      const list=$("sessionList"),was=list.getBoundingClientRect().height;
      const old=new Map([...list.children].map(el=>[el.dataset.key,el]));
      const active=sessions.filter(filtered);
      const label=active.some(p=>p.playState!=="playing")?" active":" playing";
      $("nowLabel").textContent=liveAvailable?active.length+label:"Live unavailable";
      $("nowToggle").disabled=!liveAvailable;
      if(!liveAvailable){
        $("sessions").hidden=true;
        $("nowToggle").setAttribute("aria-expanded","false");
      }
      if($("sessions").hidden){stopActivity();list.replaceChildren();return;}
      const cells=active.map(p=>{
        const id=p.eventId,item=artwork.get(p.mediaId);
        const node=document.createElement("div");
        const status=p.playState==="playing"?"":p.playState==="paused"?"Paused":p.playState==="buffering"?"Buffering":"Status unknown";
        node.className="listening";node.dataset.key=id;node.dataset.media=p.mediaId;
        node.innerHTML=poster(item)+`<div class="details"><div class="row">${person(p.u)}<span class="device">${esc(p.platform)}${status?` · ${status}`:""}</span><time></time></div><b>${esc(p.title)}</b>${sessionDetails(p)}<div class="playBar"><span></span></div></div>`;
        retainCovers(old.get(id),node);
        return node;
      });
      list.replaceChildren(...(cells.length?cells:["No active streams for these filters."]));
      scheduleActivity();
      const height=list.getBoundingClientRect().height;
      if(animate&&!motion.matches&&was!==height){
        list.animate([{height:was+"px",overflow:"hidden"},{height:height+"px",overflow:"hidden"}],{duration:440,easing:"ease-out"});
      }
      paintStyles();
      requestArt();
    }
    $("nowToggle").onclick=()=>{
      const panel=$("sessions");panel.hidden=!panel.hidden;
      $("nowToggle").setAttribute("aria-expanded", String(!panel.hidden));
      paintSessions();
      if (!panel.hidden&&!motion.matches) panel.animate([{opacity:0,transform:"translateY(-5px)"},{opacity:1,transform:"none"}],{duration:260,easing:"ease-out"});
    };

    const refreshButton=$("refreshSnapshot");
    const period=30000;
    let busy=false, timer=0, retry=period, checked=0, frame=0, changed=false;
    const canSync=()=>alive()&&!document.hidden;
    const defaults={...state};
    const notice=text=>{
      $("reportNotice").textContent=text;
      $("reportNotice").hidden=!text;
    };
    function schedule() {
      clearTimeout(timer);
      if (version&&canSync()&&!busy) timer=setTimeout(()=>refresh(true),Math.max(0,retry-(Date.now()-checked)));
    }
    function setBusy(value) {
      busy=value;
      if(value)stopActivity();
      scheduleActivity();
      refreshButton.setAttribute("aria-busy",String(value));
      refreshButton.disabled=value;
      if (!value) requestArt();
      $("clearReport").disabled=value||!version;
      schedule();
    }
    function resetData() {
      expansion.clear();viewerRows.clear();viewerPin=null;closeViewers();
      clearReportControls();
      $("orderName").textContent="";$("titleOrder").hidden=true;
      rankedTitles=[];version="";scope="";updated=0;data=[];sessions=[];users=[];liveAvailable=false;
      clearTimeout(timer);
      saved=null;playingDetail=null;
      clearHistory();
      Object.assign(state,defaults);
      artwork=new Map();failedPhotos.clear();
      picker(false);
      for (const dialog of $$("dialog[open]")) dialog.close();
      $("reportData").hidden=true;
      for (const id of ["choices","playInfo","plot","viewerPanel","leaders","rows","ranking","applied","legend","metrics","drill","sessionList","titlesMenu"]) $(id).replaceChildren();
      $("lib").replaceChildren(new Option("All libraries",""));
      $("rangeLabel").textContent="Last 60 days";
      $("userLabel").textContent="All users";
      $("asOf").textContent="—";
      paintSessions();
    }
    function invalidate() {
      changed=true;
      resetData();
      notice("The saved configuration or snapshot has changed. Refresh to reload reports.");
    }
    function adopt(payload, live) {
      const oldVersion=version;
      const day=Date.parse(payload.today);
      if (scope&&scope!==payload.scope) resetData();
      scope=String(payload.scope||"");
      const nextVersion=String(payload.version||"");
      liveAvailable=live&&payload.liveAvailable!==false&&Array.isArray(payload.sessions);
      const newDay=day!==today;
      const ids=state.users.map(i=>users[i]?.[3]);
      version=nextVersion;
      today=day;
      updated=Date.parse(payload.updatedAt)||0;
      const stamp=String(payload.updatedAt||"").match(/T(\d\d):(\d\d):(\d\d)/);
      $("asOf").textContent=stamp?`${Number(stamp[1])%12||12}:${stamp[2]}:${stamp[3]} ${+stamp[1]<12?"AM":"PM"}`:"—";
      $("asOf").title=payload.updatedAt||"Not yet refreshed";
      $("asOf").dateTime=payload.updatedAt||"";
      if (!version) {
        resetData();scope=String(payload.scope||"");
        notice(scope?"No saved activity. Select Refresh to import up to 60 days of history.":"Save your Tautulli connection in Config before importing activity.");
        return;
      }
      if (!payload.unchanged || newDay || oldVersion!==version) {
        const previous=data.length;
        if (payload.unchanged&&!Array.isArray(payload.plays)) { invalidate();return; }
        const previousArt=artwork;
        artwork=new Map();users=[];
        data=buildRows(payload.plays,false);
        observeSessions(liveAvailable?payload.sessions:[]);
        for (const [id,item] of artwork) {
          const old=previousArt.get(id);
          if (!old || old.title!==item.title || old.kind!==item.kind || old.parent!==item.parent) continue;
          // Reuse only the exact same title within the active library scope.
          if (old.image?.startsWith(endpoint+"/poster?")) {
            old.image=endpoint+"/poster?"+new URLSearchParams({id,version});
          }
          artwork.set(id,old);
        }
        const libraries=by([...data,...sessions],r=>r.lib).sort((a,b)=>a.localeCompare(b));
        $("lib").replaceChildren(new Option("All libraries",""),...libraries.map(l=>new Option(l,l)));
        if (saved?.scope===scope) {
          Object.assign(state,saved.filters);
          ids.splice(0,ids.length,...saved.ids);
          chosenPanel=saved.chosenPanel;
          $("q").value=state.query;
          $("stream").value=state.stream;
        }
        saved=null;
        if (!libraries.includes(state.lib)) state.lib="";
        state.users=ids.map(id=>users.findIndex(u=>u[3]===id)).filter(i=>i>=0);
        if (newDay && oldVersion) state.day=null;
        if (!artwork.has(state.mediaId)) {state.mediaId="";state.episodeKey="";state.knownOnly=false;}
        if (!$("picker").hidden) picker(false);
        $("reportData").hidden=false;
        if (state.episodeKey && !data.some(r=>r.mediaId===state.mediaId&&episodeKey(r)===state.episodeKey)) clearHistory();
        if (oldVersion && previous && !newDay) refreshCharts();
        else update(false);
        if ($("detail").open && playingDetail) {
          const row=data.find(r=>r.eventId===playingDetail.eventId);
          if (row) showPlay(row);else $("detail").close();
        }
      } else {
        observeSessions(liveAvailable?payload.sessions:[]);
        const totals=$("viewerTotals");
        if (totals) {
          const next=viewerTotals();
          if (next!==totals.innerHTML) totals.innerHTML=next;
        }
      }
      paintSessions(true);
      requestArt();
      paintStyles();
      if (live) flash($("asOf"),"#59d6a3");
      $("syncAnnounce").textContent=live?`Report updated. ${current.length} plays, ${duration(total(current))} watch time.`:"";
      notice(!data.length?"No recorded plays in the selected libraries in the last 60 days.":
        "");
    }
    async function refresh(background=false) {
      if (busy || !canSync()) return;
      clearTimeout(timer);
      setBusy(true);
      changed=false;
      if (!version) notice("Loading Tautulli history…");
      try {
        const result=await post("refresh",{scope,version,auto:!!background&&!!version});
        if (!alive()||changed) return;
        cycle++;
        adopt(result,true);
        retry=period;
      } catch (err) {
        if (!alive()) return;
        if (err.code==="reports-changed") {
          invalidate();
          await readCache();
        } else {
          liveAvailable=false;paintSessions();
          notice((err.message||"Cannot reach Tautulli.")+(version?" Showing the last saved report.":""));
          retry=Math.min(retry*2,300000);
        }
      } finally {
        if (alive()) {checked=Date.now();setBusy(false);}
      }
    }
    async function readCache() {
      try {
        const result=await request(endpoint,{signal:signal.signal});
        if (alive()) adopt(result,false);
        return true;
      } catch (error) {
        if (alive()) notice(error.message||"Could not load the saved report.");
        return false;
      }
    }
    function check() {
      if (!busy&&canSync()&&Date.now()-checked>=period) return refresh(!!version && Date.now()-updated<period);
    }
    refreshButton.onclick=()=>refresh(false);
    $("clearReport").onclick=()=>$("forget").showModal();
    $("cancelClear").onclick=()=>$("forget").close();
    $("confirmClear").onclick=async()=>{
      $("forget").close();
      if (busy) return;
      setBusy(true);
      try {
        const result=await post("clear",{scope});
        if (alive()) {
          resetData();
          adopt(result,false);
          notice("Local snapshot cleared. Select Refresh to import activity again.");
          checked=Date.now();
        }
      } catch (err) {
        if (alive()) {if(err.code==="reports-changed")invalidate();else notice(err.message||"Could not clear the snapshot.");}
      } finally {if (alive()) setBusy(false);}
    };
    function jump(section) {
      const el=section&&$(section);
      for (const b of $$("[data-jump]")) {
        if (b.dataset.jump===(section||"overview")) b.setAttribute("aria-current","location");
        else b.removeAttribute("aria-current");
      }
      if (!el||$("reportData").hidden) {
        window.scrollTo({top:0,behavior:"auto"});
        return;
      }
      el.focus({preventScroll:true});
      reveal(el);
    }
    root.querySelector(".jumpNav").onclick=e=>{
      const button=e.target.closest("[data-jump]");
      if (button) selectView("reports",{section:button.dataset.jump==="overview"?"":button.dataset.jump});
    };
    $("back").onclick=()=>selectView("reports");
    $("jump").onclick=()=>selectView("reports",{section:"history"});
    chartResize=new ResizeObserver(()=>{
      cancelAnimationFrame(resizeFrame);
      resizeFrame=requestAnimationFrame(()=>{
        if (!alive()||!$("plot").clientWidth) return;
        updateArrows();
        if (!bounds||bounds.w!==$("plot").clientWidth||bounds.h!==$("plot").clientHeight) chart(false);
        requestArt();
      });
    });
    chartResize.observe($("plot"));
    return {
      async open(section,explicit) {
        setBusy(true);
        notice("Reading saved activity…");
        paintSessions();
        const loaded=await readCache();
        if (!alive()) return;
        setBusy(false);
        if (loaded && (explicit || version)) await check();
        if (alive()&&section) jump(section);
      },
      refresh, jump, check,
      visibility() {
        if (canSync()) requestArt();
        scheduleActivity();
        schedule();
      },
      remember() {
        return {scope,chosenPanel,ids:state.users.map(i=>users[i][3]),filters:{...state,users:[]}};
      },
      dispose() {
        closeViewers();
        signal.abort();
        stopActivity();
        clearTimeout(timer);cancelAnimationFrame(frame);cancelAnimationFrame(resizeFrame);
        chartResize.disconnect();
        for (const dialog of $$("dialog[open]")) dialog.close();
        root.replaceChildren();
      }
    };


  }

  return { setup, navigate, reset, visible, refresh: () => instance?.refresh() };
})();
