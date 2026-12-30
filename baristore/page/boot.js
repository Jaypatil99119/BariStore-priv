"use strict";
// ---------------------------------------------------------------- BariStore's state
/** `boot` is BariStore's run this page knows; kept for the session with the tab, its pages, the exit screen and the
 *  last state (`nav`, `last`), so what is kept belongs to its run: a new run (BariStore quit and was started again at the
 *  same address) finds a page of the old one, drops them and starts at Featured's home, never at an exit screen. */
let rev = "", failures = 0, polling = false, boot = null;
try { boot = sessionStorage.getItem("boot"); } catch (e) {}
function dropKept() {
  closed = true;      // nothing is kept again, and the page going away tells BariStore nothing
  endProgram();
  try { for (const k of ["nav", "last", "boot"]) sessionStorage.removeItem(k); } catch (e) {}
}
async function poll() {
  if (polling) return;
  polling = true;
  try {
    // Hidden (a Picture in Picture keeps the page asking): BariStore knows it is not in front (web.py, front).
    // BariStore answers only `rev` while nothing changed since.
    const s = await api("/api/state?rev=" + rev + (document.hidden ? "&hidden" : ""));
    if (failures) { failures = 0; stopped(false); }
    if (!s.setup) {
      if (S && C.rev !== S.catalog_rev && !catalogAsk && !catalogRetry) loadCatalog();
      return;
    }
    // A restarted server (after an update, or BariStore opened again after it quit): start the page over.
    if (boot && s.boot !== boot) { dropKept(); location.reload(); return; }
    boot = s.boot;
    try { sessionStorage.setItem("boot", boot); } catch (e) {}
    if (closed) return;
    rev = s.rev;
    for (const [k, v] of Object.entries(pendingSettings)) {
      if (s.settings) s.settings[k] = v;
    }
    const wasSetup = S && needsSetup(), before = S;
    S = s;
    followProgram();
    if (s.modules_rev && s.modules_rev !== mods.rev) await moduleCall("model", {}, false);
    if (C.rev !== s.catalog_rev && !catalogAsk && !catalogRetry) loadCatalog();
    if (s.app_name) APP = s.app_name;
    const want = wantedLanguage();
    if (want !== LANG_CODE) await useLanguage(want);
    const was = before?.task;
    if (s.task ? s.task.done && !(was?.done && was.started_ms === s.task.started_ms) : was && !was.done) retrySignIn();
    if (wasSetup && !needsSetup()) { stacks.setup = [{ kind: "setup" }]; motion = "tab"; }
    // Only what shows over the page changed (a task's step, its progress): that alone is drawn again (M15).
    if (booted && before && !motion && overOnly(before, s)) { renderOverlay(); if (exitOpen) drawExit(); return; }
    render();
  } catch (e) {
    // Starting again into a new build (after an update), making its listener again (after iOS took it), or gone.
    failures++;
    if (failures >= 2 && !closed) stopped(true);
    if (failures > 15) endProgram();        // no one is there to answer it
  } finally { polling = false; pipFollow(); }
}
const OVER = new Set(["task", "question", "pairing_code", "pairing_waiting", "program", "rev"]);
function overOnly(a, b) {
  return Object.keys(b).every((k) => OVER.has(k) || a[k] === b[k] || JSON.stringify(a[k]) === JSON.stringify(b[k]));
}
/** Over everything while BariStore does not answer; it goes once BariStore answers again (polling goes on). */
function stopped(on) {
  let el = $("#stopped");
  document.body.classList.toggle("down", on);
  if (!on) { if (el) el.remove(); return; }
  if (!el) { el = document.createElement("div"); el.id = "stopped"; el.className = "ov"; el.style.zIndex = 70; document.body.appendChild(el); }
  const long = failures > 15, updated = S?.updated;
  if (long) stopPip();
  const key = long ? "long" : updated ? "updated" : "short";
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.innerHTML = `<div class="hud wide">${long ? `<span class="glyph">${ic("warn")}</span>`
      : taskRing({ progress: null }, 76, `<span class="glyph">${ic(updated ? "update" : "refresh")}</span>`)}
    <b>${long ? t("BariStore stopped") : updated ? t("Updated to {0}", esc(updated)) : t("Reconnecting…")}</b>
    <div class="msg">${long ? startAgain() : updated ? t("Starting the new build.") : ""}</div>
    ${long ? `<div class="acts"><button class="btn" onclick="tryAgain()">${t("Try again")}</button></div>` : ""}</div>`;
}
/** The page keeps asking while BariStore does not answer (a new run answers at the same address): Try again only
 *  asks at once. A reload would show a blank page while nothing answers. */
function tryAgain() {
  failures = 2;
  stopped(true);
  poll();
}
/** The catalog, asked again whenever BariStore's changed (`catalog_rev`: a refresh, a source added, turned off,
 *  moved, an import); one ask at a time. */
let catalogAsk = null, catalogRetry = 0, catalogFailures = 0;
function loadCatalog() {
  if (catalogAsk) return catalogAsk;
  clearTimeout(catalogRetry);
  catalogRetry = 0;
  catalogAsk = (async () => {
    try {
      const next = await api("/api/catalog", 15000);
      if (!Array.isArray(next.apps) || !Array.isArray(next.sources)) throw new Error("catalog");
      if (S && next.rev < S.catalog_rev) throw new Error("old catalog");
      C = next;
      catalogFailures = 0;
      translations.clear();
    } catch (e) {
      catalogFailures++;
      if (!closed) catalogRetry = setTimeout(() => {
        catalogRetry = 0;
        if (!closed && C.rev !== S?.catalog_rev) loadCatalog();
      }, Math.min(15000, 500 * 2 ** Math.min(5, catalogFailures - 1)));
    } finally { catalogAsk = null; }
    if (booted) render();
  })();
  return catalogAsk;
}
/** The bridge hides a-Shell's navigator bar again when SwiftUI showed it (the page's size changed with it). */
let bridgeTimer = 0;
function bridgeAgain() {
  if (!S?.bridge?.on || S.bridge.own) return;
  clearTimeout(bridgeTimer);
  bridgeTimer = setTimeout(() => act("bridge_bar"), 250);
}

// ---------------------------------------------------------------- the page comes
/** The last state, catalog, modules and language, kept for the session as the page goes hidden or away: a-Shell loads
 *  the page again each time it comes back in front, and the screen is drawn as it was at once, from them, then
 *  brought up to date (M6). Modules or a catalog too big to keep are loaded instead (`from`: the first that fit). */
let kept = { C: null, mods: null, base: "", from: 0 };
function keepLast() {
  if (!S || closed) return;
  // Only navigation data. Never serialize one-time codes, export data, passwords or pending links.
  const safe = { ...S, lc_links: [], task: null, question: null, link: null, pairing_code: "", pairing_waiting: false, added: null, program: null };
  const last = { S: safe, lang: [LANG_CODE, LANG] }, base = JSON.stringify(last), same = kept.C === C && kept.mods === mods;
  if (same && kept.base === base) return;
  const parts = [{ C, mods }, { C }, {}];
  for (let from = same ? kept.from : 0; from < parts.length; from++) {
    try {
      sessionStorage.setItem("last", JSON.stringify({ ...last, ...parts[from] }));
      kept = { C, mods, base, from };
      return;
    } catch (e) {}
  }
  try { sessionStorage.removeItem("last"); } catch (e) {}
}
function readLast() {
  try {
    const last = JSON.parse(sessionStorage.getItem("last") || "null");
    return last && last.S && last.S.setup && last.S.settings ? last : null;
  } catch (e) { return null; }
}
/** The same each time the page comes, the first time and after every reload of a-Shell's (the one protection):
 *  the screen as it was (the tab, its pages and their scroll, the exit screen if it was open) from what was kept,
 *  else once BariStore's state and catalog are here (index.html paints the background first: nothing white
 *  shows). Coming back in front, the page tells BariStore (`front`: a window that shows it, a link opened
 *  meanwhile, the catalog when it is old). */
(async () => {
  restoreNav();
  const last = readLast();
  if (last) {
    S = last.S;
    if (last.C) C = last.C;
    if (last.mods) mods = last.mods;
    if (Array.isArray(last.lang) && last.lang[0] !== "en") applyLanguage(last.lang[0], last.lang[1] || {});
  }
  const asked = poll(), fresh = Promise.all([asked, loadCatalog()]);
  if (!last || !last.C) await fresh;
  // What was kept may be of another run: BariStore's first answer says so (a moment's wait; else it is drawn). It
  // brings the modules too: where they were not kept, a page with their apps would be drawn empty, its scroll lost.
  else if (boot) await Promise.race([asked, new Promise((ok) => setTimeout(ok, last.mods?.rev ? 300 : 3000))]);
  if (closed) return;
  await makeEntries();
  reopenPages();
  booted = true;
  render();
  restoreScroll();
  if (exitOpen) { drawExit(); showExit(); }
  await fresh;
  check();
  act("front");
  // Keep the elapsed time moving even when iOS sends no new percentage.
  let obSkip = 0; function tick() {
    const active = S?.task && !S.task.done && !closed;
    if (active && S.task.started_ms) {
      const timer = $("#ovl .elapsed [role=timer]");
      const elapsed = elapsedTime(S.task.started_ms);
      if (timer && timer.textContent !== elapsed) timer.textContent = elapsed;
    }
    if ((S || failures || closed) && (!document.hidden || active || ++obSkip % 5 === 0)) poll();
    setTimeout(tick, active && !document.hidden && !S.task.wait && !failures ? 300 : 900);
  }
  setTimeout(tick, 300);
  setInterval(() => document.visibilityState === "hidden" || refreshTimes(), 60000);
  // Hidden: another app came in front (BariStore knows then that LiveContainer or Shortcuts opened). Left: for
  // a-Shell's terminal or a reload. From the exit screen: BariStore quits if a-Shell's terminal took its place
  // (a-Shell's own swipe at the edge; web.py, quit_if_left).
  const hidden = (left) => {
    try { navigator.sendBeacon(T + "/api/hidden" + (exitOpen && !closed ? "?quit" : left ? "?left" : "")); } catch (e) {}
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { saveNav(); keepLast(); hidden(); return; }
    poll();
    refreshTimes();
    act("front");
    // Another tool may have refreshed an app meanwhile (issue 116): the device's dates are read again.
    if (S?.setup.paired && !(S.task && !S.task.done) && Date.now() - checkedAt > 30000) check();
  });
  addEventListener("pagehide", () => { endProgram(); saveNav(); keepLast(); hidden(true); });
  // Setup's first step moves on by itself once the loopback VPN answers.
  setInterval(() => {
    if (S && needsSetup() && !S.setup.paired && S.setup.vpn !== true && !S.task) check();
  }, 4000);
})();

/* mystore-activity */

let bxData = null, bxAt = 0, bxLogs = false, bxTimer = 0;
const bxSize = (n) => n > 1e9 ? (n / 1e9).toFixed(1) + " GB" : n > 1e6 ? (n / 1e6).toFixed(1) + " MB" : Math.ceil(n / 1e3) + " KB";
function bxLoad(force) {
  if (!force && Date.now() - bxAt < 20000) return;
  bxAt = Date.now();
  act("bx_status", {}, false).then((r) => { if (r.ok && r.data) { bxData = r.data; render(); } });
}
const bxDot = (c) => `<span style="color:${{ green: "#34d399", amber: "#fbbf24", red: "#fb7185" }[c] || "#6b7280"}">\u25cf</span>`;
function bxFlush() {
  ask({ title: "Flush cache?", message: "Removes pictures, the catalog copy and IPAs no installed app uses.", ok: "Flush", danger: true,
    run: async () => { const r = await act("clear_cache"); toast(r.message || "Done", !r.ok); bxLoad(true); } });
}
VIEWS.home_featured = () => {
  bxLoad();
  const d = bxData, s = S.setup, vpn = s.vpn, apps = (S.installed || []).filter((i) => i.expires).sort((a, b) => a.expires - b.expires);
  const net = !d ? "\u2026" : d.wifi ? "Wi-Fi" : d.cell ? "Cellular" : "Unknown";
  const tile = (label, rows) => `<div class="bx-glass bx-tile"><div class="bx-label">${label}</div>${rows.map((x) => `<div class="small bx-row">${x}</div>`).join("")}</div>`;
  const history = !d ? "Loading\u2026" : d.history.length ? d.history.map((h) => `<div class="bx-run">${bxDot(h.status)}
    <span class="bx-mono small">${new Date(h.at * 1000).toLocaleString(locale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
    <span class="bx-mono small muted">${h.secs.toFixed(1)}s</span>${h.reason ? `<div class="small muted bx-why">${esc(h.reason)}</div>` : ""}</div>`).join("") : `<div class="muted small">No refreshes logged yet.</div>`;
  return `<div class="large"><h1>Activity</h1></div><div class="bx"><div class="bx-two">
    ${tile("Account", [s.signed_in ? esc(s.email) : "Not signed in", `${bxDot(s.paired ? "green" : "red")} ${s.paired ? "Paired" : "Not paired"}`,
      apps.length ? `<span class="bx-mono muted">Apps to ${esc(bxDate(apps[0].expires))}</span>` : "", s.enterprise?.length ? `${s.enterprise.length} certificate(s)` : ""])}
    ${tile("Network", [`${bxDot(vpn === true ? "green" : "red")} VPN ${vpn === true ? "ready" : "off"}`, net, `Anisette: ${d ? d.anisette : "\u2026"}`])}</div>
    <div class="bx-glass bx-box"><div class="bx-label">Refresh history</div>${history}</div>
    <div class="bx-glass bx-box"><div class="bx-label">Storage</div>${d ? d.disk.map((x) => `<div class="bx-run small"><span>${x[0]}</span><span class="bx-mono">${bxSize(x[1])}</span></div>`).join("") : ""}
      <button class="btn sec" onclick="bxFlush()">Flush Cache</button>
      ${d?.inbox.length ? `<div class="bx-label">Pending installs</div>${d.inbox.map((x) => `<div class="bx-run small"><span class="ell">${esc(x[0])}</span><span class="bx-mono">${bxSize(x[1])}</span></div>`).join("")}
      <button class="btn sec" onclick="push({kind:'addipa'})">Add an IPA</button>` : ""}</div>
    <div class="bx-glass bx-box"><button class="bx-run bx-plain" onclick="bxLogs=!bxLogs;bxLoad(true);render()"><span class="bx-label">Quick logs</span><span>${bxLogs ? "\u25be" : "\u25b8"}</span></button>
      ${bxLogs && d ? `<pre class="bx-log">${esc(d.log.join("\n"))}</pre>` : ""}</div></div>`;
};
const bxLink = linkTo;
linkTo = (name, pages) => name === "featured" ? bxLink("options", [{ kind: "sources", mode: "apps" }, ...pages]) : bxLink(name, pages);

function bxResults(p) {
  const q = (p.q || "").trim();
  if (!q) return `<div class="empty">Search by name, developer or identifier.</div>`;
  const failed = C.sources.filter((s) => !s.off && s.error);
  const found = C.apps.filter((a) => matches(a, q));
  const note = failed.length ? `<div class="muted small bx-note">Couldn\u2019t load: ${esc(failed.map((s) => s.name).join(", "))}</div>` : "";
  return note + (found.length ? `<div class="bxres">${batched(found, p, (a) => lockup(a, { sub: [a.versions[0]?.version,
    C.sources.find((s) => s.url === a.versions[0]?.source_url)?.name].filter(Boolean).join(" \u00b7 ") }))}</div>` : `<div class="empty">No apps match.</div>`);
}
function bxSearch(q) {
  const p = cur(); p.q = q; p.shown = BATCH;
  clearTimeout(bxTimer);
  if (p.mode !== "apps") return morph($("#srclist"), srcList(p));
  morph($("#srclist"), `<div class="empty">Searching\u2026</div>`);
  bxTimer = setTimeout(() => { if (cur() === p) morph($("#srclist"), bxResults(p)); }, 250);
}
const bxSources = VIEWS.sources;
VIEWS.sources = (p) => {
  const apps = p.mode === "apps";
  const top = `<label class="searchbox">${ic("search")}<input type="search" autocomplete="off" autocorrect="off" spellcheck="false"
    placeholder="${apps ? "Search apps" : "Search sources"}" value="${esc(p.q || "")}" oninput="bxSearch(this.value)"></label>
    <div class="bx-seg">${["apps", "sources"].map((m) => `<button class="${(m === "apps") === apps ? "on" : ""}" onclick="cur().mode='${m}';render()">${m === "apps" ? "Apps" : "Sources"}</button>`).join("")}</div>`;
  let html = bxSources(p).replace(/<label class="searchbox">[\s\S]*?<\/label>/, "");
  html = html.replace('<div class="duo">', () => top + '<div class="duo">');
  if (apps) html = html.replace(/<div id="srclist">[\s\S]*<\/div>/, () => `<div id="srclist">${bxResults(p)}</div>`);
  return html;
};
render();

/* mystore-drop */

let drops = null, dropAt = 0;
const TRAY = '<svg class="i" viewBox="0 0 24 24" style="fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round"><path d="M4 13h5l1.5 3h3L15 13h5M4 13v6h16v-6l-3-8H7zM12 3v7m-3-3 3 3 3-3"/></svg>';
function dropLoad(action = "drop_list", extra = {}) {
  if (action === "drop_list" && Date.now() - dropAt < 4000) return;
  dropAt = Date.now();
  act(action, extra, false).then((r) => { if (r.ok) { drops = r.data; render(); } else toast(r.message, true); });
}
const dropRead = (f) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(",")[1]); r.onerror = no; r.readAsDataURL(f); });
function dropPick() {
  document.querySelectorAll("input.picker").forEach((i) => i.remove());
  const input = document.createElement("input");
  input.type = "file"; input.multiple = true; input.className = "picker"; document.body.appendChild(input);
  input.addEventListener("change", async () => {
    const files = [...input.files], by = (x) => files.find((f) => f.name.toLowerCase().endsWith(x));
    input.remove();
    const ipa = by(".ipa"), p12 = by(".p12"), profile = by(".mobileprovision");
    if (ipa) { dropAt = 0; return uploadIpa(ipa); }
    if (!p12 && !profile) return toast("Pick an .ipa, .p12 or .mobileprovision file.", true);
    linkTo("options", [{ kind: "enterprises" }, { kind: "enterprise", p12: p12 ? await dropRead(p12) : "", p12Name: p12?.name || "",
      profile: profile ? await dropRead(profile) : "", profileName: profile?.name || "" }]);
  });
  input.click();
}
function dropOpen(k, lc) { const ipa = drops[k]; haptic(); push({ kind: "local", ipa }); if (lc) installLocalToLc(); }
const dropMeta = (d) => `${bxSize(d.size)} \u00b7 ${new Date(d.at * 1000).toLocaleDateString(locale(), { month: "short", day: "numeric" })}`;
VIEWS.home_featured = () => {
  dropLoad();
  const all = (drops || []).map((d, k) => ({ d, k }));
  const queue = all.filter((x) => !x.d.used), recent = all.filter((x) => x.d.used).slice(0, 5);
  const trash = (k) => `<button class="dp-trash" aria-label="Delete" onclick="dropLoad('drop_trash',{path:drops[${k}].path})">Delete</button>`;
  return `<div class="large"><h1>Drop</h1></div><div class="bx">
    <button class="bx-glass dp-zone" onclick="dropPick()">${TRAY}<b>Drop IPA or Certificate</b>
      <span class="small muted">Pick .ipa, .p12, or .mobileprovision from Files / LocalSend</span></button>
    <div class="bx-label dp-head">Ready to install</div>
    ${queue.map(({ d, k }) => `<div class="dp-swipe"><div class="bx-glass dp-card">${iconHtml({ name: d.name, icon_url: d.icon_url }, "i44")}
      <div class="dp-name"><div class="ell b" dir="auto">${esc(d.name)}</div><div class="bx-mono small muted">${esc(d.version || "")} \u00b7 ${bxSize(d.size)}</div></div>
      <div class="dp-btns"><button class="dp-go" onclick="dropOpen(${k})">Install</button><button class="dp-lc" onclick="dropOpen(${k},true)">LiveContainer</button></div></div>${trash(k)}</div>`).join("")
      || `<div class="bx-glass bx-box small muted">${drops ? "Inbox is empty \u2014 drop a file via LocalSend or Files." : "Loading\u2026"}</div>`}
    ${recent.length ? `<div class="bx-label dp-head">Recent drops</div>${recent.map(({ d, k }) => `<div class="dp-swipe"><div class="bx-glass dp-line">
      <span class="ell">${esc(d.name)}</span><span class="bx-mono small muted">${dropMeta(d)}</span><button class="dp-lc" onclick="dropOpen(${k})">Reinstall</button></div>${trash(k)}</div>`).join("")}` : ""}</div>`;
};
render();

/* mystore-obsidian */

const obSeen = new Set(), obStyle = document.head.appendChild(document.createElement("style"));
const obPixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
function obTint(img) {
  const id = img.closest?.(".bx-real") && img.closest(".bx-app")?.dataset.id;
  if (!id || obSeen.has(id + img.src)) return;
  try {
    obPixel.clearRect(0, 0, 1, 1); obPixel.drawImage(img, 0, 0, 1, 1);
    const [r, g, b] = obPixel.getImageData(0, 0, 1, 1).data;
    obStyle.textContent += `.bx-app[data-id="${CSS.escape(id)}"] .bx-ic { --g: rgba(${r},${g},${b},.35); }`;
    obSeen.add(id + img.src);
  } catch (e) {}
}
document.addEventListener("load", (e) => { if (e.target.tagName === "IMG") obTint(e.target); }, true);
document.querySelectorAll(".bx-real img").forEach((i) => i.complete && obTint(i));

/* mystore-pastel */

for (const [k, c] of Object.entries({ blue: "#7DB7FF", green: "#6EE7A0", orange: "#FDBA74", red: "#FDA4AF", purple: "#D8B4FE",
  indigo: "#A5B4FC", pink: "#F9A8D4", teal: "#67E8F9", yellow: "#FCD97A", grey: "#C3C8D4", brand: "#93B4FF",
  mint: "#5EEAD4", brown: "#D6BC9A", slate: "#A8C0D8" })) COLOURS[k] = `${c}1f;color:${c}`;
const gTone = (ms) => ms <= 0 ? "#F87171" : ms < 48 * 3600e3 ? "#FBBF24" : "#34D399";
function gAura(ms) {
  const [a, b] = ms === null || ms >= 48 * 3600e3 ? ["79,70,229", "20,184,166"] : ms >= 24 * 3600e3 ? ["217,119,6", "180,83,9"] : ["190,18,60", "136,19,55"];
  document.documentElement.style.setProperty("--a1", `rgba(${a},.11)`);
  document.documentElement.style.setProperty("--a2", `rgba(${b},.07)`);
}
const gSeen = new Map(), gDone = new Map();
function gHero() {
  const next = (S.installed || []).filter((i) => i.expires).sort((a, b) => a.expires - b.expires)[0];
  const ms = next ? next.expires * 1000 - Date.now() : 0, d = Math.floor(ms / 864e5), h = Math.floor(ms % 864e5 / 36e5);
  const value = !next ? "\u2014" : ms <= 0 ? "Expired" : d ? `${d}d ${h}h` : `${h}h`;
  const lit = ms > 0 ? Math.min(7, Math.ceil(ms / 864e5)) : next ? 7 : 0;
  gAura(next ? ms : null);
  const sync = checkedAt ? `<div class="small muted" style="margin-top:8px;font-size:11px">Synced ${new Date(checkedAt).toLocaleTimeString(locale(), { hour: "numeric", minute: "2-digit" })}</div>` : "";
  const ids = S.app_ids, free = ids?.list && ids.free;
  const count = free ? `${ids.left} / ${ids.max}` : ids?.list ? ids.list.length : "\u2014";
  const note = free ? "left" : !S.setup.signed_in ? "Sign in" : ids?.list ? "in use" : appIdsError ? "Tap to see why" : "Loading\u2026";
  return `<div class="bx-glass g-hero" style="--t:${gTone(ms)}"><div class="g-left"><div class="bx-label">Next expiry</div>
    <div class="g-big">${value}</div><div class="small muted">${next ? esc(dateText(next.expires, true)) : ""}</div>
    <div class="g-ticks">${Array.from({ length: 7 }, (_, k) => `<i class="${k < lit ? "on" : ""}"></i>`).join("")}</div>${sync}</div>
    <button ${S.setup.signed_in ? `onclick="push({kind:'appids'})"` : ""}><div class="bx-label">App IDs</div><div class="g-count">${count}${free ? ' <span class="small muted" style="font-weight:500">left</span>' : ""}</div>
    ${free || !ids?.list ? `<div class="g-led">${Array.from({ length: free ? ids.max : 10 }, (_, k) => `<i class="${free && k < ids.left ? "on" : ""}"></i>`).join("")}</div>` : ""}
    ${free ? "" : `<div class="small muted" style="margin-top:6px">${note}</div>`}</button></div>`;
}
function gRow(i) {
  const lc = (x) => /^livecontainer/i.test(x.name), half = lc(i) && (S.installed || []).filter(lc).length > 1;
  const ms = i.expires * 1000 - Date.now(), left = appLeft(i), pic = iconHtml(i, "i44");
  const ring = left ? `<svg class="g-ring" viewBox="0 0 40 40"><circle cx="20" cy="20" r="18" style="stroke:#2a2e3a"/>
    <circle cx="20" cy="20" r="18" transform="rotate(-90 20 20)" pathLength="100" stroke-dasharray="${Math.max(0, Math.min(1, left.part)) * 100} 100" style="stroke:${gTone(ms)}"/></svg>` : "";
  if (i.expires > (gSeen.get(i.bundle_id) || Infinity)) { gDone.set(i.bundle_id, Date.now()); setTimeout(render, 1700); }
  gSeen.set(i.bundle_id, i.expires);
  const ok = Date.now() - (gDone.get(i.bundle_id) || 0) < 1600 ? " g-ok" : "";
  return `<div class="li tap bx-glass bx-app${half ? " g-half" : ""}" data-id="${esc(i.bundle_id)}" style="--c:${lc(i) ? "59,130,246" : /youtube/i.test(i.name) ? "239,68,68" : "129,140,248"}"><button class="rowopen">
    <span class="bx-ic"><span class="bx-real">${pic}</span></span>
    <span style="min-width:0"><span class="ell b" style="display:block" dir="auto">${esc(i.name)}</span>
    <span class="ell bx-mono small muted" style="display:block">${ver(i.version)}</span>
    ${i.expires ? `<span class="bx-mono small" style="display:block;color:${ms < 48 * 3600e3 ? gTone(ms) : "var(--muted)"}">${ms <= 0 ? "Expired " : ""}${esc(bxDate(i.expires))}</span>` : ""}</span></button>
    ${i.options.keep_signature ? "" : `<button class="get bx-sync${ok || bxSpin(i.bundle_id) || bxSpin("*")}" aria-label="${t("Refresh")}" data-id="${esc(i.bundle_id)}" data-name="${esc(i.name)}"
      onclick="event.stopPropagation();bxRefresh(this, this.dataset.id, this.dataset.name)">${ring}${BX_SYNC}</button>`}</div>`;
}
VIEWS.home_apps = (p) => {
  const list = (S.installed || []).slice().sort((a, b) => a.name.localeCompare(b.name)), other = S.other_apps || [];
  const vpn = S.setup.vpn, lcs = lcApps();
  return `<div class="large g-head"><h1>${t("My Apps")}</h1>
    <button class="g-pill${vpn === true ? " on" : ""}" onclick="push({kind:'loopback'})">${vpn === true ? "\u25cf READY" : vpn === false ? "\u25cb VPN OFF" : "VPN \u2026"}</button>
    ${list.length ? `<button class="g-round bx-sync${bxSpin("*")}" aria-label="${t("Refresh all")}" onclick="bxRefresh(this,'*')">${BX_SYNC}</button>` : ""}</div>
    <div class="bx">${gHero()}
    <div class="mine">${batched(list, p, gRow) || (other.length ? "" : `<div class="empty">${t("Apps you install from BariStore appear here.")}</div>`)}</div>
    ${lcOnDevice() || S.lc_links?.length ? `<button class="bx-glass bx-wide" onclick="push({kind:'lcapps'})"><span class="g-stack">${lcs.slice(0, 3).map((a) => iconHtml(lcPic(a), "i30")).join("") || ic("layers")}</span>
      <span class="grow">${t("In LiveContainer")}</span><span class="small muted">${lcs.length || ""}</span>${chev()}</button>` : ""}
    ${moduleFolders() ? `<div class="card">${moduleFolders()}</div>` : ""}</div>
    ${list.length ? foot(t("Touch and hold an app for more.")) : ""}${other.length ? otherApps(other, p.otherOpen) : ""}`;
};
const plainMenuHtml = menuHtml;
menuHtml = (m) => {
  const i = installedOf(m.id), html = plainMenuHtml(m);
  return !i ? html : html.replace(/<div class="lift li"([^>]*)>[\s\S]*?(?=<div class="menu")/,
    (all, attrs) => `<div class="lift"${attrs}><div class="bx g-lift">${gRow(i)}</div></div>\n    `);
};
render();
