/* Ten x You Offline Sales - Billing module (orders, dealers, billing desk, ERP linking).
   Talks to /api/billing. Shared state lives in the server database; localStorage only keeps
   "who am I" and an unsent order draft on this device. */
(function(){
const B = window.BILL = {};
let ITEMS = null, ITEM = {}, GROUPS = {}, GLIST = [], itemsP = null;
let ORDERS = null, OMETA = {}, OAT = 0;
let ORD = null;
const WHO_KEY = "txy_who";

/* ---------- plumbing ---------- */
const ss = (k, v) => { try { if (v === undefined) return sessionStorage.getItem(k) || ""; sessionStorage.setItem(k, v); } catch (e) { return ""; } };
const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { return null; } };
B.who = null;
B.curMode = "billing";
const viewer = () => B.curMode === "dash";
B.api = async function (a, body) {
  const opt = { method: body ? "POST" : "GET", headers: { "X-Key": ss("txy_key"), "X-User": viewer() ? "dash" : (B.who || ""), "X-Pin": ss("txy_pin") } };
  if (body) { opt.headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(body); }
  const r = await fetch("/api/billing?a=" + a, opt);
  let j = {}; try { j = await r.json(); } catch (e) {}
  if (!r.ok) { const err = new Error(j.error || (r.status === 504 || r.status === 502 ? "The server took too long to answer — please wait a few seconds and try again." + (a === "order_save" ? " Check My orders first: if the order is listed, it was saved." : "") : "Request failed (HTTP " + r.status + ")")); err.data = j; err.status = r.status; throw err; }
  return j;
};
const isBE = () => !viewer() && B.who === "backend";
const isMgr = () => !viewer() && B.who === "dugout";   /* The Dugout: the sales manager's view-only seat */
const seeAll = () => isBE() || isMgr();
const meId = () => (B.who && B.who.startsWith("tm:")) ? +B.who.slice(3) : null;
const units = n => Math.round(n || 0).toLocaleString("en-IN");
const money = n => inr(n || 0);
const num = v => typeof v === "number" ? v : parseFloat(String(v == null ? "" : v).replace(/[₹,\s]/g, ""));
const attr = s => esc(s == null ? "" : s);
const initials = n => String(n).trim().split(/\s+/).slice(0, 2).map(w => w[0] || "").join("").toUpperCase();
const fmtCol = c => String(c || "").replace(/(_NA|_)+$/i, "").split("_").filter(Boolean).join(" / ");
const SZO = ["XS", "S", "M", "L", "XL", "XXL", "2XL", "XXXL", "3XL", "XXXXL", "4XL", "XXXXXL", "5XL"];
function szKey(z) { z = String(z || "").trim().toUpperCase(); if (/^\d+(\.\d+)?$/.test(z)) return [0, +z]; const i = SZO.indexOf(z); return i >= 0 ? [1, i] : [2, z]; }
function szCmp(a, b) { const x = szKey(a), y = szKey(b); return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0); }
const item = sku => ITEM[String(sku || "").toUpperCase()] || { code: sku, name: sku, col: "", size: "", gk: "~" + sku };
const dShort = s => s ? shortDate(String(s).slice(0, 10)) : "";
const dLong = s => { if (!s) return ""; try { return new Date(s).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); } catch (e) { return s; } };
const teamName = id => { const t = BOOT.team.find(x => x.id === id); return t ? t.name : null; };
const teamCol = id => { const t = BOOT.team.find(x => x.id === id); return t && t.colour || "#96a4ab"; };
const dealerById = id => BOOT.dealers.find(d => d.id === id);
function myDealers() { return BOOT.dealers.filter(d => !d.excluded && (isBE() || d.team_id === meId())).sort((a, b) => a.name.localeCompare(b.name)); }

function toast(msg, kind) {
  let t = document.getElementById("toast"); if (!t) { t = document.createElement("div"); t.id = "toast"; document.body.appendChild(t); }
  t.className = "toast " + (kind || ""); t.textContent = msg; t.hidden = false;
  clearTimeout(t._h); t._h = setTimeout(() => t.hidden = true, kind === "err" ? 6000 : 3200);
}
function modal(html, opts) {
  opts = opts || {}; const r = document.getElementById("modal-root");
  r.innerHTML = `<div class="modal"><div class="box ${opts.wide ? "wide" : ""}">${html}</div></div>`;
  const m = r.firstElementChild;
  m.addEventListener("mousedown", e => { if (e.target === m) closeModal(); });
  m.querySelectorAll("[data-close]").forEach(b => b.onclick = closeModal);
  return m;
}
function closeModal() { document.getElementById("modal-root").innerHTML = ""; }
document.addEventListener("keydown", e => { if (e.key === "Escape" && document.querySelector("#modal-root .modal")) closeModal(); });
const loading = t => `<div class="card bempty"><div class="spin"></div>${esc(t)}</div>`;
const errCard = t => `<div class="card bempty"><b style="color:var(--neg)">${esc(t)}</b></div>`;
function stagePill(s) { const m = STG[s] || [s, ""]; return `<span class="stg ${m[1]}">${m[0]}</span>`; }
const STG = { draft: ["Draft", "s-draft"], tobill: ["To bill", "s-tobill"], sheet: ["To bill", "s-tobill"], linked: ["To bill", "s-tobill"], partial: ["Partially billed", "s-partial"], billed: ["Closed", "s-billed"], closed: ["Closed", "s-billed"], cancelled: ["Cancelled", "s-cancel"] };
/* small detail under the status */
const STN = { tobill: "billing sheet not created", sheet: "sheet sent &#183; awaiting ERP order ID", linked: "ERP order linked &#183; nothing matched yet", billed: "fully billed", closed: "pending short-closed" };
const CAT = o => o.stage === "sheet" || o.stage === "linked" ? "tobill" : o.stage === "billed" ? "closed" : o.stage;
const ACTION = ["tobill", "sheet", "linked", "partial"];

/* ---------- avatars (drawn inline, on the person's colour) ---------- */
const SK = { l: "#e9bb8f", m: "#d39b6a", t: "#b57a4c", d: "#8a5733" }, HR = "#2a1c14";
const aEyes = (y, dx) => `<circle cx="${32 - dx}" cy="${y}" r="1.7" fill="#22160f"/><circle cx="${32 + dx}" cy="${y}" r="1.7" fill="#22160f"/>`;
const aSmile = (y, w) => `<path d="M${32 - w} ${y}q${w} ${w * .75} ${2 * w} 0" stroke="#5b2d1c" stroke-width="1.6" fill="none" stroke-linecap="round"/>`;
const aLips = y => `<path d="M28.4 ${y}q3.6 3 7.2 0" stroke="#b03e5a" stroke-width="1.8" fill="none" stroke-linecap="round"/>`;
const aEars = (x, y, c) => `<ellipse cx="${32 - x}" cy="${y}" rx="2.6" ry="3.6" fill="${c}"/><ellipse cx="${32 + x}" cy="${y}" rx="2.6" ry="3.6" fill="${c}"/>`;
const aLean = c => `<path d="M11 64c1-11 9-17 21-17s20 6 21 17z" fill="${c}"/>`;
const aNeck = (c, y) => `<rect x="28" y="${y}" width="8" height="9" fill="${c}"/><rect x="28" y="${y}" width="8" height="3" fill="#000" opacity=".08"/>`;
const aBlush = (y, dx, o) => `<circle cx="${32 - dx}" cy="${y}" r="2.8" fill="#e0695a" opacity="${o}"/><circle cx="${32 + dx}" cy="${y}" r="2.8" fill="#e0695a" opacity="${o}"/>`;
const AVATARS = {
  boss: `<path d="M-1 64c1-13 13-20 33-20s32 7 33 20z" fill="#33508a"/><path d="M26 44.5l6 6.5 6-6.5z" fill="#f2f2f2"/>${aEars(18.5, 31, SK.m)}<ellipse cx="32" cy="30" rx="18" ry="17" fill="${SK.m}"/><path d="M21 42q11 7 22 0" stroke="#000" stroke-opacity=".16" stroke-width="1.5" fill="none"/><path d="M14.6 33q-.8-6 2.2-10.5M49.4 33q.8-6-2.2-10.5" stroke="${HR}" stroke-width="3" stroke-linecap="round" fill="none"/><ellipse cx="25" cy="18" rx="6" ry="2.4" fill="#fff" opacity=".35" transform="rotate(-18 25 18)"/><path d="M23 25.5h5M36 25.5h5" stroke="${HR}" stroke-width="1.6" stroke-linecap="round"/>${aEyes(29.5, 6.5)}${aBlush(35, 11, .25)}<path d="M25 36.5q7 6.5 14 0" stroke="#5b2d1c" stroke-width="1.7" fill="none" stroke-linecap="round"/>`,
  specs: `<path d="M3 64c1-12 12-18 29-18s28 6 29 18z" fill="#2f7a6a"/>${aNeck(SK.t, 40)}${aEars(15.5, 31, SK.t)}<ellipse cx="32" cy="30.5" rx="15.5" ry="15.5" fill="${SK.t}"/><path d="M16.6 29q-1.5-15.5 15.4-15.8 16.9.3 15.4 15.8-1.6-6.8-6.5-8.6-7.4 2.6-17.3.6-5.2 2-7 8z" fill="${HR}"/>${aEyes(31.5, 6.5)}<g fill="rgba(200,228,255,.28)" stroke="#1d1d1d" stroke-width="1.7"><circle cx="25.5" cy="31.2" r="4.9"/><circle cx="38.5" cy="31.2" r="4.9"/></g><path d="M30.4 31h3.2M20.6 30.4h-4M43.4 30.4h4" stroke="#1d1d1d" stroke-width="1.6"/>${aBlush(37, 10.5, .2)}${aSmile(39, 4.5)}`,
  hattrick: `${aLean("#8a4f2a")}${aNeck(SK.m, 41)}${aEars(11.5, 33, SK.m)}<ellipse cx="32" cy="33" rx="11.5" ry="13.8" fill="${SK.m}"/>${aEyes(32.5, 5)}<path d="M29.4 39.6q2.6 1.6 5.2 0" stroke="#5b2d1c" stroke-width="1.5" fill="none" stroke-linecap="round"/><g fill="${HR}" opacity=".8"><ellipse cx="23.3" cy="37.5" rx="1.4" ry="2.6"/><ellipse cx="40.7" cy="37.5" rx="1.4" ry="2.6"/><ellipse cx="25.8" cy="42.6" rx="1.7" ry="1.6"/><ellipse cx="38.2" cy="42.6" rx="1.7" ry="1.6"/><ellipse cx="31" cy="45.6" rx="2" ry="1.3"/><ellipse cx="35" cy="44.8" rx="1" ry="1"/><ellipse cx="29.4" cy="37.4" rx="1.6" ry=".8"/><ellipse cx="35.2" cy="37.6" rx="1.2" ry=".7"/></g><ellipse cx="32" cy="23.2" rx="18.5" ry="3.6" fill="#3a3a3a"/><path d="M21 23.2q0-12.6 11-13 11 .4 11 13z" fill="#4b4b4b"/><path d="M21.2 19.3h21.6v3H21.2z" fill="#c8a24a"/>`,
  pocket: `<path d="M55 12v48M53 12h4M53 24h3M53 36h4M53 48h3M53 60h4" stroke="#fff" stroke-opacity=".45" stroke-width="1.2"/><g transform="translate(8.96 17.92) scale(.72)">${aLean("#e2a33b")}${aNeck(SK.l, 41)}${aEars(12, 33, SK.l)}<ellipse cx="32" cy="33" rx="12" ry="13.2" fill="${SK.l}"/><path d="M20 30l1.5-9 3.2 3.4 2.6-7 3.2 5.6 3.2-6.2 2.8 6 3.4-4.4.9 8.6q-5-4-10.4-4-6.4 0-10.4 7z" fill="${HR}"/>${aEyes(33, 5)}<path d="M27 38.5q5 6 10 0z" fill="#5b2d1c"/></g>`,
  rockstar: `${aLean("#262626")}<path d="M19.2 33q-1.4-21 12.8-21 14.2 0 12.8 21l1.4 16q-4 2.4-7.2-.6l-.8-12.4H25.8l-.8 12.4q-3.2 3-7.2.6z" fill="#3b2617"/>${aNeck(SK.t, 41)}<ellipse cx="32" cy="32.5" rx="11" ry="13.2" fill="${SK.t}"/><path d="M20.8 31q.4-13.6 11.2-13.8 10.8.2 11.2 13.8-4.2-7.6-10.2-8.6-1.6 3.4-4.4 4.6-3.8 1.6-7.8 4z" fill="#3b2617"/>${aEyes(33, 5)}${aSmile(38.5, 3.6)}`,
  curly: `${aLean("#c2593a")}${aNeck(SK.d, 41)}${aEars(12.5, 33, SK.d)}<ellipse cx="32" cy="33" rx="12.5" ry="14" fill="${SK.d}"/><g fill="${HR}">${[[20.5, 27], [21.5, 21.5], [25.5, 17.5], [31, 15.5], [36.5, 16.5], [41, 19.5], [43.5, 25], [27, 22], [33, 20.5], [38.5, 22.5]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="5"/>`).join("")}</g>${aEyes(33, 5)}${aSmile(39, 4)}`,
  tash: `<path d="M7 64c1-12 11-18 25-18s24 6 25 18z" fill="#5b4a9a"/>${aNeck(SK.m, 41)}<path d="M26.5 46l5.5 6 5.5-6z" fill="#fff"/>${aEars(13, 32.5, SK.m)}<ellipse cx="32" cy="32" rx="13" ry="14.5" fill="${SK.m}"/><path d="M19 30q-1.2-15.6 13-15.8 14.2.2 13 15.8-1.4-8-5.6-9.6-9.4 1.6-16.4-1.4-3 2.6-4 11z" fill="${HR}"/><path d="M24 27h5.5M34.5 27H40" stroke="${HR}" stroke-width="1.8" stroke-linecap="round"/>${aEyes(31, 5.5)}<path d="M24.5 38.6q3.6-3.4 7.5-1.2 3.9-2.2 7.5 1.2-3.4 2.4-7.5.8-4.1 1.6-7.5-.8z" fill="${HR}"/><path d="M29 42.4q3 1.4 6 0" stroke="#5b2d1c" stroke-width="1.4" fill="none" stroke-linecap="round"/>`,
  cap: `${aLean("#1f6fb2")}${aNeck(SK.d, 41)}${aEars(12.5, 33, SK.d)}<ellipse cx="32" cy="33" rx="12.5" ry="14" fill="${SK.d}"/><ellipse cx="32" cy="41" rx="9" ry="6" fill="${HR}" opacity=".14"/><path d="M19.4 28q0-14.4 12.6-14.6 12.6.2 12.6 14.6z" fill="#e4572e"/><path d="M30 27.2q13-3.4 23 1.6-11 2.4-23 .6z" fill="#b8401f"/><circle cx="32" cy="13.8" r="1.4" fill="#b8401f"/>${aEyes(33, 5)}${aSmile(38.8, 4)}`,
  bun: `${aLean("#d0577a")}${aNeck(SK.t, 41)}<circle cx="32" cy="13" r="6.2" fill="${HR}"/>${aEars(12.5, 33.5, SK.t)}<ellipse cx="32" cy="33" rx="12.5" ry="14" fill="${SK.t}"/><path d="M19.6 31q-.8-15 12.4-15.2 13.2.2 12.4 15.2-2.4-8.6-12.4-9.6-10 1-12.4 9.6z" fill="${HR}"/><circle cx="19.5" cy="38.2" r="1.3" fill="#e8c14a"/><circle cx="44.5" cy="38.2" r="1.3" fill="#e8c14a"/>${aEyes(33, 5)}${aLips(39)}`,
  flow: `${aLean("#2d8a9e")}<path d="M17 36q-2-24 15-24t15 24l2.5 22q-17.5 6-35 0z" fill="#4a2c1a"/>${aNeck(SK.m, 41)}<ellipse cx="32" cy="32.5" rx="11.8" ry="13.6" fill="${SK.m}"/><path d="M20.4 32q-.2-15.2 11.6-15.6 12 .2 12 14.6-7.6-1.4-13-8.4-3 6.4-10.6 9.4z" fill="#4a2c1a"/>${aEyes(33, 5)}${aLips(39)}`,
};
const AV_LIST = [["boss", "Big Boss"], ["specs", "Specs"], ["hattrick", "Hat-trick"], ["pocket", "Pocket Rocket"], ["rockstar", "Rockstar"], ["curly", "Curly"], ["tash", "The Tash"], ["cap", "Cap On"], ["bun", "Top Knot"], ["flow", "Free Flow"]];
const DUGOUT_AV = size => `<span class="av dgav" style="width:${size}px;height:${size}px;font-size:${Math.round(size * .5)}px">&#127951;</span>`;
function avatarHtml(t, size) {
  size = size || 42; const st = `width:${size}px;height:${size}px;background:${attr((t && t.colour) || "#7c929b")}`;
  if (t && t.avatar && AVATARS[t.avatar]) return `<span class="av avs" style="${st}"><svg viewBox="0 0 64 64" aria-hidden="true">${AVATARS[t.avatar]}</svg></span>`;
  return `<span class="av avi" style="${st};font-size:${Math.round(size * .36)}px">${esc(initials(t ? t.name : "?"))}</span>`;
}
B.avatar = (id, size) => avatarHtml(BOOT.team.find(t => t.id === id), size);
B.meId = () => meId();
B.meBadge = () => isMgr() ? DUGOUT_AV(26) : meId() ? `<button class="mebadge" id="meav" title="Change your avatar">${B.avatar(meId(), 26)}</button>` : "";
/* avatar picker: the backend team / Management for anyone, a sales person for themselves */
B.pickAvatar = function (tid, onDone) {
  const t = BOOT.team.find(x => x.id === tid); if (!t) return; let cur = t.avatar || "";
  const self = !viewer() && !isBE() && meId() === tid;
  const m = modal(`<div class="mh"><h3>Pick an avatar &#183; ${esc(t.name)}</h3><button data-close>&times;</button></div>
   <div class="mbody"><div class="avgrid">${[["", "Initials"]].concat(AV_LIST).map(([k, label]) => `<button class="avopt ${k === cur ? "on" : ""}" data-avk="${k}">${avatarHtml(Object.assign({}, t, { avatar: k }), 72)}<span>${label}</span></button>`).join("")}</div></div>
   <div class="mf"><span class="mut">Shows on the sign-in screen and the Dugout scoreboard.</span><div class="hbtns"><button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="av-go">Save avatar</button></div></div>`, { wide: true });
  m.querySelectorAll("[data-avk]").forEach(b => b.onclick = () => { cur = b.dataset.avk; m.querySelectorAll(".avopt").forEach(x => x.classList.toggle("on", x === b)); });
  m.querySelector("#av-go").onclick = async e => {
    e.target.disabled = true;
    try { await B.api(self ? "my_avatar" : "team_save", self ? { avatar: cur } : { id: tid, avatar: cur }); await reloadBoot(); closeModal(); toast("Avatar saved", "ok"); onDone && onDone(); }
    catch (er) { e.target.disabled = false; toast(er.message, "err"); }
  };
};

/* ---------- tables: column picker, drag-to-resize, click-to-sort — saved per user in the shared database ---------- */
let PREFS = {}, prefsP = null, prefsT = null, keepColMenu = null;
function loadPrefs() { if (!prefsP) prefsP = B.api("prefs").then(j => { PREFS = j.prefs || {}; }).catch(() => { PREFS = {}; }); return prefsP; }
function savePrefs() { clearTimeout(prefsT); prefsT = setTimeout(() => B.api("prefs", { prefs: PREFS }).catch(() => {}), 500); }
const gp = id => PREFS[id] || (PREFS[id] = {});
const gHidden = (id, cols) => gp(id).hid || cols.filter(c => c.hide).map(c => c.k);
function gSort(id, cols, rows) {
  const s = gp(id).sort, c = s && cols.find(x => x.k === s.k); if (!c || !c.sv) return rows;
  const d = s.d === "desc" ? -1 : 1;
  return rows.slice().sort((a, b) => { let x = c.sv(a), y = c.sv(b); if (x == null) x = ""; if (y == null) y = "";
    return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en", { numeric: true })) * d; });
}
function gTable(id, cols, rows, o) {
  o = o || {}; const hid = gHidden(id, cols), vis = cols.filter(c => c.fixed || !hid.includes(c.k)), p = gp(id), w = p.w || {}, s = p.sort || {};
  const cw = c => w[c.k] || c.w || 120, tw = vis.reduce((t, c) => t + cw(c), 0);
  return `<table class="gt ${o.cls || ""}" data-grid="${id}" style="width:${tw}px"><colgroup>${vis.map(c => `<col data-c="${c.k}" style="width:${cw(c)}px">`).join("")}</colgroup>
   <thead><tr>${vis.map(c => `<th data-c="${c.k}" class="${c.num ? "num" : ""} ${c.sv ? "srt" : "nosrt"} ${s.k === c.k ? "on" : ""}" ${c.sv ? 'title="Click to sort"' : ""}>${c.h}${c.sv ? `<i class="sa">${s.k === c.k ? (s.d === "desc" ? "&#9660;" : "&#9650;") : "&#8693;"}</i>` : ""}<span class="rz" title="Drag to resize"></span></th>`).join("")}</tr></thead>
   <tbody>${rows.map(r => `<tr ${o.tr ? o.tr(r) : ""}>${vis.map(c => `<td class="${c.num ? "num tnum" : ""} ${c.tc || ""}">${c.td(r)}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="${vis.length}" class="bempty" style="padding:34px">${o.empty || "Nothing here."}</td></tr>`}${o.more ? o.more(vis.length) : ""}</tbody>
   ${o.foot && rows.length ? `<tfoot><tr>${vis.map(c => `<td class="${c.num ? "num tnum" : ""}">${c.ft ? c.ft(o.foot) : ""}</td>`).join("")}</tr></tfoot>` : ""}</table>`;
}
function gPicker(id, cols) {
  const hid = gHidden(id, cols);
  return `<div class="ms colpick"><button class="xbtn" data-colbtn>&#9638; Columns</button><div class="msmenu" hidden><div class="mut" style="font-size:11.5px;padding:2px 6px 6px">Show columns &#183; drag a header edge to resize, click a header to sort</div><div class="msopts">${cols.filter(c => !c.fixed).map(c => `<label><input type="checkbox" data-colk="${c.k}" ${hid.includes(c.k) ? "" : "checked"}> ${c.label || c.h}</label>`).join("")}</div><div class="msfoot"><button data-colreset>Reset columns, widths &amp; sort</button></div></div></div>`;
}
function gWire(host, id, cols, redraw) {
  const p = gp(id), cb = host.querySelector("[data-colbtn]");
  if (cb) {
    const menu = cb.nextElementSibling;
    cb.onclick = e => { e.stopPropagation(); const h = menu.hidden; document.querySelectorAll(".msmenu").forEach(x => x.hidden = true); menu.hidden = !h; };
    menu.onclick = e => e.stopPropagation();
    if (keepColMenu === id) { menu.hidden = false; keepColMenu = null; }
    menu.querySelectorAll("[data-colk]").forEach(x => x.onchange = () => { const hid = new Set(gHidden(id, cols)); if (x.checked) hid.delete(x.dataset.colk); else hid.add(x.dataset.colk); p.hid = [...hid]; savePrefs(); keepColMenu = id; redraw(); });
    menu.querySelector("[data-colreset]").onclick = () => { delete PREFS[id]; savePrefs(); redraw(); };
  }
  const t = host.querySelector(`table[data-grid="${id}"]`); if (!t) return;
  t.querySelectorAll("th.srt").forEach(th => th.onclick = e => {
    if (e.target.closest(".rz,input")) return;
    const k = th.dataset.c, s = p.sort, c = cols.find(x => x.k === k);
    p.sort = s && s.k === k ? { k, d: s.d === "asc" ? "desc" : "asc" } : { k, d: c.num ? "desc" : "asc" }; savePrefs(); redraw();
  });
  t.querySelectorAll(".rz").forEach(h => {
    h.onclick = e => e.stopPropagation();
    h.onmousedown = e => {
      e.preventDefault(); e.stopPropagation();
      const k = h.parentElement.dataset.c, col = t.querySelector(`col[data-c="${k}"]`), x0 = e.clientX, w0 = parseInt(col.style.width) || h.parentElement.offsetWidth, tw0 = parseInt(t.style.width) || t.offsetWidth;
      document.body.classList.add("rzing");
      const mv = ev => { const nw = Math.max(48, Math.round(w0 + ev.clientX - x0)); col.style.width = nw + "px"; t.style.width = (tw0 - w0 + nw) + "px"; };
      const up = () => { document.removeEventListener("mousemove", mv); document.removeEventListener("mouseup", up); document.body.classList.remove("rzing"); p.w = p.w || {}; p.w[k] = parseInt(col.style.width) || w0; savePrefs(); };
      document.addEventListener("mousemove", mv); document.addEventListener("mouseup", up);
    };
    h.ondblclick = e => { e.stopPropagation(); const k = h.parentElement.dataset.c; if (p.w) { delete p.w[k]; savePrefs(); redraw(); } };
  });
}

/* ---------- who's in ---------- */
B.whoValid = function () {
  const w = ls(WHO_KEY);
  if (w === "backend") { if (BOOT.pin_required && !ss("txy_pin")) return false; B.who = w; return true; }
  if (w === "dugout") { if (BOOT.dugout_pin_required && !ss("txy_pin")) return false; B.who = w; return true; }
  if (w && w.startsWith("tm:") && BOOT.team.some(t => t.active && "tm:" + t.id === w)) { B.who = w; return true; }
  return false;
};
B.renderWho = function (onDone) {
  const el = document.getElementById("who"); el.hidden = false;
  const tm = BOOT.team.filter(t => t.active);
  const cnt = id => BOOT.dealers.filter(d => d.team_id === id && !d.excluded).length;
  el.innerHTML = `<div class="whocard"><div class="ovr">Ten &#215; You &#183; Offline Sales</div><h2>Who's batting?</h2>
   <p>Pick your name &#8212; you'll see your own dealers and orders.</p>
   <div class="tiles">${tm.map(t => `<button class="tile" data-w="tm:${t.id}">${avatarHtml(t, 64)}<span class="tn">${esc(t.name)}</span><span class="td">${cnt(t.id)} dealer${cnt(t.id) === 1 ? "" : "s"}</span></button>`).join("") || '<div class="tblnote" style="grid-column:1/-1">No team members yet &#8212; the backend team adds them in Backend &#8594; Sales team.</div>'}</div>
   <div class="whosep"><span>or</span></div>
   <button class="tile be dg" data-w="dugout">${DUGOUT_AV(42)}<span class="tn">The Dugout &#183; Sales manager</span><span class="td">Whole team's orders, billing &amp; scoreboard &#8212; view only</span></button>
   <button class="tile be" data-w="backend"><span class="av">BE</span><span class="tn">Backend &#183; Billing desk</span><span class="td">All orders &amp; dealers, billing sheets, ERP linking, sales team</span></button>
   <div class="pinrow" id="pinrow" hidden><input type="password" id="bepin" placeholder="PIN" autocomplete="off"><button class="btn primary" id="bepinok">Enter</button></div>
   <div class="gerr" id="whoerr" hidden></div></div>`;
  const done = w => { ls(WHO_KEY, w); B.who = w; ORD = null; ORDERS = null; el.hidden = true; el.innerHTML = ""; onDone && onDone(); };
  let pinFor = null;
  const needPin = w => (w === "backend" && BOOT.pin_required) || (w === "dugout" && BOOT.dugout_pin_required);
  el.querySelectorAll(".tile").forEach(b => b.onclick = () => {
    const w = b.dataset.w;
    if (needPin(w)) { pinFor = w; document.getElementById("pinrow").hidden = false; const pi = document.getElementById("bepin"); pi.placeholder = w === "dugout" ? "Dugout PIN" : "Backend PIN"; pi.value = ""; pi.focus(); return; }
    done(w);
  });
  const go = async () => {
    ss("txy_pin", document.getElementById("bepin").value.trim()); B.who = pinFor;
    try { await B.api("boot"); done(pinFor); } catch (e) { const er = document.getElementById("whoerr"); er.hidden = false; er.textContent = e.message; }
  };
  const ok = document.getElementById("bepinok"); if (ok) { ok.onclick = go; document.getElementById("bepin").onkeydown = e => { if (e.key === "Enter") go(); }; }
};
/* Entry screen: Billing or Sales dashboard. Only Billing asks for a name. */
const MODE_KEY = "txy_mode";
B.mode = () => { const m = ss(MODE_KEY); return m === "billing" || m === "dash" ? m : null; };
B.setMode = m => { if (m !== B.curMode) ORDERS = null; B.curMode = m; ss(MODE_KEY, m); };
B.renderMode = function (onDone) {
  const el = document.getElementById("who"); el.hidden = false;
  el.innerHTML = `<div class="whocard"><div class="ovr">Ten &#215; You &#183; Offline Sales</div><h2>What are we opening?</h2>
   <p>You can switch any time from the top bar.</p>
   <div class="modetiles">
    <button class="mtile" data-m="billing"><span class="mi"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6"/><path d="M9 13h7M9 17h5"/></svg></span><span class="tn">Billing</span>
     <span class="td">Place orders for your dealers and track ordered &#183; billed &#183; pending. Backend: billing desk &amp; ERP order IDs. You'll pick your name next.</span></button>
    <button class="mtile" data-m="dash"><span class="mi"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg></span><span class="tn">Sales dashboard</span>
     <span class="td">Net offline sales by team member, dealer &amp; product, Dealer Lens and Management. No name needed.</span></button>
   </div></div>`;
  el.querySelectorAll("[data-m]").forEach(b => b.onclick = () => {
    const m = b.dataset.m; B.setMode(m); el.hidden = true; el.innerHTML = "";
    if (m === "billing" && !B.whoValid()) B.renderWho(onDone); else onDone && onDone();
  });
};
B.switchUser = function (onDone) { ls(WHO_KEY, null); ss("txy_pin", ""); B.who = null; B.renderWho(onDone); };
B.whoLabel = () => B.who === "backend" ? "Backend" : B.who === "dugout" ? "The Dugout" : (teamName(meId()) || "");
B.isBackend = isBE;
B.isMgr = isMgr;

/* ---------- item master ---------- */
/* two SKUs with the same size in one product (e.g. men's / women's sizing M & W): tag each box with the letters that differ in the SKU */
function sizeTags(g) {
  const by = {}; g.skus.forEach(s => (by[s.size] = by[s.size] || []).push(s));
  Object.values(by).forEach(L => {
    if (L.length < 2) return;
    const same = L.every(s => s.code.length === L[0].code.length);
    L.forEach(s => {
      const tag = same ? [...s.code].filter((ch, i) => L.some(o => o.code[i] !== ch)).join("") : s.code;
      s.lab = s.size + " " + (tag || s.code);
    });
  });
}
B.loadItems = function () {
  if (!itemsP) itemsP = B.api("items").then(j => {
    ITEMS = j.items; ITEM = {}; GROUPS = {}; GLIST = [];
    ITEMS.forEach(([code, name, style, col, size, grp]) => {
      const gk = (style || name) + "|" + col; let g = GROUPS[gk];
      if (!g) { g = GROUPS[gk] = { k: gk, name, style, col: fmtCol(col), grp, skus: [] }; GLIST.push(g); }
      g.skus.push({ code, size: size || "-" });
      ITEM[code.toUpperCase()] = { code, name, style, col: fmtCol(col), size: size || "-", gk };
    });
    GLIST.forEach(g => { g.skus.sort((a, b) => szCmp(a.size, b.size) || a.code.localeCompare(b.code)); sizeTags(g); g.hay = (g.name + " " + g.col + " " + g.style + " " + g.grp + " " + g.skus.map(s => s.code).join(" ")).toLowerCase(); });
    GLIST.sort((a, b) => a.name.localeCompare(b.name) || a.col.localeCompare(b.col));
    return ITEMS;
  }).catch(e => { itemsP = null; throw e; });
  return itemsP;
};

/* ---------- orders data ---------- */
async function ensureOrders(force) {
  if (ORDERS && !force && Date.now() - OAT < 60000) return ORDERS;
  const j = await B.api("orders" + (force === "sync" ? "&sync=1" : ""));
  ORDERS = j.orders; OMETA = j; OAT = Date.now();
  if (j.warning) toast(j.warning, "err");
  return ORDERS;
}
B.invalidate = () => { ORDERS = null; };
B.toast = (m, k) => toast(m, k);
B.getOrders = ensureOrders;
B.STG = STG; B.ACTION = ACTION; B.stagePill = stagePill; B.orders = () => ORDERS;

/* =================================================================== NEW ORDER */
const blankOrd = () => ({ id: null, ref: null, status: null, dealer_id: null, dealer_ov: null, ship_sel: null, po_ref: "", remarks: "", groups: [], lines: {}, gp: {}, gpa: {}, bad: [], repeat_of: null });
const dealerComplete = d => !!(d && d.phone && d.bill_street && d.bill_city && d.bill_pin && d.bill_state && (d.ship_same || (d.ship_street && d.ship_city && d.ship_pin && d.ship_state)));
/* the dealer as used on this order: master details + any edits made for this order only */
function ordDealer() {
  const d = dealerById(ORD.dealer_id); if (!d) return null;
  const m = Object.assign({}, d), ad = d.ship_addrs || [], a0 = ad[0] || {};
  Object.assign(m, { ship_gstin: a0.gstin || "", ship_label: a0.label || "", ship_country: a0.country || d.country });
  const sel = ORD.ship_sel;
  if (sel && sel.idx < 0) Object.assign(m, { ship_same: true, ship_street: d.bill_street, ship_city: d.bill_city, ship_pin: d.bill_pin, ship_state: d.bill_state, ship_gstin: "", ship_label: "Billing address", ship_country: d.country });
  else if (sel) Object.assign(m, { ship_same: false, ship_street: sel.street, ship_city: sel.city, ship_pin: sel.pin, ship_state: sel.state, ship_gstin: sel.gstin || "", ship_label: sel.label || "", ship_country: sel.country || d.country });
  Object.assign(m, ORD.dealer_ov || {}); m.complete = dealerComplete(m); return m;
}
const shipIdx = d => ORD.ship_sel ? ORD.ship_sel.idx : ((d.ship_addrs || []).length ? 0 : -1);
const aText = a => [a.street, a.city, [a.state, a.pin].filter(Boolean).join(" "), a.country && a.country !== "IN" ? a.country : ""].filter(Boolean).join(", ");
const saveLocal = () => { if (ORD && !ORD.id) ls("txy_ord_" + B.who, JSON.stringify(ORD)); };
const loadLocal = () => { try { const v = ls("txy_ord_" + B.who); return v ? Object.assign(blankOrd(), JSON.parse(v)) : null; } catch (e) { return null; } };
const clearLocal = () => ls("txy_ord_" + B.who, null);
function ordHasContent() { return ORD && (ORD.groups.length || ORD.bad.length || ORD.dealer_id); }

async function renderNew() {
  const host = document.getElementById("b-new");
  if (!ORD) ORD = loadLocal() || blankOrd();
  if (!ITEMS) {
    host.innerHTML = loading("Loading the item master from ERP…");
    try { await B.loadItems(); } catch (e) { host.innerHTML = errCard("Couldn't load the item master: " + e.message); return; }
    if (tab !== "b-new") return;
  }
  if (ORD.dealer_id && !myDealers().some(d => d.id === ORD.dealer_id)) ORD.dealer_id = null;
  const editing = !!ORD.id, submitted = ORD.status === "submitted";
  host.innerHTML = `
  <div class="ohead"><div><h2>${editing ? "Edit order " + esc(ORD.ref) : "New order"}</h2><div class="mut">Pick the dealer, add products with sizes &amp; quantities, then submit to billing.</div></div>
    <div class="hbtns">${editing ? '<button class="btn ghost" data-act="discard">Discard changes</button>' : (ordHasContent() ? '<button class="btn ghost" data-act="clear">Start over</button>' : "")}</div></div>
  ${!editing && ORD.repeat_of ? `<div class="lockbox" style="margin-bottom:14px"><span class="lk">&#8635;</span><div><b>Copied from ${esc(ORD.repeat_of)}.</b> <span class="mut">Same dealer, products, sizes, quantities and prices &#8212; change anything you need, check the stock bars, then submit. Nothing is placed until you submit.</span></div></div>` : ""}
  ${editing && ORD.sheet_at ? `<div class="lockbox" style="margin-bottom:14px"><span class="lk">&#9888;</span><div><b>The billing sheet for this order was already created${ORD.billed ? ` and ${units(ORD.billed)} units are billed in ERP` : ""}.</b><br><span class="mut">Your changes update ordered and pending quantities here. If ERP needs them too, re-download the billing sheet after saving. Billed quantities still come from ERP.</span></div></div>` : ""}
  <div class="card"><div class="head"><h3><span class="stepn">1</span>Dealer</h3><button class="btn ghost sm" data-act="newdealer">+ New dealer</button></div>
      <div id="dcombo"></div><div id="dsum"></div></div>
  <div class="card" style="margin-top:14px"><div class="head"><h3><span class="stepn">2</span>Products &amp; sizes</h3>
      <div class="hbtns"><button class="btn primary sm" data-act="addprod">+ Add product</button><button class="btn ghost sm" data-act="tpl">&#8595; Excel template</button><label class="btn ghost sm" title="Upload a filled template">&#8593; Upload Excel<input type="file" id="oup" accept=".xlsx,.xls,.csv" hidden></label></div></div>
    <div class="psearch"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input id="ps" placeholder="Search product, style, colour or SKU and press Enter…" autocomplete="off"><div class="presults" id="pres" hidden></div></div>
    <div id="obad"></div><div class="stkbar" id="stkbar"></div><div class="wbox" id="prcerr" hidden style="margin-bottom:8px"><span></span> <button class="lnk" id="prcre">Try again</button></div><div id="olines"></div><div id="paddslot"></div></div>
  <div class="card" style="margin-top:14px"><div class="head"><h3><span class="stepn">3</span>Remarks <span class="mut" style="font-weight:500;font-size:12.5px">&#183; optional</span></h3></div>
    <textarea id="orem" class="oremarks" maxlength="1000" rows="3" placeholder="Notes for the billing / backend team, e.g. ship by Friday, dealer wants the blue pairs first, scheme price agreed with&#8230;">${esc(ORD.remarks || "")}</textarea></div>
  <div class="savebar"><div class="stot" id="otot"></div><div class="spacer"></div>
    ${submitted ? "" : '<button class="btn ghost" data-act="draft">Save draft</button>'}
    <button class="btn primary" data-act="submit">${submitted ? "Save changes" : "Submit to billing &#8594;"}</button></div>`;
  host.querySelector("#prcre").onclick = () => { PRC.err = ""; host.querySelector("#prcerr").hidden = true; drawLines(); };
  drawDealerCombo(); drawDealerSum(); drawBad(); drawLines(); wireSearch();
  host.querySelector("#orem").oninput = e => { ORD.remarks = e.target.value; saveLocal(); };
  host.querySelector("#oup").onchange = e => { const f = e.target.files[0]; e.target.value = ""; if (f) importFile(f); };
  host.querySelectorAll("[data-act]").forEach(b => b.onclick = () => {
    const a = b.dataset.act;
    if (a === "addprod") { const ps = document.getElementById("ps"); ps.scrollIntoView({ block: "center", behavior: "smooth" }); ps.focus(); return; }
    if (a === "newdealer") dealerForm(null, d => { ORD.dealer_id = d.id; saveLocal(); drawDealerCombo(); drawDealerSum(); drawLines(); });
    else if (a === "tpl") downloadTemplate();
    else if (a === "clear") { if (confirm("Clear this order and start over?")) { ORD = blankOrd(); clearLocal(); renderNew(); } }
    else if (a === "discard") { ORD = null; show("b-orders"); }
    else if (a === "draft") saveOrder("draft");
    else if (a === "submit") saveOrder("submit");
  });
}

function drawDealerCombo() {
  const host = document.getElementById("dcombo"); if (!host) return;
  const list = myDealers(), cur = dealerById(ORD.dealer_id);
  host.innerHTML = `<div class="ms" style="min-width:0"><button class="msbtn" id="dbtn"><span>${cur ? esc(cur.name) : '<span style="color:var(--muted);font-weight:500">Select an existing dealer…</span>'}</span><span class="car">&#9662;</span></button>
   <div class="msmenu" id="dmenu" hidden style="width:100%"><input type="search" id="dsrch" placeholder="Search ${list.length} dealer${list.length === 1 ? "" : "s"}…"><div class="msopts" id="dopts"></div>
   <div class="msfoot"><button id="dnew">+ New dealer</button><span style="color:var(--muted)">${isBE() ? "all dealers" : "dealers tagged to you"}</span></div></div></div>`;
  const menu = host.querySelector("#dmenu"), srch = host.querySelector("#dsrch"), opts = host.querySelector("#dopts");
  function paint(q) {
    q = (q || "").toLowerCase();
    const f = list.filter(d => (d.name + " " + (d.bill_city || "") + " " + (d.gstin || "") + " " + (d.phone || "")).toLowerCase().includes(q));
    opts.innerHTML = f.map(d => `<div class="dopt ${d.id === ORD.dealer_id ? "on" : ""}" data-d="${d.id}"><b>${esc(d.name)}</b><span>${esc([d.bill_city, d.bill_state].filter(Boolean).join(", ") || "no address yet")}${d.complete ? "" : ' &#183; <i class="wtxt">details incomplete</i>'}</span></div>`).join("")
      || `<div class="tblnote" style="padding:10px">${list.length ? "No match." : "No dealers yet — add your first one."}</div>`;
    opts.querySelectorAll(".dopt").forEach(o => o.onclick = () => { if (ORD.dealer_id !== +o.dataset.d) { ORD.dealer_ov = null; ORD.ship_sel = null; } ORD.dealer_id = +o.dataset.d; saveLocal(); menu.hidden = true; drawDealerCombo(); drawDealerSum(); drawLines(); });
  }
  host.querySelector("#dbtn").onclick = e => { e.stopPropagation(); menu.hidden = !menu.hidden; if (!menu.hidden) { paint(""); srch.focus(); } };
  menu.onclick = e => e.stopPropagation();
  srch.oninput = () => paint(srch.value);
  host.querySelector("#dnew").onclick = () => { menu.hidden = true; dealerForm(null, d => { ORD.dealer_id = d.id; saveLocal(); drawDealerCombo(); drawDealerSum(); drawLines(); }); };
}
function addrText(d, p) { return [d[p + "_street"], d[p + "_city"], [d[p + "_state"], d[p + "_pin"]].filter(Boolean).join(" ")].filter(Boolean).join(", "); }
function drawDealerSum() {
  const el = document.getElementById("dsum"); if (!el) return; const d = ordDealer();
  if (!d) { el.innerHTML = `<div class="tblnote" style="margin-top:10px">First order for a dealer? Use <b>+ New dealer</b> to add their details once &#8212; next time just pick them here.</div>`; return; }
  el.innerHTML = `<div class="dsum"><label class="chk intlchk" style="margin:0 0 8px"><input type="checkbox" id="ointl" ${d.is_intl ? "checked" : ""}> <b>International order</b> <span class="mut">&#8212; ships outside India: no GSTIN, country code on the billing sheet</span></label>${d.complete ? "" : `<div class="wbox">Some details are missing &#8212; billing needs a mobile number and address. <button class="lnk" data-ed>Add them for this order</button></div>`}
    ${ORD.dealer_ov ? `<div class="ovbox">&#9998; Edited for <b>this order only</b> &#8212; the dealer master is unchanged. <button class="lnk" data-undo>Undo</button></div>` : ""}
    ${d.is_intl ? `<div class="kv"><span>Customer</span><b>International &#183; ${esc(d.country || "")}</b></div>` : `<div class="kv"><span>GSTIN</span><b>${esc(d.gstin || "— not registered")}</b></div>`}
    <div class="kv"><span>${d.is_intl ? "Phone" : "Mobile"}</span><b>${esc(d.phone || "—")}</b></div>
    <div class="kv"><span>Bill to</span><b>${esc(addrText(d, "bill") || "—")}${d.is_intl && d.country ? ", " + esc(d.country) : ""}</b></div>
    ${(() => { const base = dealerById(ORD.dealer_id), ad = base.ship_addrs || [];
      if (!ad.length || (ORD.dealer_ov && ORD.dealer_ov.ship_street !== undefined)) return `<div class="kv"><span>Ship to</span><b>${d.ship_same ? "Same as billing" : (d.ship_label ? esc(d.ship_label) + " &#183; " : "") + esc(addrText(d, "ship") || "—")}${d.ship_gstin ? " &#183; GSTIN " + esc(d.ship_gstin) : ""}</b></div>`;
      const cur = shipIdx(base);
      return `<div class="kv"><span>Ship to</span><select id="oship" class="shipsel"><option value="-1" ${cur < 0 ? "selected" : ""}>Billing address &#8212; ${esc(base.bill_city || "")}</option>${ad.map((a, i) => `<option value="${i}" ${cur === i ? "selected" : ""}>${esc((a.label ? a.label + " — " : "") + aText(a))}</option>`).join("")}</select></div>${cur >= 0 && ad[cur] && ad[cur].gstin ? `<div class="kv"><span></span><span class="mut">Shipping GSTIN ${esc(ad[cur].gstin)}</span></div>` : ""}`; })()}
    ${d.complete ? '<button class="lnk" data-ed>Edit details for this order</button>' : ""}</div>`;
  el.querySelectorAll("[data-ed]").forEach(b => b.onclick = () => editOrdDealer());
  const ic = el.querySelector("#ointl"); if (ic) ic.onchange = () => editOrdDealer({ is_intl: ic.checked });
  const u = el.querySelector("[data-undo]"); if (u) u.onclick = () => { ORD.dealer_ov = null; saveLocal(); drawDealerSum(); };
  const sh = el.querySelector("#oship"); if (sh) sh.onchange = () => { const i = +sh.value, ad = dealerById(ORD.dealer_id).ship_addrs || []; ORD.ship_sel = i < 0 ? { idx: -1 } : Object.assign({ idx: i }, ad[i]); saveLocal(); drawDealerSum(); };
}
function editOrdDealer(preset) {
  const d = ordDealer(); if (!d) return;
  const before = ordDealer();
  dealerForm(Object.assign({}, d, preset || {}), cd => { const ov = {}; ["gstin", "phone", "contact", "email", "bill_street", "bill_city", "bill_pin", "bill_state", "country", "is_intl", "ship_same", "ship_street", "ship_city", "ship_pin", "ship_state", "ship_gstin", "ship_label", "ship_country"].forEach(k => ov[k] = cd[k]);
    const norm = v => String(v == null ? "" : v === true ? 1 : v === false ? 0 : v);
    const same = Object.keys(ov).every(k => norm(ov[k]) === norm(before[k])) && !ORD.dealer_ov;
    ORD.dealer_ov = same ? null : ov; saveLocal(); drawDealerSum(); }, { orderOnly: true, onCancel: drawDealerSum });
}

/* product search */
function wireSearch() {
  const inp = document.getElementById("ps"), res = document.getElementById("pres"); let hits = [], hi = 0;
  function find(q) {
    q = q.trim().toLowerCase(); if (!q) return [];
    const ex = ITEM[q.toUpperCase()]; const toks = q.split(/\s+/);
    let out = GLIST.filter(g => toks.every(t => g.hay.includes(t)));
    if (ex) out = [GROUPS[ex.gk]].concat(out.filter(g => g.k !== ex.gk));
    return out.slice(0, 14);
  }
  function paint() {
    if (!hits.length) { res.innerHTML = inp.value.trim() ? `<div class="pr none">No product matches &#8220;${esc(inp.value.trim())}&#8221;</div>` : ""; res.hidden = !inp.value.trim(); return; }
    res.innerHTML = hits.map((g, i) => `<div class="pr ${i === hi ? "hi" : ""}" data-i="${i}"><div><b>${esc(g.name)}</b>${g.col ? ` <span class="pc">${esc(g.col)}</span>` : ""}</div><div class="mut">${esc(g.style || g.skus[0].code)} &#183; ${g.skus.length > 1 ? "sizes " + esc(g.skus[0].size) + "–" + esc(g.skus[g.skus.length - 1].size) : esc(g.skus[0].code)}${ORD.groups.includes(g.k) ? ' &#183; <b class="ptxt">in order</b>' : ""}</div></div>`).join("");
    res.hidden = false;
    res.querySelectorAll(".pr[data-i]").forEach(r => r.onmousedown = e => { e.preventDefault(); pick(+r.dataset.i); });
  }
  function pick(i) {
    const g = hits[i]; if (!g) return;
    const ex = ITEM[inp.value.trim().toUpperCase()];
    if (!ORD.groups.includes(g.k)) ORD.groups.push(g.k);
    saveLocal(); inp.value = ""; hits = []; res.hidden = true; drawLines();
    const sel = ex && ex.gk === g.k ? `input[data-sku="${CSS.escape(ex.code)}"]` : `tr[data-g="${CSS.escape(g.k)}"] input.q`;
    const t = document.querySelector("#olines " + sel); if (t) { t.scrollIntoView({ block: "center", behavior: "smooth" }); t.focus(); }
  }
  inp.oninput = () => { hits = find(inp.value); hi = 0; paint(); };
  inp.onkeydown = e => {
    if (e.key === "ArrowDown") { e.preventDefault(); hi = Math.min(hits.length - 1, hi + 1); paint(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); hi = Math.max(0, hi - 1); paint(); }
    else if (e.key === "Enter") { e.preventDefault(); pick(hi); }
    else if (e.key === "Escape") { res.hidden = true; }
  };
  inp.onblur = () => setTimeout(() => res.hidden = true, 120);
  inp.onfocus = () => { if (hits.length) res.hidden = false; };
}

/* lines grid */
function groupOf(gk) { return GROUPS[gk] || { k: gk, name: gk.replace(/^~/, ""), col: "", style: "", skus: [{ code: gk.replace(/^~/, ""), size: "-" }] }; }
function grpPrice(g) {
  const ps = [...new Set(g.skus.map(s => ORD.lines[s.code]).filter(Boolean).map(l => l.price))];
  if (ps.length === 1) return ps[0] || "";
  if (ps.length > 1) return null;
  return ORD.gp[g.k] || "";
}
/* price auto-fill: this dealer's last price for the product, else the price used most often in the last 120 days */
const PRC = { by: {}, busy: {}, err: "" };
const prcKey = () => (ORD.dealer_id || 0) + ":" + (ORD.id || 0);
async function loadPrices() {
  const k = prcKey(); if (PRC.by[k] || PRC.busy[k]) return;
  PRC.busy[k] = true;
  // a failed load is not cached: the next redraw tries again, and the reason shows above the product list
  try { PRC.by[k] = await B.api("prices", { dealer_id: ORD.dealer_id, exclude: ORD.id }); PRC.err = ""; } catch (e) { PRC.err = e.message || "network error"; }
  delete PRC.busy[k];
  if (PRC.err) { const n = document.getElementById("prcerr"); if (n) { n.hidden = false; n.querySelector("span").textContent = "Couldn't load past prices: " + PRC.err; } return; }
  if (k === prcKey() && document.getElementById("olines")) drawLines();
}
/* all SKUs of the same style in every colour (prices are usually the same across colours) */
let STYLE_IX = null;
const styleSkus = g => {
  if (!STYLE_IX) { STYLE_IX = {}; Object.values(GROUPS).forEach(x => { const sk = x.k.split("|")[0]; (STYLE_IX[sk] = STYLE_IX[sk] || []).push(...x.skus); }); }
  return STYLE_IX[g.k.split("|")[0]] || g.skus;
};
function autoPrice(g) {
  const P = PRC.by[prcKey()]; if (!P) return null;
  const lastOf = skus => { let best = null; skus.forEach(s => { const x = P.dealer[s.code.toUpperCase()]; if (x && (!best || (x.t || x.d) > (best.t || best.d))) best = x; }); return best; };
  const usual = skus => { const votes = {}; skus.forEach(s => { const x = P.common[s.code.toUpperCase()]; if (x) votes[x.p] = (votes[x.p] || 0) + x.n; });
    const top = Object.entries(votes).sort((a, b) => b[1] - a[1])[0]; return top ? { p: +top[0], n: top[1] } : null; };
  const all = styleSkus(g);
  // 1) this dealer, this product  2) this dealer, same style in another colour  3) usual price, this product  4) usual price, same style
  let b = lastOf(g.skus); if (b) return { p: b.p, src: "dealer", ref: b.ref, d: b.d };
  b = lastOf(all); if (b) return { p: b.p, src: "dealer", ref: b.ref, d: b.d, oc: 1 };
  let u = usual(g.skus); if (u) return { p: u.p, src: "common", n: u.n };
  u = usual(all); return u ? { p: u.p, src: "common", n: u.n, oc: 1 } : null;
}
/* fills only products with no price yet, or ones filled earlier for another dealer; never overwrites a typed price */
function applyAutoPrices() {
  if (!ORD.groups.length) return;
  if (!PRC.by[prcKey()]) { loadPrices(); return; }
  ORD.groups.forEach(gk => {
    const g = groupOf(gk), was = ORD.gpa[gk], cur = grpPrice(g);
    if (cur === null) return;                                   // mixed prices across sizes: leave as typed
    if (cur && !(was && was.dl !== (ORD.dealer_id || 0))) return; // has a price (typed, or already auto for this dealer)
    const a = autoPrice(g);
    if (!a) { if (was) { delete ORD.gpa[gk]; } return; }
    ORD.gp[gk] = a.p; ORD.gpa[gk] = Object.assign(a, { dl: ORD.dealer_id || 0 });
    g.skus.forEach(s => { const l = ORD.lines[s.code]; if (l && (!l.price || was)) l.price = a.p; });
  });
  saveLocal();
}
const pHint = gk => { const a = ORD.gpa[gk]; if (!a) return "";
  return a.src === "dealer" ? `<div class="phint" title="This dealer's price on ${attr(a.ref)}${a.oc ? " (same style, another colour)" : ""}">last price${a.oc ? " (other colour)" : ""} &#183; ${esc(a.ref)}${a.d ? ", " + dShort(a.d) : ""}</div>`
    : `<div class="phint" title="No earlier order for this dealer: the price used most often for this ${a.oc ? "style (any colour)" : "product"} in the last 120 days (${a.n} order line${a.n === 1 ? "" : "s"})">usual recent price${a.oc ? " (style)" : ""}</div>`; };
function grpTot(g) { let q = 0, v = 0; g.skus.forEach(s => { const l = ORD.lines[s.code]; if (l) { q += l.qty; v += l.qty * (l.price || 0); } }); return [q, v]; }
/* live stock under each size box (ERP bins, same warehouse rules as 10XU Stockroom) */
const STK = { by: {}, wh: [], at: "", busy: false, err: "", sel: ls("txy_stkwh") || "" };
const stkQty = code => { const s = STK.by[code.toUpperCase()]; if (!s) return null; return STK.sel ? (s[STK.sel] || 0) : Object.values(s).reduce((t, q) => t + q, 0); };
const stkTip = code => { const s = STK.by[code.toUpperCase()]; if (!s) return ""; const p = STK.wh.filter(w => s[w.k]).map(w => w.name + " " + units(s[w.k])); return "In stock: " + (p.join(" · ") || "none in any warehouse"); };
async function loadStock(fresh) {
  const codes = ORD.groups.flatMap(gk => groupOf(gk).skus.map(s => s.code)), need = fresh ? codes : codes.filter(c => !STK.by[c.toUpperCase()]);
  if (!need.length || STK.busy) return;
  STK.busy = true; STK.err = ""; paintStock();
  try { const r = await B.api("stock", { skus: need, fresh: !!fresh }); Object.assign(STK.by, r.stock); STK.wh = r.wh; STK.at = r.at; need.forEach(c => { if (!STK.by[c.toUpperCase()]) STK.by[c.toUpperCase()] = {}; }); }
  catch (e) { STK.err = e.message; }
  STK.busy = false; paintStock();
}
function paintStock() {
  document.querySelectorAll("#olines .szs").forEach(row => { row.style.setProperty("--smax", Math.max(1, ...[...row.querySelectorAll("input.q")].map(i => stkQty(i.dataset.sku) || 0))); });
  document.querySelectorAll("#olines .sz").forEach(lb => {
    const inp = lb.querySelector("input.q"), code = inp.dataset.sku, q = stkQty(code), want = parseInt(inp.value || "0", 10);
    let el = lb.querySelector(".stk"); if (!el) { el = document.createElement("i"); el.className = "stk"; lb.appendChild(el); }
    el.textContent = q === null ? (STK.busy ? "…" : "") : units(q);
    el.className = "stk " + (q === null ? "na" : q === 0 ? "none" : q <= 5 ? "low" : "ok");
    el.style.setProperty("--s", q || 0);
    lb.classList.toggle("over", q !== null && want > q);
    lb.title = code + (q === null ? "" : "\n" + stkTip(code)) + (q !== null && want > q ? "\nOrdered " + want + " but only " + units(q) + " in stock" + (STK.sel ? " in " + (STK.wh.find(w => w.k === STK.sel) || {}).name : "") : "");
  });
  const bar = document.getElementById("stkbar"); if (!bar) return;
  const opts = [{ k: "", name: "All warehouses" }].concat(STK.wh.length ? STK.wh : []);
  bar.innerHTML = ORD.groups.length ? `<span class="mut">Stock in</span> <select id="stkwh">${opts.map(w => `<option value="${w.k}" ${w.k === STK.sel ? "selected" : ""}>${esc(w.name)}</option>`).join("")}</select>
    <span class="mut">${STK.err ? `<span class="neg">Couldn't load stock: ${esc(STK.err)}</span>` : STK.busy ? "Checking ERP&#8230;" : STK.at ? "live from ERP &#183; as of " + new Date(STK.at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : ""}</span>
    <button class="lnk" id="stkre" ${STK.busy ? "disabled" : ""}>&#8635; Refresh</button><span class="mut" style="margin-left:auto"><span class="stkkey"><i class="ok"></i>in stock <i class="low"></i>5 or fewer <i class="none"></i>none</span> &#183; longer bar = deeper stock in that size &#183; red box = ordering more than in stock (still allowed)</span>` : "";
  const sel = bar.querySelector("#stkwh"); if (sel) sel.onchange = () => { STK.sel = sel.value; ls("txy_stkwh", sel.value || null); paintStock(); };
  const re = bar.querySelector("#stkre"); if (re) re.onclick = () => loadStock(true);
}
function drawLines() {
  const el = document.getElementById("olines"); if (!el) return;
  placeSearch();
  applyAutoPrices();
  if (!ORD.groups.length) { el.innerHTML = `<div class="lempty"><b>No products yet.</b><br>Click <b>+ Add product</b> or search above &#8212; each product opens a size run so you can type quantities straight across &#8212; or fill the Excel template and upload it.</div>`; updTot(); paintStock(); return; }
  el.innerHTML = `<div class="scroll"><table class="ltbl"><thead><tr><th>Product</th><th>Sizes &amp; quantity</th><th class="num">Price / unit<br><span style="text-transform:none;letter-spacing:0;font-weight:500">incl. GST</span></th><th class="num">Units</th><th class="num">Value</th><th></th></tr></thead><tbody>
   ${ORD.groups.map(gk => { const g = groupOf(gk), p = grpPrice(g), [q, v] = grpTot(g);
     return `<tr data-g="${attr(gk)}"><td class="pcell"><b>${esc(g.name)}</b><div class="mut">${esc([g.col, g.style].filter(Boolean).join(" · "))}</div></td>
      <td><div class="szs">${g.skus.map(s => { const l = ORD.lines[s.code]; return `<label class="sz ${l ? "has" : ""}" title="${attr(s.code)}"><span>${esc(s.lab || s.size)}</span><input class="q" data-sku="${attr(s.code)}" inputmode="numeric" value="${l ? l.qty : ""}" autocomplete="off"></label>`; }).join("")}</div></td>
      <td class="num"><div class="pin"><span>&#8377;</span><input class="pr ${ORD.gpa[gk] ? "auto" : ""}" inputmode="decimal" value="${p === null ? "" : p}" placeholder="${p === null ? "mixed" : "0"}"></div>${pHint(gk)}</td>
      <td class="num tnum gq">${units(q)}</td><td class="num tnum gv">${money(v)}</td>
      <td><button class="rm" title="Remove product">&times;</button></td></tr>`; }).join("")}
   </tbody></table></div>`;
  el.querySelectorAll("tr[data-g]").forEach(tr => {
    const gk = tr.dataset.g, g = groupOf(gk);
    tr.querySelectorAll("input.q").forEach(inp => {
      inp.oninput = () => {
        const v = inp.value.replace(/[^\d]/g, ""); if (v !== inp.value) inp.value = v;
        const sku = inp.dataset.sku, n = parseInt(v || "0", 10);
        if (n > 0) { const pv = grpPrice(g); ORD.lines[sku] = { qty: n, price: ORD.lines[sku] ? ORD.lines[sku].price : (pv || ORD.gp[gk] || 0) }; }
        else delete ORD.lines[sku];
        inp.parentElement.classList.toggle("has", n > 0); updRow(tr, g); saveLocal(); paintStock();
      };
      inp.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); const all = [...document.querySelectorAll("#olines input.q")], i = all.indexOf(inp); if (all[i + 1]) all[i + 1].focus(); else document.getElementById("ps").focus(); } };
    });
    const pr = tr.querySelector("input.pr");
    pr.oninput = () => { const v = num(pr.value); ORD.gp[gk] = isNaN(v) ? 0 : v; g.skus.forEach(s => { if (ORD.lines[s.code]) ORD.lines[s.code].price = ORD.gp[gk]; }); pr.classList.remove("miss", "auto"); pr.placeholder = "0"; delete ORD.gpa[gk]; const h = pr.parentElement.parentElement.querySelector(".phint"); if (h) h.remove(); updRow(tr, g); saveLocal(); };
    tr.querySelector(".rm").onclick = () => {
      const [q] = grpTot(g); if (q && !confirm("Remove " + g.name + (g.col ? " (" + g.col + ")" : "") + " from the order?")) return;
      g.skus.forEach(s => delete ORD.lines[s.code]); ORD.groups = ORD.groups.filter(x => x !== gk); delete ORD.gp[gk]; delete ORD.gpa[gk]; saveLocal(); drawLines();
    };
  });
  updTot(); paintStock(); loadStock();
}
/* the product search sits above the table while empty, then moves below it as the "+ Add product" row */
function placeSearch() {
  const box = document.querySelector(".psearch"), slot = document.getElementById("paddslot"), lines = document.getElementById("olines"); if (!box || !slot) return;
  const has = ORD.groups.length > 0, inp = box.querySelector("#ps");
  if (has && box.parentElement !== slot) slot.appendChild(box); else if (!has && box.parentElement === slot) lines.parentElement.insertBefore(box, document.getElementById("obad"));
  box.classList.toggle("padd", has);
  inp.placeholder = has ? "+ Add another product — search style, colour or SKU and press Enter…" : "Search product, style, colour or SKU and press Enter…";
}
function updRow(tr, g) { const [q, v] = grpTot(g); tr.querySelector(".gq").textContent = units(q); tr.querySelector(".gv").textContent = money(v); updTot(); }
function updTot() {
  const el = document.getElementById("otot"); if (!el) return;
  let q = 0, v = 0, n = 0; Object.values(ORD.lines).forEach(l => { q += l.qty; v += l.qty * (l.price || 0); n++; });
  el.innerHTML = `<b class="tnum">${units(q)}</b> units &#183; <b class="tnum">${money(v)}</b> <span class="mut">&#183; ${ORD.groups.length} product${ORD.groups.length === 1 ? "" : "s"}, ${n} SKU${n === 1 ? "" : "s"}${ORD.bad.length ? ` &#183; <b class="wtxt">${ORD.bad.length} row${ORD.bad.length === 1 ? "" : "s"} need attention</b>` : ""}</span>`;
}
function addLine(code, qty, price) {
  const it = ITEM[code.toUpperCase()]; if (!it) return "SKU not found in the item master";
  const cur = ORD.lines[it.code];
  if (cur && price && cur.price && Math.abs(cur.price - price) > 0.001) return `Already in the order at ₹${cur.price} — different price`;
  ORD.lines[it.code] = { qty: (cur ? cur.qty : 0) + qty, price: price || (cur && cur.price) || ORD.gp[it.gk] || 0 };
  if (!ORD.groups.includes(it.gk)) ORD.groups.push(it.gk);
  return null;
}

/* rows needing attention (unknown SKUs etc.) */
function drawBad() {
  const el = document.getElementById("obad"); if (!el) return;
  if (!ORD.bad.length) { el.innerHTML = ""; updTot(); return; }
  el.innerHTML = `<div class="badbox"><div class="bh"><b>${ORD.bad.length} row${ORD.bad.length === 1 ? "" : "s"} need attention</b><span class="mut">Fix the SKU and press Apply, or remove the row. The order can't be submitted until these are cleared.</span><button class="lnk" data-clrbad>Remove all</button></div>
   <table class="ltbl"><thead><tr><th>SKU</th><th class="num">Qty</th><th class="num">Price</th><th>Problem</th><th></th></tr></thead><tbody>
   ${ORD.bad.map((b, i) => `<tr data-b="${i}"><td><input class="bs" value="${attr(b.sku)}"></td><td class="num"><input class="bq" value="${attr(b.qty)}" inputmode="numeric"></td><td class="num"><input class="bp" value="${attr(b.price)}" inputmode="decimal"></td><td class="wtxt">${esc(b.why)}</td><td style="white-space:nowrap"><button class="btn sm" data-ap>Apply</button> <button class="rm" data-rmb>&times;</button></td></tr>`).join("")}
   </tbody></table></div>`;
  el.querySelector("[data-clrbad]").onclick = () => { ORD.bad = []; saveLocal(); drawBad(); };
  el.querySelectorAll("tr[data-b]").forEach(tr => {
    const i = +tr.dataset.b;
    tr.querySelector("[data-rmb]").onclick = () => { ORD.bad.splice(i, 1); saveLocal(); drawBad(); };
    tr.querySelector("[data-ap]").onclick = () => {
      const sku = tr.querySelector(".bs").value.trim().toUpperCase(), q = num(tr.querySelector(".bq").value), p = num(tr.querySelector(".bp").value);
      let why = null;
      if (!(q > 0) || q !== Math.round(q)) why = "Quantity must be a whole number above 0";
      else why = addLine(sku, q, p > 0 ? p : 0);
      if (why) { ORD.bad[i] = { sku, qty: tr.querySelector(".bq").value, price: tr.querySelector(".bp").value, why }; }
      else ORD.bad.splice(i, 1);
      saveLocal(); drawBad(); drawLines();
    };
  });
  updTot();
}

/* Excel template + upload */
function downloadTemplate() {
  if (!window.XLSX) { toast("Excel library didn't load — check your connection", "err"); return; }
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([["SKU Code", "Quantity", "Price per unit (incl. GST)"]]);
  ws["!cols"] = [{ wch: 18 }, { wch: 10 }, { wch: 24 }];
  XLSX.utils.book_append_sheet(wb, ws, "Order");
  const how = XLSX.utils.aoa_to_sheet([
    ["How to fill this order template"], [""],
    ["1. One row per SKU (each size is its own SKU). Use the 'Catalogue' sheet to find SKU codes."],
    ["2. Quantity = whole number of units. Price = per unit, INCLUDING GST."],
    ["3. Keep the column headers on the 'Order' sheet as they are."],
    ["4. In the app: New order > pick the dealer > Upload Excel. Unknown SKUs are flagged for you to fix."],
  ]); how["!cols"] = [{ wch: 100 }];
  XLSX.utils.book_append_sheet(wb, how, "How to fill");
  const cat = [["SKU Code", "Product", "Colour", "Size", "Style", "Category"]];
  GLIST.forEach(g => g.skus.forEach(s => cat.push([s.code, g.name, g.col, s.lab || s.size, g.style, g.grp])));
  const cws = XLSX.utils.aoa_to_sheet(cat); cws["!cols"] = [{ wch: 18 }, { wch: 30 }, { wch: 28 }, { wch: 8 }, { wch: 12 }, { wch: 16 }];
  XLSX.utils.book_append_sheet(wb, cws, "Catalogue");
  XLSX.writeFile(wb, "TenXYou_Order_Template.xlsx");
}
async function importFile(file) {
  if (!window.XLSX) { toast("Excel library didn't load — check your connection", "err"); return; }
  let rows;
  try {
    const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
    const ws = wb.Sheets["Order"] || wb.Sheets[wb.SheetNames[0]];
    rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: true });
  } catch (e) { toast("Couldn't read that file: " + e.message, "err"); return; }
  const hi = rows.findIndex(r => r.some(c => /sku|variant/i.test(String(c))));
  if (hi < 0) { toast("Couldn't find a 'SKU Code' column — please use the Excel template", "err"); return; }
  const h = rows[hi].map(c => String(c).toLowerCase());
  const ci = h.findIndex(c => /sku|variant/.test(c)), qi = h.findIndex(c => /qty|quantity/.test(c)), pi = h.findIndex(c => /price|rate/.test(c));
  if (qi < 0) { toast("Couldn't find a 'Quantity' column — please use the Excel template", "err"); return; }
  let ok = 0, bad = 0;
  rows.slice(hi + 1).forEach(r => {
    const sku = String(r[ci] == null ? "" : r[ci]).trim().toUpperCase(); if (!sku) return;
    const q = num(r[qi]), p = pi >= 0 ? num(r[pi]) : NaN;
    let why = null;
    if (!(q > 0) || q !== Math.round(q)) why = "Quantity must be a whole number above 0";
    else if (!(p > 0)) why = ITEM[sku] ? "Price missing" : "SKU not found in the item master";
    else why = addLine(sku, q, p);
    if (why) { ORD.bad.push({ sku, qty: r[qi], price: pi >= 0 ? r[pi] : "", why }); bad++; } else ok++;
  });
  saveLocal(); drawBad(); drawLines();
  toast(`Imported ${ok} line${ok === 1 ? "" : "s"}` + (bad ? ` · ${bad} need attention` : ""), bad ? "warn" : "ok");
}

let saving = false;
async function saveOrder(action, confirmed) {
  if (!ORD || saving) return;
  const d = dealerById(ORD.dealer_id);
  if (!d) { toast("Pick a dealer first", "err"); document.getElementById("dbtn").focus(); return; }
  const lines = Object.entries(ORD.lines).filter(([, l]) => l.qty > 0).map(([sku, l]) => ({ sku, qty: l.qty, price: l.price }));
  if (action === "submit") {
    if (ORD.bad.length) { toast("Clear the rows that need attention first", "err"); document.getElementById("obad").scrollIntoView({ block: "center" }); return; }
    if (!lines.length) { toast("Add at least one size with a quantity", "err"); return; }
    let miss = 0;
    document.querySelectorAll("#olines tr[data-g]").forEach(tr => { const g = groupOf(tr.dataset.g); if (g.skus.some(s => ORD.lines[s.code] && !(ORD.lines[s.code].price > 0))) { tr.querySelector("input.pr").classList.add("miss"); miss++; } });
    if (miss) { toast(`Enter the price for ${miss} product${miss === 1 ? "" : "s"}`, "err"); document.querySelector("#olines input.pr.miss").focus(); return; }
    if (!ordDealer().complete) { toast("Add the dealer's mobile and address before submitting", "err"); editOrdDealer(); return; }
    if (!confirmed) { submitSummary(() => saveOrder("submit", true)); return; }
  }
  closeModal();
  const btns = document.querySelectorAll(".savebar .btn"); btns.forEach(b => b.disabled = true); saving = true;
  try {
    const r = await B.api("order_save", { id: ORD.id, dealer_id: ORD.dealer_id, dealer_ov: ORD.dealer_ov, ship_sel: ORD.ship_sel, po_ref: ORD.po_ref, remarks: ORD.remarks, lines, action, repeat_of: ORD.id ? null : ORD.repeat_of });
    const wasEdit = !!ORD.id; clearLocal(); ORD = null; ORDERS = null; PRC.by = {};
    toast(action === "submit" ? `${r.ref} ${wasEdit ? "updated" : "submitted to billing"}` : `${r.ref} saved as draft`, "ok");
    show("b-orders");
  } catch (e) {
    if (e.data && e.data.unknown) {
      e.data.unknown.forEach(s => { const l = ORD.lines[s]; delete ORD.lines[s]; ORD.bad.push({ sku: s, qty: l ? l.qty : "", price: l ? l.price : "", why: "SKU not found in the item master" }); });
      saveLocal(); drawBad(); drawLines();
    }
    toast(e.message, "err");
  } finally { saving = false; btns.forEach(b => b.disabled = false); }
}
/* the review call-out shown before an order is placed */
function submitSummary(go) {
  const d = ordDealer(), rows = [];
  ORD.groups.forEach(gk => { const g = groupOf(gk), sz = g.skus.filter(x => ORD.lines[x.code] && ORD.lines[x.code].qty > 0); if (!sz.length) return; const [q, v] = grpTot(g); rows.push({ g, sz, q, v, p: grpPrice(g) }); });
  const Q = rows.reduce((t, r) => t + r.q, 0), V = rows.reduce((t, r) => t + r.v, 0), N = rows.reduce((t, r) => t + r.sz.length, 0);
  const ship = d.ship_same ? "Same as billing address" : [d.ship_label, addrText(d, "ship")].filter(Boolean).join(" · ");
  const m = modal(`<div class="mh"><h3>Review your order before placing it</h3><button data-close>&times;</button></div>
   <div class="mbody">
    <div class="meta3"><div class="kv"><span>Dealer</span><b>${esc(d.name)}${d.is_intl ? " &#183; International" : ""}</b></div><div class="kv" style="grid-column:span 2"><span>Ship to</span><b style="font-weight:500">${esc(ship || "—")}</b></div></div>
    <div class="prog"><div><span>Products</span><b class="tnum">${rows.length}</b></div><div><span>SKUs</span><b class="tnum">${N}</b></div><div><span>Units</span><b class="tnum">${units(Q)}</b></div><div style="flex:1.6"><span>Order value &#183; incl. GST</span><b class="tnum">${money(V)}</b></div></div>
    <h4>Product summary</h4>
    <div class="scroll"><table class="ltbl"><thead><tr><th>Product</th><th>Sizes &#215; quantity</th><th class="num">Units</th><th class="num">Price / unit</th><th class="num">Value</th><th class="num">Share</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td class="pcell"><b>${esc(r.g.name)}</b><div class="mut">${esc([r.g.col, r.g.style].filter(Boolean).join(" · "))}</div></td><td class="wrapc"><div class="szsum">${r.sz.map(x => `<span><b>${esc(x.lab || x.size)}</b> &#215; ${units(ORD.lines[x.code].qty)}</span>`).join("")}</div></td><td class="num tnum">${units(r.q)}</td><td class="num tnum">${r.p === null ? '<span class="mut">mixed</span>' : money(r.p)}</td><td class="num tnum">${money(r.v)}</td><td class="num tnum mut">${V ? (r.v / V * 100).toFixed(0) : 0}%</td></tr>`).join("")}
    </tbody><tfoot><tr><td>Total</td><td class="mut" style="font-weight:500">${rows.length} product${rows.length === 1 ? "" : "s"} &#183; ${N} SKU${N === 1 ? "" : "s"}</td><td class="num tnum">${units(Q)}</td><td></td><td class="num tnum">${money(V)}</td><td></td></tr></tfoot></table></div>
    <div class="lockbox"><span class="lk">&#128274;</span><div><b>Once placed, this order can only be changed or cancelled by the backend team.</b><br><span class="mut">Check the dealer, sizes, quantities and prices now${isBE() ? "." : " &#8212; after you place it, any change has to go through the backend team."}</span></div></div>
   </div>
   <div class="mf"><span></span><div class="hbtns"><button class="btn ghost" data-close>&#8592; Back to edit</button><button class="btn primary" id="sum-go">Confirm &amp; place order &#8594;</button></div></div>`, { wide: true });
  m.querySelector("#sum-go").onclick = e => { e.target.disabled = true; go(); };
}
async function repeatOrder(o) {
  try { await B.loadItems(); } catch (e) { toast("Couldn't load the item master: " + e.message, "err"); return; }
  const cur = ORD && !ORD.id ? ORD : loadLocal();
  if (cur && (cur.groups.length || cur.bad.length || cur.dealer_id) && !confirm("You have an order in progress. Replace it with a copy of " + o.ref + "?")) return;
  ORD = blankOrd(); ORD.repeat_of = o.ref;
  if (myDealers().some(d => d.id === o.dealer_id)) { ORD.dealer_id = o.dealer_id; ORD.ship_sel = o.ship_sel || null; }
  o.lines.forEach(l => {
    const it = ITEM[String(l.sku).toUpperCase()];
    if (!it) { ORD.bad.push({ sku: l.sku, qty: l.qty, price: l.price, why: "No longer in the item master" }); return; }
    ORD.lines[it.code] = { qty: l.qty, price: l.price }; if (!ORD.groups.includes(it.gk)) ORD.groups.push(it.gk);
  });
  saveLocal(); closeModal(); show("b-new");
  toast("Copied " + o.ref + " into a new order" + (ORD.bad.length ? " — " + ORD.bad.length + " SKU" + (ORD.bad.length === 1 ? " needs" : "s need") + " attention" : ""), "ok");
}
function editOrder(o) {
  ORD = blankOrd(); Object.assign(ORD, { id: o.id, ref: o.ref, status: o.status, sheet_at: o.sheet_at || null, billed: o.tot.bq + (o.tot.eq || 0), dealer_id: o.dealer_id, dealer_ov: o.dealer_ov || null, ship_sel: o.ship_sel || null, po_ref: o.po_ref || "", remarks: o.remarks || "" });
  o.lines.forEach(l => { const it = item(l.sku); ORD.lines[it.code] = { qty: l.qty, price: l.price }; if (!ORD.groups.includes(it.gk)) ORD.groups.push(it.gk); });
  closeModal(); show("b-new");
}

/* =================================================================== ORDERS (tracker + desk) */
const OV = { "b-orders": { f: "all", q: "", team: "", dealer: "", sel: new Set(), pm: "MTD", view: ls("txy_oview") === "inv" ? "inv" : "ord", icn: ls("txy_icn") !== "0", irev: ls("txy_irev") !== "0" }, "b-desk": { f: "all", q: "", team: "", dealer: "", sel: new Set(), pm: "YTD" },
  "b-score": { f: "all", q: "", team: "", dealer: "", sel: new Set(), pm: "MTD" } };
async function renderOrders(id) {
  const host = document.getElementById(id);
  if (!ORDERS || Date.now() - OAT > 60000) {
    if (!ORDERS) host.innerHTML = loading("Loading orders…");
    try { await Promise.all([ensureOrders(), loadPrefs()]); } catch (e) { host.innerHTML = errCard(e.message); return; }
    if (tab !== id) return;
  }
  await loadPrefs(); if (tab !== id) return;
  B.loadItems().catch(() => {});
  drawOrders(id);
}
/* period: MTD / YTD (financial year from 1 April) / custom — on the order date */
const todayStr = () => (typeof TODAY !== "undefined" && TODAY) || new Date().toISOString().slice(0, 10);
const fyStart = t => (+t.slice(5, 7) >= 4 ? +t.slice(0, 4) : +t.slice(0, 4) - 1) + "-04-01";
function oRange(st) { const t = todayStr(); if (st.pm === "MTD") return [t.slice(0, 7) + "-01", t]; if (st.pm === "YTD") return [fyStart(t), t]; return [st.pf || fyStart(t), st.pt || t]; }
const oday = o => String(o.submitted_at || o.created_at || "").slice(0, 10);
function orderFilters(desk) {
  const f = [["all", "All", o => true]];
  if (!isBE()) f.push(["draft", "Draft", o => o.stage === "draft"]);
  f.push(["tobill", "To bill", o => CAT(o) === "tobill"], ["partial", "Partially billed", o => CAT(o) === "partial"], ["closed", "Closed", o => CAT(o) === "closed"], ["cancelled", "Cancelled", o => CAT(o) === "cancelled"]);
  return f;
}
function visibleOrders(id, noDealer) {
  const st = OV[id];
  let list = ORDERS.filter(o => !(seeAll() && o.stage === "draft"));
  { const [f, t] = oRange(st); list = list.filter(o => oday(o) >= f && oday(o) <= t); }
  if (st.team) list = list.filter(o => String(o.team_id || "none") === st.team);
  if (!noDealer && st.dealer) list = list.filter(o => String(o.dealer_id) === st.dealer);
  if (st.q) { const q = st.q.toLowerCase(); list = list.filter(o => [o.ref, o.dealer, o.po_ref, o.remarks || "", o.team, o.links.map(l => l.no).join(" "), shipsOf(o).map(x => x.awb + " " + x.courier).join(" ")].join(" ").toLowerCase().includes(q)); }
  return list;
}
/* why an order was cancelled: stored on the order (older ones: from the activity log) */
const cancelWhy = o => o.cancel_reason || ((o.events || []).slice().reverse().map(e => /^Order cancelled[^:]*: (.+)$/.exec(e.what || "")).find(Boolean) || [])[1] || "";
const statusCell = o => `${stagePill(o.stage)}${o.stage === "cancelled" ? (cancelWhy(o) ? `<div class="mut">${esc(cancelWhy(o))}</div>` : "") : STN[o.stage] ? `<div class="mut">${o.stage === "closed" && o.close_reason ? "short-closed: " + esc(o.close_reason) : STN[o.stage]}</div>` : ""}`;
function orderKpis(base) {
  const sum = (arr, k) => arr.reduce((s, o) => s + (o.tot[k] || 0), 0), n = (x, w) => x + " " + w + (x === 1 ? "" : "s");
  const placed = base.filter(o => o.stage !== "draft"), canc = placed.filter(o => o.stage === "cancelled");
  const billed = placed.filter(o => o.tot.bq > 0), full = placed.filter(o => o.stage === "billed"), pend = placed.filter(o => o.tot.pq > 0), part = pend.filter(o => o.tot.bq > 0);
  const short = placed.filter(o => o.stage === "closed");
  const P = sum(placed, "ov"), Bv = sum(placed, "bvo"), Ev = sum(placed, "ev"), Eq = sum(placed, "eq"), Pv = sum(placed, "pv"), Cv = sum(placed, "cv"), den = P - sum(canc, "cv");
  const fill = den > 0 ? Bv / den * 100 : 0;
  const tiles = [
    { l: "Orders placed", big: lakh(P), sub: `${n(placed.length, "order")} &#183; ${units(sum(placed, "oq"))} units`, c: "hero" },
    { l: "Billed", big: lakh(Bv + Ev), sub: `${n(billed.length, "order")} (${full.length} fully) &#183; ${units(sum(placed, "bq") + Eq)} units${Eq ? ` (${units(Eq)} extra*)` : ""}` },
    { l: "Pending to bill", big: lakh(Pv), sub: `${n(pend.length, "order")} (${part.length} partially billed) &#183; ${units(sum(placed, "pq"))} units` },
    { l: "Cancelled / closed", big: lakh(Cv), sub: `${canc.length} cancelled &#183; ${short.length} short-closed &#183; ${units(sum(placed, "cq"))} units` },
    { l: "Fill rate (value)", big: fill.toFixed(0) + "%", sub: "billed &#247; (placed &#8722; cancelled)" }];
  return `<div class="kpis k5">${tiles.map(k => `<div class="kpi ${k.c || ""}"><div class="lab">${k.l}</div><div class="big tnum">${k.big}</div><div class="sub tnum">${k.sub}</div></div>`).join("")}</div>
   <div class="recon tnum">Placed ${money(P)} = Billed against order ${money(Bv)} + Pending ${money(Pv)} + Cancelled / closed ${money(Cv)} &#183; values at the order price${Ev ? ` &#183; plus ${money(Ev)} billed as extra*` : ""}</div>${Eq ? `<div class="recon">* Extra = units billed in ERP that were not in the original order (substitutions or add-ons).</div>` : ""}`;
}
function periodBar(st, canView) {
  const [f, t] = oRange(st);
  return `<div class="periodbar obar">${canView ? `<span class="lbl">View by</span><div class="seg vseg" data-view>${[["ord", "Order date"], ["inv", "Invoice date"]].map(([k, n]) => `<button data-vw="${k}" class="${(st.view || "ord") === k ? "on" : ""}">${n}</button>`).join("")}</div><span class="vsep"></span>` : ""}<span class="lbl">Period</span><div class="seg" data-per>${["MTD", "YTD", "custom"].map(m => `<button data-pm="${m}" class="${st.pm === m ? "on" : ""}">${m === "custom" ? "Custom" : m}</button>`).join("")}</div>
   ${st.pm === "custom" ? `<span class="dates"><input type="date" data-pf value="${f}"> <span>to</span> <input type="date" data-pt value="${t}" max="${todayStr()}"></span>` : ""}<span class="range-note">${shortDate(f)} &#8211; ${shortDate(t)}${st.pm === "YTD" ? " &#183; financial year" : ""} &#183; by ${st.view === "inv" ? "ERP invoice date" : "order date"}</span></div>`;
}
function wirePeriod(host, st, redraw) {
  host.querySelectorAll("[data-vw]").forEach(b => b.onclick = () => { if (st.view === b.dataset.vw) return; st.view = b.dataset.vw; ls("txy_oview", st.view); st.lim = 0; redraw(); });
  host.querySelectorAll("[data-pm]").forEach(b => b.onclick = () => { if (b.dataset.pm === "custom" && st.pm !== "custom") { const [f, t] = oRange(st); st.pf = f; st.pt = t; } st.pm = b.dataset.pm; st.lim = 0; redraw(); });
  const pf = host.querySelector("[data-pf]"), pt = host.querySelector("[data-pt]");
  if (pf) pf.onchange = () => { st.pf = pf.value; redraw(); };
  if (pt) pt.onchange = () => { st.pt = pt.value; redraw(); };
}
/* searchable dealer filter (dealers with orders in the current period / team view) */
function dealerPick(st, base0) {
  const m = new Map(); base0.forEach(o => { const e = m.get(o.dealer_id) || { id: o.dealer_id, name: o.dealer, n: 0 }; e.n++; m.set(o.dealer_id, e); });
  let cur = null; if (st.dealer) { cur = m.get(+st.dealer); if (!cur) { cur = { id: +st.dealer, name: (dealerById(+st.dealer) || {}).name || "Dealer", n: 0 }; m.set(cur.id, cur); } }
  const list = [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  return { list, html: `<div class="ms fpick"><button class="msbtn ${cur ? "set" : ""}" data-dfbtn title="Filter by dealer"><span class="lbl">${cur ? esc(cur.name) : "All dealers"}</span><span class="car">&#9662;</span></button><div class="msmenu" hidden><input type="search" data-dfq placeholder="Search ${list.length} dealer${list.length === 1 ? "" : "s"}&#8230;"><div class="msopts" data-dfo></div></div></div>` };
}
function wireDealerPick(host, st, list, redraw) {
  const b = host.querySelector("[data-dfbtn]"); if (!b) return;
  const menu = b.nextElementSibling, q = menu.querySelector("[data-dfq]"), opts = menu.querySelector("[data-dfo]");
  const paint = () => {
    const s = q.value.toLowerCase(), f = list.filter(d => d.name.toLowerCase().includes(s));
    opts.innerHTML = (s ? "" : `<div class="dopt ${st.dealer ? "" : "on"}" data-dv=""><b>All dealers</b><span>${list.length} with orders in this view</span></div>`) + (f.map(d => `<div class="dopt ${String(d.id) === st.dealer ? "on" : ""}" data-dv="${d.id}"><b>${esc(d.name)}</b><span>${d.n} order${d.n === 1 ? "" : "s"}</span></div>`).join("") || '<div class="tblnote" style="padding:10px">No match.</div>');
    opts.querySelectorAll("[data-dv]").forEach(o => o.onclick = () => { st.dealer = o.dataset.dv; st.lim = 0; redraw(); });
  };
  b.onclick = e => { e.stopPropagation(); const h = menu.hidden; document.querySelectorAll(".msmenu").forEach(x => x.hidden = true); menu.hidden = !h; if (!menu.hidden) { q.value = ""; paint(); q.focus(); } };
  menu.onclick = e => e.stopPropagation(); q.oninput = paint;
  q.onkeydown = e => { if (e.key === "Enter") { const first = opts.querySelector("[data-dv]"); if (first) first.click(); } };
}
const STAGE_ORD = { draft: 0, tobill: 1, sheet: 1, linked: 1, partial: 2, billed: 3, closed: 3, cancelled: 4 };
const dCity = o => { const d = dealerById(o.dealer_id); return d ? d.bill_city || "" : ""; };
function orderCols(desk, st, allSel) {
  const sum = (L, k) => L.reduce((t, o) => t + (o.tot[k] || 0), 0), pctOf = o => o.tot.ov ? Math.min(100, o.tot.bvo / o.tot.ov * 100) : 0;
  const qv = (q, v, cls) => `<span class="${cls || ""}">${units(q)}</span><div class="mut">${money(v)}</div>`;
  const bqv = (q, e, v) => `${units(q + e)}${e ? ` <span class="wtxt" title="Units billed in ERP that were not in the original order">(${units(e)} extra*)</span>` : ""}<div class="mut">${money(v)}</div>`;
  const c = [];
  if (desk) c.push({ k: "ck", fixed: true, w: 42, tc: "ck", h: `<input type="checkbox" data-all ${allSel.length && allSel.every(o => st.sel.has(o.id)) ? "checked" : ""} ${allSel.length ? "" : "disabled"} title="Select all without a billing sheet">`, td: o => `<input type="checkbox" data-sel="${o.id}" ${st.sel.has(o.id) ? "checked" : ""} ${o.stage === "tobill" ? "" : "disabled"}>` });
  c.push(
    { k: "ref", h: "Order", w: 124, sv: o => o.id, td: o => `<b>${esc(o.ref)}</b>${o.remarks ? `<div class="remk one" title="${esc(o.remarks)}">&#128172; ${esc(o.remarks.length > 28 ? o.remarks.slice(0, 27) + "…" : o.remarks)}</div>` : ""}`, ft: L => `Total <span class="mut" style="font-weight:500">&#183; ${L.length}</span>` },
    { k: "date", h: "Date", w: 92, tc: "tnum", sv: oday, td: o => dShort(o.submitted_at || o.created_at) },
    { k: "dealer", h: "Dealer", w: 230, tc: "wrapc", sv: o => o.dealer.toLowerCase(), td: o => `${esc(o.dealer)}${o.dealer_complete ? "" : ' <span class="pill untagged">details missing</span>'}` },
    { k: "city", h: "City", label: "Dealer city", hide: true, w: 120, sv: o => dCity(o).toLowerCase(), td: o => esc(dCity(o)) },
    { k: "team", h: "Team member", w: 150, sv: o => o.team || "~", td: o => o.team ? `<span class="pill tagged"><span class="sw" style="background:${attr(teamCol(o.team_id))}"></span>${esc(o.team)}</span>` : '<span class="pill untagged">Untagged</span>' },
    { k: "ord", h: "Ordered", num: true, w: 110, sv: o => o.tot.ov, td: o => qv(o.tot.oq, o.tot.ov), ft: L => qv(sum(L, "oq"), sum(L, "ov")) },
    { k: "bil", h: "Billed", num: true, w: 130, sv: o => o.tot.bvo + (o.tot.ev || 0), td: o => bqv(o.tot.bq, o.tot.eq || 0, o.tot.bvo + (o.tot.ev || 0)), ft: L => bqv(sum(L, "bq"), sum(L, "eq"), sum(L, "bvo") + sum(L, "ev")) },
    { k: "pen", h: "Pending", num: true, w: 110, sv: o => o.tot.pv, td: o => qv(o.tot.pq, o.tot.pv, o.tot.pq ? "wtxt" : ""), ft: L => qv(sum(L, "pq"), sum(L, "pv")) },
    { k: "cxl", h: "Cancelled / closed", num: true, hide: true, w: 140, sv: o => o.tot.cv, td: o => qv(o.tot.cq, o.tot.cv), ft: L => qv(sum(L, "cq"), sum(L, "cv")) },
    { k: "fill", h: "Fill", w: 112, sv: pctOf, td: o => { const pct = pctOf(o), t = o.tot; return `<div class="fill"><span style="width:${pct}%"></span></div><div class="mut tnum">${pct.toFixed(0)}%</div>`; } },
    { k: "status", h: "Status", w: 190, tc: "wrapc", sv: o => STAGE_ORD[o.stage], td: statusCell },
    { k: "erp", h: "ERP order IDs", w: 140, tc: "tnum wrapc", sv: o => o.links.map(l => l.no).join(" "), td: o => o.links.map(l => `<span class="erpid ${l.found === false || l.cancelled ? "bad" : ""}">${esc(l.no)}</span>`).join(" ") || '<span class="mut">&#8212;</span>' },
    { k: "awb", h: "AWB / Courier", w: 170, tc: "wrapc", sv: o => shipsOf(o).map(x => x.awb).join(" "), td: o => shipHtml(o) || '<span class="mut">&#8212;</span>' },
    { k: "bdate", h: "Billing date", w: 112, tc: "tnum wrapc", sv: o => billDates(o)[0] || "", td: o => billDates(o).map(d => `<div>${shortDate(d)}</div>`).join("") || '<span class="mut">&#8212;</span>' },
    { k: "by", h: "Entered by", hide: true, w: 120, sv: o => o.created_by || "", td: o => esc(o.created_by || "") },
    { k: "sheet", h: "Billing sheet", hide: true, w: 110, sv: o => o.sheet_at || "", td: o => o.sheet_at ? dShort(o.sheet_at) : '<span class="mut">&#8212;</span>' });
  if (desk) c.push({ k: "act", fixed: true, w: 128, h: "", tc: "acts", td: o => o.stage === "tobill" ? `<button class="btn sm" data-sheet="${o.id}">Billing sheet</button>` : ACTION.includes(o.stage) ? `<button class="btn sm" data-link="${o.id}">+ ERP ID</button>` : "" });
  return c;
}
/* ---------- invoice view: what ERP invoiced in the period (finance's view), whatever the order date ---------- */
const INVC = { by: {}, busy: {}, err: {} };
async function loadInvoices(id, f, t, force) {
  const k = f + ":" + t; if (INVC.busy[k]) return;
  INVC.busy[k] = true; delete INVC.err[k];
  try { INVC.by[k] = await B.api("invoices", { from: f, to: t, force: !!force }); } catch (e) { INVC.err[k] = e.message; }
  delete INVC.busy[k];
  const st = OV[id], [f2, t2] = oRange(st); if (st.view === "inv" && f2 === f && t2 === t) drawOrders(id);
}
/* the period's B2B invoices from ERP; null while loading. A row billing a portal order carries that order (r.o);
   an invoice with no portal order gets a stand-in so the table reads the same (r.o.id = null) */
function invRows(id) {
  const st = OV[id], [f, t] = oRange(st), k = f + ":" + t, P = INVC.by[k];
  if (!P) { if (!INVC.err[k]) loadInvoices(id, f, t); return null; }
  const byId = new Map(ORDERS.map(o => [o.id, o])), ghost = {};
  return P.rows.map(r => {
    let o = r.oid && byId.get(r.oid);
    if (!o) {
      const key = r.dealer_id || r.dealer;
      o = ghost[key] = ghost[key] || { id: null, ref: "", dealer: (r.dealer_id && (dealerById(r.dealer_id) || {}).name) || r.dealer,
        dealer_id: r.dealer_id || -(Object.keys(ghost).length + 1), team_id: r.team_id || null, team: teamName(r.team_id) || "", tot: {} };
    }
    return Object.assign({}, r, { o });
  });
}
const IKIND = { inv: "Invoice", cn: "Credit note", cx: "Cancelled invoice", rev: "Reversal" };
const ikOn = (st, r) => r.kind === "cn" ? st.icn : r.kind === "cx" || r.kind === "rev" ? st.irev : true;
function invTag(r) {
  if (r.kind === "cn") return `<span class="ikb cn">Credit note</span>${r.ref ? `<div class="mut">against ${esc(r.ref)}</div>` : ""}`;
  if (r.kind === "rev") return `<span class="ikb rev">Reversal</span><div class="mut">cancels the invoice of ${shortDate(r.inv_date)}</div>`;
  if (r.kind === "cx") return `<span class="ikb cx">Cancelled later</span><div class="mut">reversed ${shortDate(r.cx_date)}</div>`;
  return `<span class="ikb inv">Invoice</span>`;
}
/* every row here is invoiced, so the order's progress is said in billing terms (never "To bill") */
function invProg(o) {
  if (!o.id) return [5, "Not in portal", "mut", "no portal order linked to this invoice"];
  const t = o.tot;
  if (o.stage === "cancelled") return [4, "Cancelled", "neg", "after part billing"];
  if (o.stage === "closed") return [3, t.pq ? "Closed" : "Fully billed", "ptxt", o.close_reason ? "short-closed: " + esc(o.close_reason) : ""];
  if (t.pq > 0 && t.bq > 0) return [1, "Partly billed", "wtxt", units(t.pq) + " units still to bill"];
  if (t.pq === 0 && t.oq > 0) return [2, "Fully billed", "ptxt", ""];
  return [0, "Invoiced", "ptxt", "items differ from the order"];
}
function invCols() {
  const S = (L, k) => L.reduce((t, r) => t + (r[k] || 0), 0);
  return [
    { k: "inv", h: "Invoice", w: 168, tc: "tnum", sv: r => r.inv, td: r => `<b>${esc(r.inv)}</b>`, ft: L => { const ni = new Set(L.filter(r => r.kind === "inv" || r.kind === "cx").map(r => r.inv)).size, nc = new Set(L.filter(r => r.kind === "cn").map(r => r.inv)).size; return `Net total <span class="mut" style="font-weight:500">&#183; ${ni} invoice${ni === 1 ? "" : "s"}${nc ? ` &#183; ${nc} credit note${nc === 1 ? "" : "s"}` : ""}</span>`; } },
    { k: "idate", h: "Date", label: "Invoice / credit-note date", w: 84, tc: "tnum", sv: r => r.date + r.inv, td: r => shortDate(r.date) },
    { k: "kind", h: "Type", w: 150, tc: "wrapc", sv: r => ["inv", "cx", "rev", "cn"].indexOf(r.kind || "inv"), td: invTag },
    { k: "ref", h: "Order", w: 124, sv: r => r.o.id || 1e9, td: r => r.o.id ? `${esc(r.o.ref)}<div class="mut">ordered ${dShort(r.o.submitted_at || r.o.created_at)}</div>` : '<span class="mut">Not in portal</span>' },
    { k: "dealer", h: "Dealer", w: 190, tc: "wrapc", sv: r => r.o.dealer.toLowerCase(), td: r => esc(r.o.dealer) },
    { k: "city", h: "City", label: "Dealer city", hide: true, w: 120, sv: r => dCity(r.o).toLowerCase(), td: r => esc(dCity(r.o)) },
    { k: "team", h: "Team member", w: 140, sv: r => r.o.team || "~", td: r => r.o.team ? `<span class="pill tagged"><span class="sw" style="background:${attr(teamCol(r.o.team_id))}"></span>${esc(r.o.team)}</span>` : '<span class="pill untagged">Untagged</span>' },
    { k: "q", h: "Units", num: true, w: 72, sv: r => r.q, td: r => `<span class="${r.q < 0 ? "neg" : ""}">${units(r.q)}</span>`, ft: L => `<b>${units(S(L, "q"))}</b>` },
    { k: "v", h: "Invoice value<br><span style=\"text-transform:none;letter-spacing:0;font-weight:500\">incl. GST</span>", label: "Invoice value (incl. GST)", num: true, w: 124, sv: r => r.v, td: r => `<span class="${r.v < 0 ? "neg" : ""}">${money(r.v)}</span>`, ft: L => `<b>${money(S(L, "v"))}</b>` },
    { k: "n", h: "Net value<br><span style=\"text-transform:none;letter-spacing:0;font-weight:500\">ex-GST</span>", label: "Net value (ex-GST)", num: true, w: 118, sv: r => r.n, td: r => `<span class="${r.n < 0 ? "neg" : ""}">${money(r.n)}</span>`, ft: L => `<b>${money(S(L, "n"))}</b>` },
    { k: "dn", h: "Delivery note", w: 130, tc: "tnum wrapc", sv: r => r.dns.join(" "), td: r => r.dns.map(esc).join("<br>") || '<span class="mut">&#8212;</span>' },
    { k: "cust", h: "Customer in ERP", hide: true, w: 200, tc: "wrapc", sv: r => r.customer || "", td: r => esc(r.customer || "") },
    { k: "status", h: "Order billing", w: 150, tc: "wrapc", sv: r => invProg(r.o)[0], td: r => { const [, t, cls, sub] = invProg(r.o); return `<span class="${cls}">${t}</span>${sub ? `<div class="mut">${sub}</div>` : ""}`; } }];
}
function drawInvoices(id) {
  const host = document.getElementById(id), st = OV[id];
  let rows = invRows(id);
  const [pf, pt] = oRange(st), pk = pf + ":" + pt;
  if (!rows) {
    const err = INVC.err[pk];
    host.innerHTML = `<div class="ohead"><div><h2>${isBE() ? "All orders" : isMgr() ? "Team orders" : "My orders"} &#183; <span style="font-weight:600">by invoice</span></h2></div></div>${periodBar(st, true)}
     <div class="card" style="padding:28px;text-align:center">${err ? `<span class="neg">Couldn't load invoices from ERP: ${esc(err)}</span> <button class="lnk" data-retry>Try again</button>` : '<span class="mut">Loading the B2B invoices for this period from ERP&#8230;</span>'}</div>`;
    wirePeriod(host, st, () => drawOrders(id));
    const rb = host.querySelector("[data-retry]"); if (rb) rb.onclick = () => { delete INVC.err[pk]; drawOrders(id); };
    return;
  }
  const all0 = rows;
  rows = rows.filter(r => ikOn(st, r));
  if (st.team) rows = rows.filter(r => String(r.o.team_id || "none") === st.team);
  const ords0 = [...new Map(rows.map(r => [r.o.id, r.o])).values()];
  if (st.dealer) rows = rows.filter(r => String(r.o.dealer_id) === st.dealer);
  if (st.q) { const q = st.q.toLowerCase(); rows = rows.filter(r => [r.inv, r.ref || "", r.o.ref, r.o.dealer, r.o.team || "", r.dns.join(" "), r.customer || ""].join(" ").toLowerCase().includes(q)); }
  const cols = invCols(), sorted = gSort("invs", cols, rows.slice().sort((a, b) => (b.date + b.inv).localeCompare(a.date + a.inv))), shown = sorted.slice(0, st.lim || 300);
  const dp = dealerPick(st, ords0), teams = BOOT.team.filter(t => t.active);
  const V = rows.reduce((t, r) => t + r.v, 0), NV = rows.reduce((t, r) => t + (r.n || 0), 0);
  // the KPI split uses every row that passes the filters, toggles aside, so an excluded credit note still shows what it is worth
  let fx = all0;
  if (st.team) fx = fx.filter(r => String(r.o.team_id || "none") === st.team);
  if (st.dealer) fx = fx.filter(r => String(r.o.dealer_id) === st.dealer);
  if (st.q) { const q = st.q.toLowerCase(); fx = fx.filter(r => [r.inv, r.ref || "", r.o.ref, r.o.dealer, r.o.team || "", r.dns.join(" "), r.customer || ""].join(" ").toLowerCase().includes(q)); }
  const K = k => fx.filter(r => k.includes(r.kind || "inv")), SV = (L, f) => L.reduce((t, r) => t + (r[f] || 0), 0);
  const G = K(st.irev ? ["inv", "cx"] : ["inv"]), CN = K(["cn"]), RV = K(["rev"]), Q = SV(G, "q"), nInv = new Set(G.map(r => r.inv)).size;
  const Gv = SV(G, "v"), CNv = SV(CN, "v"), RVv = SV(RV, "v"), nCx = st.irev ? new Set(K(["cx"]).map(r => r.inv)).size : 0;
  const nOrd = new Set(rows.filter(r => r.o.id).map(r => r.o.id)).size, nDl = new Set(rows.map(r => r.o.dealer_id)).size, [f] = oRange(st);
  const nFree = new Set(rows.filter(r => !r.o.id && (r.kind === "inv" || r.kind === "cx")).map(r => r.inv)).size;
  const older = rows.filter(r => r.o.id && oday(r.o) < f), olderV = older.reduce((t, r) => t + r.v, 0);
  const off = (on, L, v) => on ? lakh(v) : `<span class="xcl">${lakh(v)}</span>`;
  const n = (x, w) => x + " " + w + (x === 1 ? "" : "s");
  const tiles = [
    { l: "Net invoiced &#183; incl. GST", big: lakh(V), sub: `${lakh(NV)} net of GST &#183; gross invoices${st.icn && CN.length ? " less credit notes" : ""}${st.irev && RV.length ? (st.icn && CN.length ? " and reversals" : " less reversals") : ""}`, c: "hero" },
    { l: "Gross invoices", big: lakh(Gv), sub: `${n(nInv, "invoice")} &#183; ${units(Q)} units${nCx ? ` &#183; incl. ${nCx} cancelled later` : ""}` },
    { l: `<i class="kd cn"></i>Credit notes${st.icn ? "" : " &#183; excluded"}`, big: off(st.icn, CN, CNv), sub: CN.length ? `${n(new Set(CN.map(r => r.inv)).size, "credit note")} &#183; ${units(-SV(CN, "q"))} units returned` : "none in this period", c: "kcn" },
    { l: `<i class="kd rev"></i>Reversals${st.irev ? "" : " &#183; excluded"}`, big: off(st.irev, RV, RVv), sub: RV.length ? `${n(new Set(RV.map(r => r.inv)).size, "invoice")} cancelled in this period` : "no invoices cancelled in this period", c: "krev" },
    { l: "Dealers invoiced", big: nDl, sub: `${n(nOrd, "portal order")}${olderV ? ` (${lakh(olderV)} placed before ${shortDate(f)})` : ""}${nFree ? ` &#183; ${n(nFree, "invoice")} not linked to a portal order` : ""}` }];
  const title = isBE() ? "All orders" : isMgr() ? "Team orders" : "My orders";
  host.innerHTML = `
   <div class="ohead"><div><h2>${title} &#183; <span style="font-weight:600">by invoice</span></h2><div class="mut">Every B2B invoice ERP raised in the period for offline dealers, whatever date the order was placed &#8212; the way finance counts it. Invoices are matched to portal orders where they are linked.${INVC.by[pk] ? ` &#183; from ERP ${new Date(INVC.by[pk].at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })} <button class="lnk" data-reinv>&#8635; Reload</button>` : ""}</div></div>
    <div class="hbtns">${!isMgr() ? '<button class="btn primary sm" data-new>+ New order</button>' : ""}</div></div>
   ${periodBar(st, true)}
   <div class="kpis k5">${tiles.map(k => `<div class="kpi ${k.c || ""}"><div class="lab">${k.l}</div><div class="big tnum">${k.big}</div><div class="sub tnum">${k.sub}</div></div>`).join("")}</div>
   <div class="card"><div class="toolbar">
     ${seeAll() ? `<select data-team><option value="">All team members</option>${teams.map(t => `<option value="${t.id}" ${st.team === String(t.id) ? "selected" : ""}>${esc(t.name)}</option>`).join("")}<option value="none" ${st.team === "none" ? "selected" : ""}>&#8212; Untagged</option></select>` : ""}
     ${dp.html}
     <input type="search" class="tsearch" data-q placeholder="Search invoice, credit note, order, dealer, DN…" value="${attr(st.q)}">
     <span class="itg"><span class="lbl">Include</span><button class="tchip cn ${st.icn ? "on" : ""}" data-ik="icn" title="Credit notes (returns) against these invoices, on the credit-note date">${st.icn ? "&#10003; " : ""}Credit notes</button><button class="tchip rev ${st.irev ? "on" : ""}" data-ik="irev" title="Invoices cancelled in ERP: counted on the invoice date and reversed on the day they were cancelled">${st.irev ? "&#10003; " : ""}Reversals</button></span>
     <div class="spacer"></div>${gPicker("invs", cols)}<button class="xbtn" data-x="csv">Export CSV</button><button class="xbtn" data-x="xls">Export XLS</button><button class="xbtn" data-x="lines" title="One row per SKU on each invoice">Export SKU lines</button></div>
   <div class="scroll">${gTable("invs", cols, shown, { cls: "otbl", tr: r => `class="orow k-${r.kind || "inv"}" data-o="${r.o.id || 0}"`, foot: sorted,
      empty: "No B2B invoices in ERP for offline dealers in this period &#8212; try YTD or a custom range.",
      more: c => sorted.length > shown.length ? `<tr><td colspan="${c}" style="text-align:center;padding:12px"><button class="btn ghost sm" data-more>Show ${Math.min(300, sorted.length - shown.length)} more of ${sorted.length - shown.length}</button></td></tr>` : "" })}</div>
   <div class="tblnote">Invoice value = the ERP Sales Invoice amount incl. GST (matches the invoice total); net value = the same lines before GST &#8212; <span class="ikb cn">Credit notes</span> are ERP returns against these invoices, counted negative on the credit-note date. <span class="ikb rev">Reversals</span>: an invoice cancelled in ERP stays on its own date (marked &#8220;cancelled later&#8221;) and is taken off again on the day it was cancelled, so a period that holds both nets to zero. Switch either off under Include to see gross invoicing. Which invoices count: those for customers with B2B-flagged Sales Orders in ERP (or tagged &#8220;B2B Orders&#8221;), leaving out marketplaces and dealers tagged Exclude &#8212; the same dealers as the sales dashboard. An invoice covering more than one portal order shows once per order; one with no portal order linked shows as &#8220;Not in portal&#8221;.</div></div>`;
  const redraw = () => drawOrders(id);
  wirePeriod(host, st, redraw);
  wireDealerPick(host, st, dp.list, redraw);
  gWire(host, "invs", cols, redraw);
  const tsel = host.querySelector("[data-team]"); if (tsel) tsel.onchange = () => { st.team = tsel.value; st.lim = 0; redraw(); };
  const q = host.querySelector("[data-q]"); q.oninput = () => { st.q = q.value; clearTimeout(qT); qT = setTimeout(() => { const p = q.selectionStart; redraw(); const nq = document.querySelector(`#${id} [data-q]`); nq.focus(); nq.setSelectionRange(p, p); }, 180); };
  const nb = host.querySelector("[data-new]"); if (nb) nb.onclick = () => { if (ORD && ORD.id) ORD = null; show("b-new"); };
  host.querySelectorAll("[data-x]").forEach(b => b.onclick = () => exportInvoices(sorted, b.dataset.x));
  host.querySelectorAll("[data-ik]").forEach(b => b.onclick = () => { const k = b.dataset.ik; st[k] = !st[k]; ls(k === "icn" ? "txy_icn" : "txy_irev", st[k] ? "1" : "0"); st.lim = 0; redraw(); });
  host.querySelectorAll("tr.orow").forEach(tr => tr.onclick = e => { if (e.target.closest("input,button") || !+tr.dataset.o) return; openOrder(+tr.dataset.o); });
  const more = host.querySelector("[data-more]"); if (more) more.onclick = () => { st.lim = (st.lim || 300) + 300; redraw(); };
  const ri = host.querySelector("[data-reinv]"); if (ri) ri.onclick = () => { delete INVC.by[pk]; loadInvoices(id, pf, pt, true); redraw(); };
}
function exportInvoices(rows, kind) {
  if (kind === "lines") {
    const head = ["Invoice / credit note", "Type", "Date", "Order", "Order date", "Dealer", "Team member", "SKU", "Product", "Colour", "Size", "Units", "Invoice value (incl. GST)", "Net value (ex-GST)"], out = [];
    rows.forEach(r => r.lines.forEach(([sku, q, v, nv]) => { const it = item(sku); out.push([r.inv, IKIND[r.kind || "inv"], r.date, r.o.id ? r.o.ref : "Not in portal", r.o.id ? oday(r.o) : "", r.o.dealer, r.o.team || "", sku, it.name, it.col, it.size, q, v, nv || 0]); }));
    downloadXLS("Invoices SKU lines", head, out); return;
  }
  const head = ["Invoice / credit note", "Type", "Against / cancelled on", "Date", "Order", "Order date", "Dealer", "Team member", "Units", "Invoice value (incl. GST)", "Net value (ex-GST)", "Delivery notes", "Customer in ERP", "Order billing"];
  const out = rows.map(r => [r.inv, IKIND[r.kind || "inv"], r.kind === "cn" ? r.ref || "" : r.kind === "cx" || r.kind === "rev" ? r.cx_date : "", r.date, r.o.id ? r.o.ref : "Not in portal", r.o.id ? oday(r.o) : "", r.o.dealer, r.o.team || "", r.q, Math.round(r.v), Math.round(r.n || 0), r.dns.join(" "), r.customer || "", invProg(r.o)[1]]);
  if (kind === "xls") downloadXLS("Invoices", head, out); else downloadCSV("Invoices", head, out);
}
let qT = 0;
function drawOrders(id) {
  const host = document.getElementById(id), st = OV[id], desk = id === "b-desk";
  if (!desk && st.view === "inv") return drawInvoices(id);
  const base0 = visibleOrders(id, true), base = st.dealer ? base0.filter(o => String(o.dealer_id) === st.dealer) : base0;
  const filters = orderFilters(desk), fdef = filters.find(f => f[0] === st.f) || filters[0];
  const teams = BOOT.team.filter(t => t.active);
  const selectable = o => desk && o.stage === "tobill";
  [...st.sel].forEach(i => { const o = ORDERS.find(x => x.id === i); if (!o || !selectable(o)) st.sel.delete(i); });
  const gid = desk ? "desk" : "orders", list0 = base.filter(fdef[2]), allSel = list0.filter(selectable);
  const cols = orderCols(desk, st, allSel), list = gSort(gid, cols, list0), shown = list.slice(0, st.lim || 300);
  const dp = dealerPick(st, base0);
  const title = desk ? "Billing desk" : isBE() ? "All orders" : isMgr() ? "Team orders" : "My orders";
  host.innerHTML = `
   <div class="ohead"><div><h2>${title}</h2><div class="mut">${desk ? "Select orders &#8594; create the billing sheet &#8594; upload it to ERP &#8594; enter the ERP order ID here. Tick orders marked <b>To bill</b> to create their sheet." : isMgr() ? "Every order the team has placed &#8212; ordered vs billed vs pending, live from ERP. View only." : "Ordered vs billed vs pending for every order, live from ERP."}</div></div>
    <div class="hbtns">${!desk && !isMgr() ? '<button class="btn primary sm" data-new>+ New order</button>' : ""}</div></div>
   ${periodBar(st, !desk)}
   ${orderKpis(base)}
   <div class="card"><div class="toolbar">
     <div class="seg fseg">${filters.map(f => { const n = base.filter(f[2]).length; return `<button data-f="${f[0]}" class="${f[0] === fdef[0] ? "on" : ""}">${f[1]}<span class="fc">${n}</span></button>`; }).join("")}</div>
     ${seeAll() ? `<select data-team><option value="">All team members</option>${teams.map(t => `<option value="${t.id}" ${st.team === String(t.id) ? "selected" : ""}>${esc(t.name)}</option>`).join("")}<option value="none" ${st.team === "none" ? "selected" : ""}>&#8212; Untagged</option></select>` : ""}
     ${dp.html}
     <input type="search" class="tsearch" data-q placeholder="Search order, dealer, ERP ID…" value="${attr(st.q)}">
     <div class="spacer"></div>${gPicker(gid, cols)}<button class="xbtn" data-x="csv">Export CSV</button><button class="xbtn" data-x="xls">Export XLS</button><button class="xbtn" data-x="lines" title="One row per SKU with ordered / billed / pending">Export SKU lines</button></div>
   <div class="scroll">${gTable(gid, cols, shown, { cls: "otbl", tr: o => `class="orow" data-o="${o.id}"`, foot: list,
      empty: base.length ? "No orders in this view." : desk ? "No orders in this period." : ORDERS.length ? "No orders in this period &#8212; try YTD or a custom range." : "No orders yet &#8212; create your first one.",
      more: n => list.length > shown.length ? `<tr><td colspan="${n}" style="text-align:center;padding:12px"><button class="btn ghost sm" data-more>Show ${Math.min(300, list.length - shown.length)} more of ${list.length - shown.length}</button></td></tr>` : "" })}</div>
   <div class="tblnote">Billed = quantity on the linked ERP Sales Orders (cancelled ones ignored), valued at the order price; units billed outside the original order are added and shown in brackets as extra* (valued at the ERP rate). Fill rate counts only what was ordered. Pending = ordered &#8722; billed until the order is fully billed, short-closed or cancelled. Closed = fully billed or pending short-closed.<br><b>* Extra = units billed in ERP that were not in the original order (substitutions or add-ons).</b></div></div>
   ${desk && st.sel.size ? `<div class="bulkbar"><b>${st.sel.size} order${st.sel.size === 1 ? "" : "s"} selected</b><span class="mut">${money([...st.sel].reduce((t, i) => t + ORDERS.find(o => o.id === i).tot.ov, 0))}</span><div class="spacer"></div><button class="btn ghost sm" data-clrsel>Clear</button><button class="btn primary" data-bulk>Create billing sheet &#8594;</button></div>` : ""}`;
  const redraw = () => drawOrders(id);
  host.querySelectorAll("[data-f]").forEach(b => b.onclick = () => { st.f = b.dataset.f; st.lim = 0; redraw(); });
  wirePeriod(host, st, redraw);
  wireDealerPick(host, st, dp.list, redraw);
  gWire(host, gid, cols, redraw);
  const tsel = host.querySelector("[data-team]"); if (tsel) tsel.onchange = () => { st.team = tsel.value; st.lim = 0; redraw(); };
  const q = host.querySelector("[data-q]"); q.oninput = () => { st.q = q.value; clearTimeout(qT); qT = setTimeout(() => { const p = q.selectionStart; redraw(); const n = document.querySelector(`#${id} [data-q]`); n.focus(); n.setSelectionRange(p, p); }, 180); };
  const nb = host.querySelector("[data-new]"); if (nb) nb.onclick = () => { if (ORD && ORD.id) ORD = null; show("b-new"); };
  host.querySelectorAll("[data-x]").forEach(b => b.onclick = () => exportOrders(list, b.dataset.x, desk ? "Billing desk" : "Orders"));
  host.querySelectorAll("tr.orow").forEach(tr => tr.onclick = e => { if (e.target.closest("input,button")) return; openOrder(+tr.dataset.o); });
  const more = host.querySelector("[data-more]"); if (more) more.onclick = () => { st.lim = (st.lim || 300) + 300; redraw(); };
  host.querySelectorAll("[data-sel]").forEach(c => c.onchange = () => { const i = +c.dataset.sel; if (c.checked) st.sel.add(i); else st.sel.delete(i); redraw(); });
  const all = host.querySelector("[data-all]"); if (all) all.onchange = () => { allSel.forEach(o => all.checked ? st.sel.add(o.id) : st.sel.delete(o.id)); redraw(); };
  host.querySelectorAll("[data-sheet]").forEach(b => b.onclick = () => openSheet([+b.dataset.sheet]));
  host.querySelectorAll("[data-link]").forEach(b => b.onclick = () => openLink(+b.dataset.link));
  const bulk = host.querySelector("[data-bulk]"); if (bulk) bulk.onclick = () => openSheet([...st.sel]);
  const cs = host.querySelector("[data-clrsel]"); if (cs) cs.onclick = () => { st.sel.clear(); redraw(); };
}

/* =================================================================== THE DUGOUT — team scoreboard (view only) */
async function renderScore() {
  const host = document.getElementById("b-score");
  if (!ORDERS || Date.now() - OAT > 60000) {
    if (!ORDERS) host.innerHTML = loading("Loading the team's orders…");
    try { await Promise.all([ensureOrders(), loadPrefs()]); } catch (e) { host.innerHTML = errCard(e.message); return; }
    if (tab !== "b-score") return;
  }
  await loadPrefs(); if (tab !== "b-score") return;
  drawScore();
}
function drawScore() {
  const host = document.getElementById("b-score"), st = OV["b-score"];
  const base0 = visibleOrders("b-score", true), base = st.dealer ? base0.filter(o => String(o.dealer_id) === st.dealer) : base0;
  const placed = base.filter(o => o.stage !== "draft"), sum = (arr, k) => arr.reduce((t, o) => t + (o.tot[k] || 0), 0);
  const act = BOOT.team.filter(t => t.active);
  const rows = act.map(t => ({ t, id: String(t.id), name: t.name, os: placed.filter(o => o.team_id === t.id) }));
  const un = placed.filter(o => !act.some(t => t.id === o.team_id)); if (un.length) rows.push({ t: null, id: "none", name: "Untagged", os: un });
  rows.forEach(r => {
    const os = r.os, canc = os.filter(o => o.stage === "cancelled"), live = os.length - canc.length;
    Object.assign(r, { n: os.length, nc: canc.length, P: sum(os, "ov"), Bo: sum(os, "bvo"), E: sum(os, "ev"), eq: sum(os, "eq"), Pe: sum(os, "pv"), C: sum(os, "cv"), q: sum(os, "oq"), bq: sum(os, "bq") + sum(os, "eq"),
      ad: new Set(os.map(o => o.dealer_id)).size, dl: r.t ? BOOT.dealers.filter(d => d.team_id === r.t.id && !d.excluded).length : 0,
      last: os.reduce((m, o) => oday(o) > m ? oday(o) : m, "") });
    r.B = r.Bo + r.E; const den = r.P - sum(canc, "cv"); r.fill = den > 0 ? r.Bo / den * 100 : 0; r.aov = live ? (r.P - sum(canc, "ov")) / live : 0;
  });
  const ranked = rows.filter(r => r.t).sort((a, b) => b.B - a.B || b.P - a.P), pre = ranked.concat(rows.filter(r => !r.t));
  const rankOf = r => r.t ? ranked.indexOf(r) + 1 : 999, medal = ["&#129351;", "&#129352;", "&#129353;"];
  const T = k => rows.reduce((t, r) => t + r[k], 0);
  const bar = r => { const d = Math.max(r.P, r.B + r.Pe + r.C) || 1; return `<div class="mix" title="Billed ${money(r.B)} · Pending ${money(r.Pe)} · Cancelled / closed ${money(r.C)}"><span class="b" style="width:${r.B / d * 100}%"></span><span class="p" style="width:${r.Pe / d * 100}%"></span><span class="c" style="width:${r.C / d * 100}%"></span></div>`; };
  const cols = [
    { k: "rank", h: "#", w: 56, sv: rankOf, td: r => r.t ? (rankOf(r) <= 3 && r.B > 0 ? medal[rankOf(r) - 1] : rankOf(r)) : '<span class="mut">&#8212;</span>' },
    { k: "name", h: "Team member", w: 210, sv: r => r.name.toLowerCase(), td: r => `<span class="tmcell">${r.t ? avatarHtml(r.t, 30) : '<span class="av avi" style="width:30px;height:30px;background:#96a4ab;font-size:12px">?</span>'}<b>${esc(r.name)}</b></span>`, ft: () => "Team total" },
    { k: "orders", h: "Orders", num: true, w: 90, sv: r => r.n, td: r => `${units(r.n)}${r.nc ? `<div class="mut">${r.nc} cancelled</div>` : ""}`, ft: () => units(T("n")) },
    { k: "placed", h: "Placed", num: true, w: 120, sv: r => r.P, td: r => `${money(r.P)}<div class="mut">${units(r.q)} units</div>`, ft: () => money(T("P")) },
    { k: "billed", h: "Billed", num: true, w: 120, sv: r => r.B, td: r => `<b>${money(r.B)}</b><div class="mut">${units(r.bq)} units${r.eq ? ` <span class="wtxt">(${units(r.eq)} extra*)</span>` : ""}</div>`, ft: () => money(T("B")) },
    { k: "pending", h: "Pending to bill", num: true, w: 124, sv: r => r.Pe, td: r => `<span class="${r.Pe ? "wtxt" : ""}">${money(r.Pe)}</span>`, ft: () => money(T("Pe")) },
    { k: "cxl", h: "Cancelled / closed", num: true, w: 130, sv: r => r.C, td: r => money(r.C), ft: () => money(T("C")) },
    { k: "fill", h: "Fill rate", w: 120, sv: r => r.fill, td: r => `<div class="fill"><span style="width:${Math.min(100, r.fill)}%"></span></div><div class="mut tnum">${r.fill.toFixed(0)}%</div>` },
    { k: "mix", h: "Billed &#183; pending &#183; cancelled", label: "Split bar (billed · pending · cancelled)", w: 190, td: bar },
    { k: "ad", h: "Dealers ordering", num: true, w: 116, sv: r => r.ad, td: r => `${r.ad}${r.t ? `<div class="mut">of ${r.dl} tagged</div>` : ""}` },
    { k: "aov", h: "Avg order value", num: true, hide: true, w: 124, sv: r => r.aov, td: r => money(r.aov) },
    { k: "last", h: "Last order", hide: true, w: 100, sv: r => r.last, td: r => r.last ? shortDate(r.last) : '<span class="mut">&#8212;</span>' }];
  const list = gSort("score", cols, pre), podium = ranked.filter(r => r.P > 0).slice(0, 3), dp = dealerPick(st, base0);
  host.innerHTML = `
   <div class="ohead"><div><h2>Scoreboard</h2><div class="mut">How the team is batting &#8212; placed, billed, pending and fill rate for every sales person. Click anyone to see their orders.</div></div>
    </div>
   ${periodBar(st)}
   ${orderKpis(base)}
   ${podium.length ? `<div class="podh">Top of the table <span class="mut">&#183; by billed value</span></div><div class="podium">${podium.map((r, i) => `<button class="pod p${i + 1}" data-tm="${r.id}">${r.B > 0 ? `<span class="medal">${medal[i]}</span>` : ""}${avatarHtml(r.t, 64)}<span class="pn">${esc(r.name)}</span><span class="pv tnum">${lakh(r.B)} <i>billed</i></span><span class="mut tnum">${r.fill.toFixed(0)}% fill &#183; ${r.n} order${r.n === 1 ? "" : "s"} &#183; ${lakh(r.Pe)} pending</span></button>`).join("")}</div>` : ""}
   <div class="card"><div class="toolbar"><h3 style="margin:0 6px 0 0;font-size:14px">Team members</h3>${dp.html}<div class="spacer"></div>${gPicker("score", cols)}<button class="xbtn" data-xs>Export XLS</button></div>
    <div class="scroll">${gTable("score", cols, list, { cls: "otbl", tr: r => `class="orow" data-tm="${r.id}"`, foot: rows, empty: "No sales people yet." })}</div>
    <div class="tblnote">Values at the order price (incl. GST), by order date. Billed = quantity on linked ERP orders. Fill rate = billed against the order &#247; (placed &#8722; cancelled).${T("eq") ? `<br><b>* Extra = units billed in ERP that were not in the original order (substitutions or add-ons).</b>` : ""} <span class="mix-key"><i class="b"></i>billed <i class="p"></i>pending <i class="c"></i>cancelled / closed</span></div></div>`;
  const redraw = () => drawScore();
  wirePeriod(host, st, redraw); wireDealerPick(host, st, dp.list, redraw); gWire(host, "score", cols, redraw);
  host.querySelectorAll("[data-tm]").forEach(el => el.onclick = () => { const o = OV["b-orders"]; Object.assign(o, { team: el.dataset.tm, dealer: st.dealer, pm: st.pm, pf: st.pf, pt: st.pt, f: "all", lim: 0 }); show("b-orders"); });
  host.querySelector("[data-xs]").onclick = () => downloadXLS("Scoreboard", ["Rank", "Team member", "Orders", "Cancelled orders", "Placed value", "Units ordered", "Billed value", "Units billed", "Extra units billed", "Pending value", "Cancelled / closed value", "Fill rate %", "Dealers ordering", "Dealers tagged", "Avg order value", "Last order"],
    pre.map(r => [r.t ? rankOf(r) : "", r.name, r.n, r.nc, Math.round(r.P), r.q, Math.round(r.B), r.bq, r.eq, Math.round(r.Pe), Math.round(r.C), Math.round(r.fill), r.ad, r.dl, Math.round(r.aov), r.last]));
}
function exportOrders(list, kind, title) {
  if (kind === "lines") {
    const head = ["Order", "Date", "Dealer", "Team member", "Status", "SKU", "Product", "Colour", "Size", "Ordered", "Price", "Billed", "Pending", "Billed value", "Pending value"];
    const rows = []; list.forEach(o => o.lines.forEach(l => { const it = item(l.sku); rows.push([o.ref, (o.submitted_at || o.created_at || "").slice(0, 10), o.dealer, o.team || "", (STG[o.stage] || [o.stage])[0], l.sku, it.name, it.col, it.size, l.qty, l.price, l.billed, l.pending, Math.round(l.billed * l.price), Math.round(l.pending * l.price)]); }));
    downloadXLS(title + " SKU lines", head, rows); return;
  }
  const head = ["Order", "Date", "Dealer", "Team member", "Status", "Ordered units", "Ordered value", "Billed units", "Billed value", "Extra billed units", "Extra billed value", "Pending units", "Pending value", "Cancelled / closed value", "ERP order IDs", "AWB numbers", "Courier", "Billing date", "Invoice numbers"];
  const rows = list.map(o => [o.ref, (o.submitted_at || o.created_at || "").slice(0, 10), o.dealer, o.team || "", (STG[o.stage] || [o.stage])[0], o.tot.oq, Math.round(o.tot.ov), o.tot.bq, Math.round(o.tot.bvo), o.tot.eq || 0, Math.round(o.tot.ev || 0), o.tot.pq, Math.round(o.tot.pv), Math.round(o.tot.cv), o.links.map(l => l.no).join(" "), shipsOf(o).map(x => x.awb).join(" "), [...new Set(shipsOf(o).map(x => x.courier))].join(", "), billDates(o).join(" "), billsOf(o).map(x => x.inv).join(" ")]);
  if (kind === "xls") downloadXLS(title, head, rows); else downloadCSV(title, head, rows);
}

/* ---------- AWB / courier ---------- */
const shipsOf = o => (o.ship || []).filter(x => x.awb).concat(o.awb && !(o.ship || []).some(x => x.awb === o.awb) ? [{ awb: o.awb, courier: o.courier, manual: true }] : []);
const billsOf = o => (o.ship || []).filter(x => x.bill_date).sort((a, b) => a.bill_date.localeCompare(b.bill_date));
const billDates = o => [...new Set(billsOf(o).map(x => x.bill_date))];
const shipHtml = o => shipsOf(o).map(x => `<div><b class="tnum">${esc(x.awb)}</b> <span class="mut">${esc(x.courier || "")}${x.manual ? " &#183; manual" : ""}</span></div>`).join("");
function openAwb(o) {
  const known = [...new Set((ORDERS || []).flatMap(x => shipsOf(x).map(s => s.courier)).filter(Boolean))].sort();
  const erp = shipsOf(o).filter(x => !x.manual);
  const m = modal(`<div class="mh"><h3>AWB &#183; ${esc(o.ref)}</h3><button data-close>&times;</button></div>
   <div class="mbody">${erp.length ? `<p class="mut" style="margin-top:0">From ERP: ${erp.map(x => `<b>${esc(x.awb)}</b> (${esc(x.courier || "")}, ${esc(x.dn || "")})`).join(", ")}. Add one here only for a shipment ERP doesn't have.</p>` : `<p class="mut" style="margin-top:0">ERP has no AWB for this order &#8212; enter it here.</p>`}
    <label class="field"><span>AWB number</span><input id="aw-n" value="${attr(o.awb || "")}" placeholder="e.g. 3662576543"></label>
    <label class="field"><span>Courier partner</span><input id="aw-c" list="aw-cl" value="${attr(o.courier || "")}" placeholder="e.g. Porter"><datalist id="aw-cl">${known.map(c => `<option value="${attr(c)}">`).join("")}</datalist></label></div>
   <div class="mf"><span>${o.awb ? `<button class="btn ghost danger" id="aw-rm">Remove</button>` : ""}</span><div class="hbtns"><button class="btn ghost" data-close>Back</button><button class="btn primary" id="aw-go">Save</button></div></div>`);
  m.querySelectorAll("[data-close]").forEach(b => b.onclick = () => openOrder(o.id));
  const save = async (awb, courier) => {
    try { await B.api("order_awb", { id: o.id, awb, courier }); ORDERS = null; await ensureOrders(true); refresh(); openOrder(o.id); toast(awb ? "AWB saved" : "AWB removed", "ok"); }
    catch (e) { toast(e.message, "err"); }
  };
  m.querySelector("#aw-n").focus();
  m.querySelector("#aw-go").onclick = () => save(m.querySelector("#aw-n").value.trim(), m.querySelector("#aw-c").value.trim());
  const rm = m.querySelector("#aw-rm"); if (rm) rm.onclick = () => { if (confirm("Remove the manual AWB " + o.awb + "?")) save("", ""); };
}

/* ---------- order detail ---------- */
const LF = [["all", "All lines", l => true], ["pending", "Pending", l => l.pending > 0], ["billed", "Billed", l => l.billed > 0]];
const LSUM = (rs, k) => units(rs.reduce((t, l) => t + (l[k] || 0), 0));
const LCOLS = [
  { k: "name", h: "Product", w: 130, sv: l => l.it.name.toLowerCase(), td: l => esc(l.it.name), ft: rs => `<b>${rs.length} line${rs.length === 1 ? "" : "s"}</b>` },
  { k: "col", h: "Colour", w: 130, sv: l => l.it.col.toLowerCase(), td: l => esc(l.it.col) },
  { k: "size", h: "Size", w: 80, sv: l => l.it.size, td: l => esc(l.it.size) },
  { k: "sku", h: "SKU", w: 115, sv: l => l.sku, td: l => `<span class="mut">${esc(l.sku)}</span>` },
  { k: "qty", h: "Ordered", num: true, w: 112, sv: l => l.qty, td: l => units(l.qty), ft: rs => `<b>${LSUM(rs, "qty")}</b>` },
  { k: "price", h: "Price", num: true, w: 82, sv: l => l.price, td: l => money(l.price) },
  { k: "billed", h: "Billed", num: true, w: 88, sv: l => l.billed, td: l => units(l.billed), ft: rs => `<b>${LSUM(rs, "billed")}</b>` },
  { k: "pending", h: "Pending", num: true, w: 105, sv: l => l.pending, td: l => `<span class="${l.pending ? "wtxt" : ""}">${units(l.pending)}</span>${l.short_closed ? ` <span class="mut">(${units(l.short_closed)} closed)</span>` : ""}`, ft: rs => `<b class="wtxt">${LSUM(rs, "pending")}</b>` },
  { k: "pv", h: "&#8377; Pending", num: true, w: 118, sv: l => l.pending * l.price, td: l => l.pending ? money(l.pending * l.price) : '<span class="mut">&#8212;</span>', ft: rs => `<b>${money(rs.reduce((t, l) => t + l.pending * l.price, 0))}</b>` }];
async function openOrder(id) {
  const o = ORDERS && ORDERS.find(x => x.id === id); if (!o) return;
  try { await B.loadItems(); } catch (e) {}
  const t = o.tot, pct = t.ov ? Math.min(100, t.bvo / t.ov * 100) : 0;
  const lines = o.lines.map(l => Object.assign({}, l, { it: item(l.sku) })).sort((a, b) => a.it.name.localeCompare(b.it.name) || a.it.col.localeCompare(b.it.col) || szCmp(a.it.size, b.it.size));
  const ro = viewer() || isMgr();
  const editable = !ro && (isBE() ? (o.status === "draft" || o.status === "submitted") : (!o.sheet_at && o.status === "draft" && o.team_id === meId()));
  const acts = [`<button class="btn ghost" data-a="csv" title="This order's lines as a CSV file">&#8595; Download CSV</button>`];
  if (editable) acts.push(`<button class="btn ghost" data-a="edit">Edit order</button>`);
  if (!ro && o.lines.length) acts.push(`<button class="btn ghost" data-a="repeat" title="Start a new order with the same dealer, products, sizes, quantities and prices">&#8635; Repeat order</button>`);
  const canCancel = !ro && o.stage !== "cancelled" && (isBE() ? true : o.status === "draft");
  if (canCancel) acts.push(`<button class="btn ghost danger" data-a="cancel">${o.links.length ? "Cancel full order" : "Cancel order"}</button>`);
  if (isBE()) {
    if (o.status === "submitted" && !o.closed_at) acts.push(`<button class="btn ${o.stage === "tobill" ? "primary" : "ghost"}" data-a="sheet">${o.sheet_at ? "Re-download billing sheet" : "Create billing sheet"}</button>`);
    if (o.status === "submitted" && !o.closed_at) acts.push(`<button class="btn ${o.sheet_at ? "primary" : "ghost"}" data-a="link" ${o.sheet_at ? "" : 'title="For orders keyed in ERP directly: link the DN or invoice number"'}>+ Link order ID / DN / invoice</button>`);
    if (o.closed_at) acts.push(`<button class="btn ghost" data-a="reopen">Reopen pending</button>`);
    else if (o.links.length && t.pq > 0) acts.push(`<button class="btn ghost" data-a="close">Close pending&#8230;</button>`);
  }
  const m = modal(`<div class="mh"><h3>${esc(o.ref)} &nbsp;${stagePill(o.stage)}${STN[o.stage] ? ` <span class="mut" style="font-size:12px;font-weight:500">${STN[o.stage]}</span>` : ""}</h3><button data-close>&times;</button></div>
   <div class="mbody">${cancelBox(o)}
    <div class="meta3">
     <div class="kv"><span>Dealer</span><b>${esc(o.dealer)}</b></div><div class="kv"><span>Team member</span><b>${esc(o.team || "Untagged")}</b></div><div class="kv"><span>Entered by</span><b>${esc(o.created_by || "")}</b></div>
     <div class="kv"><span>Submitted</span><b>${o.submitted_at ? dLong(o.submitted_at) : "— draft"}</b></div><div class="kv" style="grid-column:span 2"><span>Billing sheet</span><b>${o.sheet_at ? dLong(o.sheet_at) + (o.warehouse ? " · " + esc(o.warehouse) : "") : "—"}</b></div>
     <div class="kv" style="grid-column:1/-1"><span>Ship to</span><b style="font-weight:500">${o.ship_to && o.ship_to.label ? "<b>" + esc(o.ship_to.label) + "</b> &#183; " : ""}${esc(o.ship_to ? o.ship_to.text : "")}${o.ship_to && o.ship_to.gstin ? " &#183; GSTIN " + esc(o.ship_to.gstin) : ""}</b></div>
     ${o.dealer_ov ? `<div class="kv" style="grid-column:1/-1"><span>Dealer details &#8212; edited for this order only</span><b style="font-weight:500">${esc([o.dealer_ov.gstin || "No GSTIN", o.dealer_ov.phone, addrText(o.dealer_ov, "bill")].filter(Boolean).join(" · "))}${o.dealer_ov.ship_same ? "" : " &#183; ship to " + esc(addrText(o.dealer_ov, "ship"))}</b></div>` : ""}
     <div class="kv" style="grid-column:1/-1"><span>Billing date (ERP invoice)</span><b style="font-weight:500">${billsOf(o).map(x => `<div><b class="tnum">${dShort(x.bill_date)}</b> <span class="mut">${esc([x.inv, x.dn].filter(Boolean).join(" · "))}</span></div>`).join("") || '<span class="mut">Not invoiced yet</span>'}</b></div>
     <div class="kv" style="grid-column:1/-1"><span>AWB / Courier</span><b style="font-weight:500">${shipHtml(o) || '<span class="mut">None yet</span>'}${isBE() && !ro ? ` <button class="lnk" data-a="awb">${o.awb ? "Edit manual AWB" : "+ Add AWB manually"}</button>` : ""}</b></div>
     ${o.remarks ? `<div class="kv" style="grid-column:1/-1"><span>Remarks</span><b style="font-weight:500;white-space:pre-wrap">${esc(o.remarks)}</b></div>` : ""}
     ${o.closed_at ? `<div class="kv" style="grid-column:1/-1"><span>Pending closed</span><b style="font-weight:500">${esc(o.close_reason || "")} &#8212; ${esc(o.closed_by || "")}, ${dLong(o.closed_at)} (${units(t.cq)} units)</b></div>` : ""}
    </div>
    <div class="prog"><div><span>Ordered</span><b class="tnum">${units(t.oq)}</b><i class="tnum">${money(t.ov)}</i></div><div><span>Billed${t.eq ? ` <span class="wtxt">(${units(t.eq)} extra*)</span>` : ""}</span><b class="tnum">${units(t.bq + (t.eq || 0))}</b><i class="tnum">${money(t.bvo + (t.ev || 0))}</i></div><div><span>Pending</span><b class="tnum ${t.pq ? "wtxt" : ""}">${units(t.pq)}</b><i class="tnum">${money(t.pv)}</i></div>${t.cq ? `<div><span>${o.stage === "cancelled" ? "Cancelled" : "Short-closed"}</span><b class="tnum">${units(t.cq)}</b><i class="tnum">${money(t.cv)}</i></div>` : ""}<div style="flex:2;min-width:160px"><span>Fill rate (value) &#183; ${pct.toFixed(0)}%</span><div class="fill big"><span style="width:${pct}%"></span></div></div></div>${t.eq ? `<div class="tblnote" style="margin:4px 0 12px">* Extra = units billed in ERP that were not in the original order (substitutions or add-ons).</div>` : ""}
    <div class="lhead"><h4>Order lines</h4><div class="seg" data-lf>${LF.map(f => `<button data-lf="${f[0]}">${f[1]}<span class="fc">${lines.filter(f[2]).length}</span></button>`).join("")}</div></div>
    <div class="scroll" data-lines></div>
    ${o.extras.length ? `<h4 class="wtxt">Billed in ERP but not in this order <span class="mut" style="font-weight:500">&#8212; ${units(t.eq)} units (substitutions or extras)</span></h4>
     <div class="scroll"><table class="ltbl"><thead><tr><th>Product</th><th>Colour</th><th>Size</th><th>SKU</th><th class="num">Qty</th><th class="num">Rate</th><th>ERP order ID</th></tr></thead><tbody>
     ${o.extras.map(x => { const it = item(x.sku); return `<tr><td>${esc(it.name)}</td><td>${esc(it.col)}</td><td>${esc(it.size)}</td><td class="mut">${esc(x.sku)}</td><td class="num tnum">${units(x.qty)}</td><td class="num tnum">${money(x.rate)}</td><td>${esc(x.no)}</td></tr>`; }).join("")}</tbody></table></div>` : ""}
    <h4>Linked ERP orders</h4>
    ${o.links.length ? `<div class="scroll"><table class="ltbl"><thead><tr><th>Order ID / DN / invoice</th><th>ERP document</th><th>Customer in ERP</th><th>Date</th><th>ERP status</th><th class="num">Units</th><th class="num">Value</th><th>Notes</th>${isBE() && !ro ? "<th></th>" : ""}</tr></thead><tbody>
     ${o.links.map(l => `<tr><td><b>${esc(l.no)}</b></td><td>${l.found ? esc(l.so) : '<span class="neg">not found</span>'}</td><td>${esc(l.customer || "")}</td><td>${dShort(l.date)}</td><td>${l.cancelled ? '<span class="neg">Cancelled</span>' : esc(l.status || "")}</td><td class="num tnum">${units(l.qty)}</td><td class="num tnum">${money(l.amount)}</td>
       <td class="ncell">${(l.flags || []).map(f => `<div class="wtxt">&#9888; ${esc(f)}</div>`).join("")}${l.shared_with.length ? `<div class="mut">Shared with ${esc(l.shared_with.join(", "))}</div>` : ""}${l.note ? `<div>${esc(l.note)}</div>` : ""}<div class="mut">by ${esc(l.linked_by || "")}, ${dLong(l.linked_at)}</div></td>
       ${isBE() ? `<td><button class="lnk" data-unlink="${attr(l.no)}">Unlink</button></td>` : ""}</tr>`).join("")}</tbody></table></div>` : `<div class="tblnote">None yet. ${o.sheet_at ? "Once the sheet is uploaded, the backend team enters the ERP order ID here." : "Billing creates the sheet first &#8212; or, if the order was keyed in ERP directly, link its DN number."}</div>`}
    <h4>Activity</h4><div class="evts">${o.events.slice().reverse().map(e => `<div><span class="mut tnum">${dLong(e.at)}</span> &#183; <b>${esc(e.who)}</b> &#8212; ${esc(e.what)}</div>`).join("") || '<div class="mut">—</div>'}</div>
   </div>
   <div class="mf"><span>${!ro && !isBE() && o.status === "submitted" && o.stage !== "cancelled" ? "&#128274; Placed orders can only be changed or cancelled by the backend team." : ""}</span><div class="hbtns">${acts.join("")}</div></div>`, { wide: true });
  let lf = t.bq > 0 && t.pq > 0 ? "pending" : "all";  // partly billed: open on what's still to bill
  const drawLines = () => {
    const f = LF.find(x => x[0] === lf), rows = gSort("olines", LCOLS, lines.filter(f[2]));
    m.querySelectorAll("[data-lf] button").forEach(b => b.classList.toggle("on", b.dataset.lf === lf));
    const host = m.querySelector("[data-lines]");
    host.innerHTML = gTable("olines", LCOLS, rows, { cls: "ltbl", foot: rows, empty: lf === "pending" ? "Nothing pending on this order." : "No lines." });
    gWire(host, "olines", LCOLS, drawLines);
  };
  m.querySelectorAll("[data-lf] button").forEach(b => b.onclick = () => { lf = b.dataset.lf; drawLines(); });
  drawLines();
  const after = async (msg) => { ORDERS = null; await ensureOrders(true); toast(msg, "ok"); refresh(); openOrder(id); };
  m.querySelectorAll("[data-a]").forEach(b => b.onclick = async () => {
    const a = b.dataset.a;
    try {
      if (a === "csv") orderCSV(o, lines);
      else if (a === "awb") openAwb(o);
      else if (a === "edit") editOrder(o);
      else if (a === "repeat") repeatOrder(o);
      else if (a === "sheet") openSheet([o.id]);
      else if (a === "link") openLink(o.id);
      else if (a === "close") openClose(o);
      else if (a === "reopen") { await B.api("order_close", { id: o.id, reopen: true }); await after("Pending reopened"); }
      else if (a === "cancel") { if (o.status === "draft") { if (!confirm("Cancel draft " + o.ref + "?")) return; await B.api("order_cancel", { id: o.id }); await after(o.ref + " cancelled"); } else openCancel(o); }
    } catch (e) { toast(e.message, "err"); }
  });
  m.querySelectorAll("[data-unlink]").forEach(b => b.onclick = async () => {
    if (!confirm("Unlink " + b.dataset.unlink + " from " + o.ref + "?")) return;
    try { await B.api("unlink", { order_id: o.id, no: b.dataset.unlink }); await after("Unlinked " + b.dataset.unlink); } catch (e) { toast(e.message, "err"); }
  });
}

function orderCSV(o, lines) {  // one order, one row per SKU line; downloading doesn't change the order's status
  const st = o.ship_to || {}, sub = (o.submitted_at || o.created_at || "").slice(0, 10);
  const head = ["Order", "Date", "Dealer", "Team member", "Entered by", "Status", "Ship to", "GSTIN", "Remarks", "Product", "Colour", "Size", "SKU", "Ordered", "Price", "Value", "Billed", "Pending"];
  const rows = lines.map(l => [o.ref, sub, o.dealer, o.team || "", o.created_by || "", (STG[o.stage] || [o.stage])[0], [st.label, st.text].filter(Boolean).join(" - "), st.gstin || "", o.remarks || "",
    l.it.name, l.it.col, l.it.size, l.sku, l.qty, l.price, Math.round(l.qty * l.price), l.billed, l.pending]);
  downloadCSV(o.ref + " " + o.dealer, head, rows);
}

function cancelBox(o) {
  if (o.stage !== "cancelled") return "";
  const ev = (o.events || []).slice().reverse().find(e => /^Order cancelled/.test(e.what || "")), why = cancelWhy(o);
  const by = o.cancelled_by || (ev && ev.who), at = o.cancelled_at || (ev && ev.at);
  return `<div class="cxbox"><div class="cxh">Cancellation reason</div><div class="cxr">${why ? esc(why) : '<span class="mut">No reason was recorded &#8212; this order was cancelled before reasons were captured.</span>'}</div>${by ? `<div class="mut">Cancelled by ${esc(by)}${at ? " &#183; " + dLong(at) : ""}</div>` : ""}</div>`;
}
const CX_REASONS = ["Dealer cancelled the order", "Out of stock", "Credit / payment issue", "Price / scheme issue", "Duplicate order", "Wrong entry", "Replaced by another order"];
function openCancel(o) {
  const t = o.tot;
  const m = modal(`<div class="mh"><h3>Cancel ${esc(o.ref)}</h3><button data-close>&times;</button></div>
   <div class="mbody"><p style="margin-top:0">${o.links.length ? `This order is linked to ERP (${o.links.map(l => esc(l.no)).join(", ")}) &#8212; <b>${units(t.bq + (t.eq || 0))} units billed</b>${t.pq ? `, ${units(t.pq)} pending (they will no longer be pending)` : ""}.` : `The whole order &#8212; ${units(t.oq)} units, ${money(t.ov)} &#8212; will be cancelled.`} The reason shows on the order for the sales person and the Dugout.</p>
    ${o.links.length ? `<div style="margin:6px 0 14px"><div style="font-size:12px;font-weight:600;color:var(--ink-soft);margin-bottom:6px">What about the units already billed? <b class="req">*</b></div>
     <label class="cxu"><input type="radio" name="cx-u" value="0"> <span><b>Keep them counted as billed</b> &#8212; the goods went to the dealer; only the order is closed.</span></label>
     <label class="cxu"><input type="radio" name="cx-u" value="1"> <span><b>Remove them</b> &#8212; unlink the ERP order IDs / DNs / invoices so these units no longer count as billed (e.g. ERP order cancelled, goods returned or a wrong link). Nothing changes in ERP.</span></label></div>` : ""}
    <label class="field"><span>Why is it being cancelled? <b class="req">*</b></span><select id="cx-r"><option value="">Select a reason&#8230;</option>${CX_REASONS.map(r => `<option>${esc(r)}</option>`).join("")}<option value="__o">Other&#8230;</option></select></label>
    <label class="field"><span>Details <i id="cx-ti">optional</i></span><input id="cx-t" placeholder="e.g. dealer asked to hold till next season"></label></div>
   <div class="mf"><span></span><div class="hbtns"><button class="btn ghost" data-close>Back</button><button class="btn primary" id="cx-go">Cancel order</button></div></div>`);
  m.querySelectorAll("[data-close]").forEach(b => b.onclick = () => openOrder(o.id));
  const sel = m.querySelector("#cx-r"), det = m.querySelector("#cx-t");
  sel.onchange = () => { m.querySelector("#cx-ti").textContent = sel.value === "__o" ? "required" : "optional"; if (sel.value === "__o") det.focus(); };
  m.querySelector("#cx-go").onclick = async e => {
    const other = sel.value === "__o", d = det.value.trim();
    if (!sel.value) { toast("Pick the reason for cancelling", "err"); sel.focus(); return; }
    if (other && !d) { toast("Write the reason in Details", "err"); det.focus(); return; }
    const u = m.querySelector('[name="cx-u"]:checked');
    if (o.links.length && !u) { toast("Choose what happens to the billed units", "err"); return; }
    const r = other ? d : [sel.value, d].filter(Boolean).join(" — ");
    e.target.disabled = true;
    try { await B.api("order_cancel", { id: o.id, reason: r, unlink: !!(u && u.value === "1") }); ORDERS = null; await ensureOrders(true); refresh(); openOrder(o.id); toast(o.ref + " cancelled", "ok"); }
    catch (er) { e.target.disabled = false; toast(er.message, "err"); }
  };
}

/* ---------- billing sheet ---------- */
function openSheet(ids) {
  const os = ids.map(i => ORDERS.find(o => o.id === i)).filter(Boolean), s = BOOT.settings;
  const blocked = os.filter(o => !o.dealer_complete);
  const m = modal(`<div class="mh"><h3>Create billing sheet</h3><button data-close>&times;</button></div>
   <div class="mbody"><p class="mut" style="margin-top:0">Generates the <b>Saleor bulk order import</b> file for ${os.length === 1 ? "this order" : os.length + " orders"} &#8212; one order block per order. Upload it to ERP as usual, then enter the ERP order ID${os.length === 1 ? "" : "s"} back here.</p>
    <div class="scroll"><table class="ltbl"><thead><tr><th>Order</th><th>Dealer</th><th class="num">Units</th><th class="num">Value</th><th>Dealer details</th></tr></thead><tbody>
    ${os.map(o => `<tr><td><b>${esc(o.ref)}</b>${o.sheet_count ? `<div class="mut">sheet made ${o.sheet_count}&#215; before</div>` : ""}${o.remarks ? `<div class="remk" title="${esc(o.remarks)}">&#128172; ${esc(o.remarks)}</div>` : ""}</td><td>${esc(o.dealer)}</td><td class="num tnum">${units(o.tot.oq)}</td><td class="num tnum">${money(o.tot.ov)}</td><td>${o.dealer_complete ? '<span class="ptxt">&#10003; complete</span>' : `<span class="neg">&#10007; incomplete</span> <button class="lnk" data-fix="${o.dealer_id}">Fix</button>`}</td></tr>`).join("")}
    </tbody></table></div>
    <div class="ogrid" style="margin-top:14px"><label class="field"><span>Warehouse</span><select id="sh-wh">${s.warehouses.map(w => `<option value="${attr(w.code)}" ${w.code === s.default_warehouse ? "selected" : ""}>${esc(w.code)}${w.label ? " — " + esc(w.label) : ""}</option>`).join("")}</select></label>
     <label class="field"><span>Transaction type</span><select id="sh-tx">${s.transaction_types.map(x => `<option ${x === s.default_txn ? "selected" : ""}>${esc(x)}</option>`).join("")}</select></label></div>
   </div>
   <div class="mf"><span>${blocked.length ? `<span class="neg">Fix ${blocked.length} dealer${blocked.length === 1 ? "" : "s"} first.</span>` : "Channel slug: <b>" + esc(s.channel_slug) + "</b>"}</span><div class="hbtns"><button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="sh-go" ${blocked.length ? "disabled" : ""}>&#8595; Download billing sheet</button></div></div>`);
  m.querySelectorAll("[data-close]").forEach(b => b.onclick = closeModal);
  m.querySelectorAll("[data-fix]").forEach(b => b.onclick = () => dealerForm(dealerById(+b.dataset.fix), async () => { ORDERS = null; await ensureOrders(true); openSheet(ids); }));
  m.querySelector("#sh-go").onclick = async e => {
    e.target.disabled = true;
    try {
      const r = await B.api("sheet", { order_ids: ids, warehouse: m.querySelector("#sh-wh").value, transaction_type: m.querySelector("#sh-tx").value });
      dlBlob(r.filename, new Blob([r.csv], { type: "text/csv;charset=utf-8" }));
      OV["b-desk"].sel.clear(); ORDERS = null; await ensureOrders(true); closeModal(); refresh();
      toast("Billing sheet downloaded — " + os.map(o => o.ref).join(", ") + " now awaiting ERP order ID", "ok");
    } catch (er) { e.target.disabled = false; toast(er.message, "err"); }
  };
}

/* ---------- link ERP order IDs ---------- */
function openLink(id) {
  const o = ORDERS.find(x => x.id === id); if (!o) return;
  const m = modal(`<div class="mh"><h3>Link to ERP &#183; ${esc(o.ref)}</h3><button data-close>&times;</button></div>
   <div class="mbody"><p class="mut" style="margin-top:0">${esc(o.dealer)} &#183; ${units(o.tot.oq)} units ordered${o.links.length ? " &#183; already linked: " + o.links.map(l => esc(l.no)).join(", ") : ""}</p>
    <label class="field"><span>Front-end order ID(s), Delivery Note (DN) or invoice number(s) &#8212; one or more, separated by comma, space or new line</span><textarea id="lk-in" rows="3" placeholder="e.g. 90378, DN-26-101848 or GER1/2627/002699"></textarea></label>
    <div class="mut" style="font-size:12px;margin:-4px 0 8px">Use the DN or invoice number when the order was keyed in ERP directly and has no front-end order ID. Use just one of them for the same shipment &#8212; the check flags it if the same goods would count twice.</div>
    <div style="text-align:right"><button class="btn" id="lk-chk">Check in ERP</button></div>
    <div id="lk-res"></div></div>
   <div class="mf"><span id="lk-msg"></span><div class="hbtns"><button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="lk-go" disabled>Link</button></div></div>`);
  m.querySelectorAll("[data-close]").forEach(b => b.onclick = closeModal);
  const inp = m.querySelector("#lk-in"), res = m.querySelector("#lk-res"), go = m.querySelector("#lk-go"), msg = m.querySelector("#lk-msg");
  let okNos = [], warn = false;
  inp.focus(); inp.oninput = () => { go.disabled = true; okNos = []; };
  inp.onkeydown = e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) m.querySelector("#lk-chk").click(); };
  m.querySelector("#lk-chk").onclick = async e => {
    e.target.disabled = true; e.target.textContent = "Checking…"; res.innerHTML = "";
    try {
      const r = await B.api("link_check", { order_id: id, numbers: inp.value });
      okNos = r.results.filter(x => !x.errors.length).map(x => x.no); warn = r.results.some(x => !x.errors.length && x.warnings.length);
      res.innerHTML = `${r.invalid.length ? `<div class="wbox" style="margin-top:12px">Ignored &#8212; not valid order IDs, DNs or invoice numbers: <b>${r.invalid.map(esc).join(", ")}</b></div>` : ""}
       ${r.results.length ? `<div class="scroll" style="margin-top:12px"><table class="ltbl"><thead><tr><th>Order ID / DN / invoice</th><th>ERP document</th><th>Customer in ERP</th><th>Date</th><th class="num">Units</th><th class="num">Value</th><th>Check</th></tr></thead><tbody>
       ${r.results.map(x => `<tr><td><b>${esc(x.no)}</b></td><td>${esc(x.so || "")}</td><td>${esc(x.customer || "")}</td><td>${dShort(x.date)}</td><td class="num tnum">${x.found ? units(x.qty) : ""}</td><td class="num tnum">${x.found ? money(x.amount) : ""}</td>
         <td class="ncell">${x.errors.map(er => `<div class="neg">&#10007; ${esc(er)}</div>`).join("")}${x.warnings.map(w => `<div class="wtxt">&#9888; ${esc(w)}</div>`).join("")}${!x.errors.length && !x.warnings.length ? '<span class="ptxt">&#10003; OK</span>' : ""}</td></tr>`).join("")}</tbody></table></div>` : ""}
       ${warn ? `<div class="wbox" style="margin-top:12px"><label class="chk" style="white-space:normal"><input type="checkbox" id="lk-cf"> I've checked the exceptions above and confirm these ERP orders belong to ${esc(o.ref)}.</label><input id="lk-note" class="tsearch" style="width:100%;margin-top:8px" placeholder="Note for the record (e.g. 'one ERP order for B2B-1004 + B2B-1005, confirmed with Ravi')"></div>` : ""}`;
      go.textContent = okNos.length ? `Link ${okNos.length} order ID${okNos.length === 1 ? "" : "s"}` : "Link";
      go.disabled = !okNos.length || warn;
      msg.innerHTML = r.results.some(x => x.errors.length) && okNos.length ? '<span class="mut">IDs with &#10007; will be skipped.</span>' : "";
      const cf = m.querySelector("#lk-cf"); if (cf) cf.onchange = () => go.disabled = !cf.checked || !okNos.length;
    } catch (er) { toast(er.message, "err"); }
    e.target.disabled = false; e.target.textContent = "Check in ERP";
  };
  go.onclick = async () => {
    go.disabled = true;
    try {
      const n = m.querySelector("#lk-note");
      await B.api("link_commit", { order_id: id, numbers: okNos, confirm: warn, note: n ? n.value : "" });
      ORDERS = null; await ensureOrders(true); refresh(); openOrder(id); toast("Linked " + okNos.join(", ") + " to " + o.ref, "ok");
    } catch (er) { go.disabled = false; toast(er.message, "err"); }
  };
}
function openClose(o) {
  const m = modal(`<div class="mh"><h3>Close pending &#183; ${esc(o.ref)}</h3><button data-close>&times;</button></div>
   <div class="mbody"><p style="margin-top:0">${units(o.tot.pq)} units (${money(o.tot.pv)}) are still pending. Closing marks them as <b>not going to be billed</b> &#8212; the order drops out of the pending list. You can reopen it later.</p>
   <label class="field"><span>Reason</span><select id="cl-r"><option>Out of stock</option><option>Dealer cancelled the balance</option><option>Price / scheme issue</option><option>Replaced by another order</option><option value="">Other&#8230;</option></select></label>
   <label class="field"><span>Details <i>optional</i></span><input id="cl-t" placeholder="Add a note"></label></div>
   <div class="mf"><span></span><div class="hbtns"><button class="btn ghost" data-close>Back</button><button class="btn primary" id="cl-go">Close pending</button></div></div>`);
  m.querySelectorAll("[data-close]").forEach(b => b.onclick = () => openOrder(o.id));
  m.querySelector("#cl-go").onclick = async () => {
    const r = [m.querySelector("#cl-r").value, m.querySelector("#cl-t").value.trim()].filter(Boolean).join(" — ");
    if (!r) { toast("Give a reason", "err"); return; }
    try { await B.api("order_close", { id: o.id, reason: r }); ORDERS = null; await ensureOrders(true); refresh(); openOrder(o.id); toast("Pending closed", "ok"); } catch (e) { toast(e.message, "err"); }
  };
}

/* =================================================================== DEALERS */
const DV = { q: "", team: "" };
function renderDealers() {
  const host = document.getElementById("b-dealers");
  const ocount = {}; (ORDERS || []).forEach(o => { if (o.stage !== "cancelled" && o.stage !== "draft") ocount[o.dealer_id] = (ocount[o.dealer_id] || 0) + 1; });
  if (!ORDERS) ensureOrders().then(() => { if (tab === "b-dealers") renderDealers(); }).catch(() => {});
  if (!prefsP) { loadPrefs().then(() => { if (tab === "b-dealers") renderDealers(); }); }
  let list = BOOT.dealers.filter(d => seeAll() ? (d.source === "app" || d.complete || d.team_id) : d.team_id === meId());
  if (DV.team) list = list.filter(d => DV.team === "exc" ? d.excluded : DV.team === "none" ? !d.team_id && !d.excluded : String(d.team_id) === DV.team);
  if (DV.q) { const q = DV.q.toLowerCase(); list = list.filter(d => [d.name, d.gstin, d.phone, d.bill_city, d.bill_state].join(" ").toLowerCase().includes(q)); }
  list.sort((a, b) => a.name.localeCompare(b.name));
  const teams = BOOT.team.filter(t => t.active);
  const cols = [
    { k: "name", h: "Dealer", w: 270, tc: "wrapc", sv: d => d.name.toLowerCase(), td: d => `<b>${esc(d.name)}</b>${d.is_intl ? ` <span class="pill tagged">International &#183; ${esc(d.country || "")}</span>` : ""}${d.contact ? `<div class="mut">${esc(d.contact)}</div>` : ""}${(d.ship_addrs || []).length ? `<div class="mut">${d.ship_addrs.length} shipping address${d.ship_addrs.length === 1 ? "" : "es"}</div>` : ""}` },
    { k: "gstin", h: "GSTIN", w: 150, tc: "tnum", sv: d => d.gstin || "", td: d => esc(d.is_intl ? "n/a" : d.gstin || "—") },
    { k: "city", h: "City", w: 120, sv: d => (d.bill_city || "").toLowerCase(), td: d => esc(d.bill_city || "") },
    { k: "state", h: "State", w: 130, sv: d => d.bill_state || "", td: d => esc(d.bill_state || "") },
    { k: "phone", h: "Mobile", w: 124, tc: "tnum", sv: d => d.phone || "", td: d => esc(d.phone || "") },
    { k: "email", h: "Email", hide: true, w: 170, sv: d => d.email || "", td: d => esc(d.email || "") },
    { k: "team", h: "Team member", w: 170, sv: d => d.excluded ? "~~" : teamName(d.team_id) || "~", td: d => isBE() ? `<select data-tag="${d.id}"><option value="">&#8212; Untagged</option>${teams.map(t => `<option value="${t.id}" ${d.team_id === t.id && !d.excluded ? "selected" : ""}>${esc(t.name)}</option>`).join("")}<option value="exc" ${d.excluded ? "selected" : ""}>Exclude</option></select>` : esc(teamName(d.team_id) || "") },
    { k: "orders", h: "Orders", num: true, w: 84, sv: d => ocount[d.id] || 0, td: d => ocount[d.id] || 0 },
    { k: "det", h: "Details", w: 110, sv: d => d.complete ? 1 : 0, td: d => d.complete ? '<span class="pill tagged">Complete</span>' : '<span class="pill untagged">Incomplete</span>' }];
  if (isBE()) cols.push({ k: "ed", fixed: true, w: 70, h: "", td: d => `<button class="lnk" data-ed="${d.id}">Edit</button>` });
  const shown = gSort("dealers", cols, list);
  host.innerHTML = `<div class="ohead"><div><h2>${isBE() ? "All dealers" : isMgr() ? "Team dealers" : "My dealers"}</h2><div class="mut">${isBE() ? "Dealer details used on billing sheets. Re-tag a dealer to move it (and its orders) to another team member." : isMgr() ? "Every dealer and who it is tagged to. View only." : "Dealers tagged to you. Add a dealer once &#8212; pick them from the list on every order after that."}</div></div><div class="hbtns">${isMgr() ? "" : '<button class="btn primary sm" data-nd>+ New dealer</button>'}</div></div>
   <div class="card"><div class="toolbar"><input type="search" class="tsearch" data-q placeholder="Search name, GSTIN, mobile, city…" value="${attr(DV.q)}">
    ${seeAll() ? `<select data-team><option value="">All team members</option>${teams.map(t => `<option value="${t.id}" ${DV.team === String(t.id) ? "selected" : ""}>${esc(t.name)}</option>`).join("")}<option value="none" ${DV.team === "none" ? "selected" : ""}>&#8212; Untagged</option><option value="exc" ${DV.team === "exc" ? "selected" : ""}>&#8212; Excluded</option></select>` : ""}
    <div class="spacer"></div><span class="mut" style="font-size:12px">${list.length} dealer${list.length === 1 ? "" : "s"}</span>${gPicker("dealers", cols)}</div>
   <div class="scroll">${gTable("dealers", cols, shown, { empty: BOOT.dealers.length ? "No dealers match." : "No dealers yet." })}</div>
   <div class="tblnote">${isBE() ? "Edits here change the dealer permanently (every future order and billing sheet). Dealers that only appear in ERP sales are tagged in Backend &#8594; Dealer tagging." : isMgr() ? "Dealer details and tags are changed by the backend team." : "To change a dealer's details for one order, use <b>Edit details for this order</b> on the order. Permanent changes are made by the backend team."}</div></div>`;
  const nd = host.querySelector("[data-nd]"); if (nd) nd.onclick = () => dealerForm(null, () => renderDealers());
  gWire(host, "dealers", cols, renderDealers);
  const q = host.querySelector("[data-q]"); q.oninput = () => { DV.q = q.value; const p = q.selectionStart; renderDealers(); const n = document.querySelector("#b-dealers [data-q]"); n.focus(); n.setSelectionRange(p, p); };
  const ts = host.querySelector("[data-team]"); if (ts) ts.onchange = () => { DV.team = ts.value; renderDealers(); };
  host.querySelectorAll("[data-ed]").forEach(b => b.onclick = () => dealerForm(dealerById(+b.dataset.ed), () => renderDealers()));
  host.querySelectorAll("[data-tag]").forEach(s => s.onchange = async () => {
    const d = dealerById(+s.dataset.tag), v = s.value;
    try { await B.api("dealer_tag", { name: d.name, team_id: v && v !== "exc" ? +v : null, excluded: v === "exc" }); await reloadBoot(); ORDERS = null; toast(d.name + (v === "exc" ? " excluded" : v ? " tagged to " + teamName(+v) : " untagged"), "ok"); renderDealers(); }
    catch (e) { toast(e.message, "err"); renderDealers(); }
  });
}
async function reloadBoot() { BOOT = await B.api("boot"); initData(); }
B.reloadBoot = reloadBoot;

const COUNTRIES = [["US", "United States"], ["GB", "United Kingdom"], ["CA", "Canada"], ["AU", "Australia"], ["NZ", "New Zealand"], ["AE", "United Arab Emirates"], ["SG", "Singapore"], ["ZA", "South Africa"], ["LK", "Sri Lanka"], ["BD", "Bangladesh"], ["NP", "Nepal"], ["SA", "Saudi Arabia"], ["QA", "Qatar"], ["OM", "Oman"], ["KW", "Kuwait"], ["BH", "Bahrain"], ["DE", "Germany"], ["NL", "Netherlands"], ["IE", "Ireland"], ["MY", "Malaysia"]];
const AF = ["label", "street", "city", "pin", "state", "country", "gstin"];
/* dealer master form (several shipping addresses) — or, with {orderOnly}, the details used on one order (one ship-to) */
function dealerForm(d, onSaved, fopts) {
  fopts = fopts || {}; const only = !!fopts.orderOnly;
  d = d || {}; const states = Object.values(BOOT.states).sort(), isNew = !d.id && !only, teams = BOOT.team.filter(t => t.active);
  const F = {}; ["name", "gstin", "phone", "contact", "email", "bill_street", "bill_city", "bill_pin", "bill_state", "country"].forEach(k => F[k] = d[k] || "");
  F.is_intl = !!d.is_intl; F.team_id = d.team_id || "";
  if (F.country === "IN" && !F.is_intl) F.country = "";
  if (only) { F.ship_same = d.ship_same !== false; F.ship = { label: d.ship_label || "", street: d.ship_street || "", city: d.ship_city || "", pin: d.ship_pin || "", state: d.ship_state || "", country: d.ship_country && d.ship_country !== "IN" ? d.ship_country : "", gstin: d.ship_gstin || "" }; }
  else F.addrs = (d.ship_addrs || []).map(a => Object.assign({}, a));
  const fld = (k, label, v, extra) => `<label class="field" data-w="${k}"><span>${label}</span><input data-k="${k}" value="${attr(v)}" ${extra || ""}><em class="ferr"></em></label>`;
  const req = " <b class='req'>*</b>";
  const stF = (k, v) => F.is_intl ? fld(k, "State / province" + req, v) : `<label class="field" data-w="${k}"><span>State${req}</span><select data-k="${k}"><option value="">Select state…</option>${states.map(s => `<option ${s === v ? "selected" : ""}>${esc(s)}</option>`).join("")}</select><em class="ferr"></em></label>`;
  const pinF = (k, v) => F.is_intl ? fld(k, "Postal / ZIP code" + req, v, 'maxlength="12"') : fld(k, "PIN code" + req, v, 'inputmode="numeric" maxlength="6"');
  const ctF = (k, v) => F.is_intl ? fld(k, "Country code" + req + " <i>2 letters, e.g. US, GB, AE</i>", v, 'maxlength="2" list="ctrylist" style="text-transform:uppercase"') : "";
  const addrBlock = (p, a) => `${fld(p + "street", "Street address" + req, a.street)}<div class="ogrid3">${fld(p + "city", "City" + req, a.city)}${pinF(p + "pin", a.pin)}${stF(p + "state", a.state)}</div>${ctF(p + "country", a.country)}`;
  const shipExtra = (p, a) => `<div class="ogrid">${fld(p + "label", "Label <i>e.g. Bhiwandi warehouse</i>", a.label)}${F.is_intl ? "" : fld(p + "gstin", "Shipping GSTIN <i>optional</i>", a.gstin, 'maxlength="15" style="text-transform:uppercase"')}</div>`;
  const m = modal(`<div class="mh"><h3>${only ? "Dealer details &#8212; this order only" : isNew ? "New dealer" : "Dealer details"}</h3><button data-close>&times;</button></div>
   <div class="mbody" id="dfbody"></div><datalist id="ctrylist">${COUNTRIES.map(([c, n]) => `<option value="${c}">${n}</option>`).join("")}</datalist>
   <div class="mf"><span class="mut">${isNew ? (isBE() ? "" : "This dealer will be tagged to you.") : ""}</span><div class="hbtns"><button class="btn ghost" data-close>Cancel</button><button class="btn primary" id="df-save">${only ? "Use for this order" : isNew ? "Add dealer" : "Save"}</button></div></div>`);
  m.querySelectorAll("[data-close]").forEach(b => b.onclick = () => { closeModal(); fopts.onCancel && fopts.onCancel(); });
  m.addEventListener("mousedown", e => { if (e.target === m && fopts.onCancel) fopts.onCancel(); });
  const body = m.querySelector("#dfbody");
  function paint() {
    body.innerHTML = `${only ? `<div class="ovbox" style="margin-bottom:12px">Changes here apply to <b>this order's billing sheet only</b>. The dealer master isn't changed &#8212; permanent changes are made in <b>All dealers</b> by the backend team.</div>` : ""}
    <label class="chk intlchk"><input type="checkbox" data-intl ${F.is_intl ? "checked" : ""}> <b>${only ? "International order" : "International customer"}</b> <span class="mut">&#8212; outside India: no GSTIN; postal code, state / province and country code instead</span></label>
    ${fld("name", "Dealer / firm name" + req + " <i>exactly as it should appear on the invoice</i>", F.name, !only && (isBE() || isNew) ? "" : "readonly title='The name stays as in the dealer master'")}
    <div class="ogrid">${F.is_intl ? "" : fld("gstin", "GSTIN <i>leave blank if not registered</i>", F.gstin, 'maxlength="15" style="text-transform:uppercase"')}${fld("phone", (F.is_intl ? "Phone <i>with country code</i>" : "Mobile") + req, F.phone, F.is_intl ? 'inputmode="tel" maxlength="18"' : 'inputmode="numeric" maxlength="13"')}</div>
    <div class="ogrid">${fld("contact", "Contact person", F.contact)}${fld("email", "Email", F.email, 'type="email"')}</div>
    <h4>Billing address</h4>${addrBlock("bill_", { street: F.bill_street, city: F.bill_city, pin: F.bill_pin, state: F.bill_state, country: F.country }).replace('data-k="bill_country"', 'data-k="country"').replace('data-w="bill_country"', 'data-w="bill_country"')}
    ${only ? `<h4>Shipping address</h4><label class="chk" style="margin:4px 0 6px"><input type="checkbox" data-shipsame ${F.ship_same ? "checked" : ""}> Same as billing</label>${F.ship_same ? "" : `<div class="shipcard">${shipExtra("ship_", F.ship)}${addrBlock("ship_", F.ship)}</div>`}`
      : `<h4>Shipping addresses</h4>${F.addrs.length ? F.addrs.map((a, i) => `<div class="shipcard"><div class="shiph"><b>Shipping address ${i + 1}</b>${i === 0 && F.addrs.length > 1 ? '<span class="mut">default on new orders</span>' : ""}<button class="lnk" data-rm="${i}">Remove</button></div>${shipExtra("ship_" + i + "_", a)}${addrBlock("ship_" + i + "_", a)}</div>`).join("") : '<div class="tblnote" style="margin:0 0 6px">Ships to the billing address.</div>'}
        <button class="lnk" data-addship>+ Add ${F.addrs.length ? "another" : "a"} shipping address</button>${F.addrs.length ? '<div class="mut" style="font-size:11.5px;margin-top:4px">Each new order asks which address to ship to (billing address or one of these).</div>' : ""}`}
    ${isBE() && !only ? `<label class="field" style="margin-top:10px"><span>Team member</span><select data-k="team_id"><option value="">&#8212; Untagged</option>${teams.map(t => `<option value="${t.id}" ${+F.team_id === t.id ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>` : ""}
    <div id="dupbox"></div>`;
    const ic = body.querySelector("[data-intl]"); ic.onchange = () => { F.is_intl = ic.checked; paint(); };
    const ss2 = body.querySelector("[data-shipsame]"); if (ss2) ss2.onchange = () => { F.ship_same = ss2.checked; paint(); };
    const add = body.querySelector("[data-addship]"); if (add) add.onclick = () => { F.addrs.push({ country: F.is_intl ? F.country : "" }); paint(); const c = body.querySelectorAll(".shipcard"); c[c.length - 1].querySelector("input").focus(); };
    body.querySelectorAll("[data-rm]").forEach(b => b.onclick = () => { F.addrs.splice(+b.dataset.rm, 1); paint(); });
    const gi = body.querySelector('[data-k="gstin"]'); if (gi) gi.addEventListener("input", () => { const v = gi.value.toUpperCase().replace(/\s/g, ""), s = BOOT.states[v.slice(0, 2)], bs = body.querySelector('[data-k="bill_state"]'); if (v.length >= 2 && s && bs && !bs.value) { bs.value = s; F.bill_state = s; } });
  }
  const setV = (k, v) => { let mm = k.match(/^ship_(\d+)_(\w+)$/); if (mm) { F.addrs[+mm[1]][mm[2]] = v; return; } mm = k.match(/^ship_(\w+)$/); if (only && mm && AF.includes(mm[1])) { F.ship[mm[1]] = v; return; } F[k] = v; };
  body.addEventListener("input", e => { const k = e.target.dataset.k; if (k) setV(k, e.target.value); });
  body.addEventListener("change", e => { const k = e.target.dataset.k; if (k) setV(k, e.target.value); });
  paint();
  if (!d.id && !only) body.querySelector('[data-k="name"]').focus();
  async function save(force) {
    body.querySelectorAll(".ferr").forEach(e => e.textContent = ""); body.querySelectorAll(".field.err").forEach(e => e.classList.remove("err"));
    const req = { id: d.id || null, force: !!force, is_intl: F.is_intl };
    ["name", "gstin", "phone", "contact", "email", "bill_street", "bill_city", "bill_pin", "bill_state", "country"].forEach(k => req[k] = F[k]);
    if (only) { req.ship_same = F.ship_same; AF.forEach(f => req["ship_" + f] = F.ship[f]); }
    else req.ship_addrs = F.addrs;
    if (isBE() && !only) req.team_id = F.team_id ? +F.team_id : null;
    const btn = m.querySelector("#df-save"); btn.disabled = true;
    try {
      if (only) { const r = await B.api("dealer_check", req); closeModal(); onSaved && onSaved(r.dealer); toast("Dealer details updated for this order", "ok"); return; }
      const r = await B.api("dealer_save", req);
      await reloadBoot(); closeModal(); toast(r.dealer.name + (isNew ? " added" : " saved"), "ok"); onSaved && onSaved(r.dealer);
    } catch (e) {
      btn.disabled = false;
      if (e.data && e.data.fields) {
        Object.entries(e.data.fields).forEach(([k, v]) => { const w = body.querySelector(`[data-w="${k === "bill_country" ? "bill_country" : k}"]`) || (k === "bill_country" ? body.querySelector('[data-k="country"]').closest(".field") : null); if (w) { w.classList.add("err"); w.querySelector(".ferr").textContent = v; } });
        const fe = body.querySelector(".field.err input,.field.err select"); if (fe) fe.focus(); toast(e.message, "err"); return;
      }
      if (e.data && e.data.duplicates) {
        const mine = x => isBE() || x.team_id === meId();
        body.querySelector("#dupbox").innerHTML = `<div class="wbox" style="margin-top:12px"><b>${esc(e.message)}</b>${e.data.duplicates.map(x => `<div class="duprow"><div><b>${esc(x.name)}</b><div class="mut">${esc([x.gstin, x.phone, x.bill_city].filter(Boolean).join(" · "))} &#183; ${esc(teamName(x.team_id) || "untagged")}</div></div>${mine(x) && onSaved ? `<button class="btn sm" data-use="${x.id}">Use this dealer</button>` : (mine(x) ? "" : '<span class="mut">tagged to someone else &#8212; ask backend</span>')}</div>`).join("")}
          ${e.data.hard ? "" : `<div style="margin-top:8px"><button class="btn ghost sm" id="df-force">It's a different dealer &#8212; save anyway</button></div>`}</div>`;
        body.querySelectorAll("[data-use]").forEach(b => b.onclick = () => { closeModal(); onSaved(dealerById(+b.dataset.use)); });
        const fb = body.querySelector("#df-force"); if (fb) fb.onclick = () => save(true);
        body.querySelector("#dupbox").scrollIntoView({ block: "nearest" });
        return;
      }
      toast(e.message, "err");
    }
  }
  m.querySelector("#df-save").onclick = () => save(false);
}
B.dealerForm = dealerForm;
B.openOrder = async id => {
  try { await ensureOrders(); } catch (e) { toast(e.message, "err"); return; }
  openOrder(+id);
};

/* =================================================================== SETTINGS (Billing → Backend → Billing sheet settings) */
B.renderSettings = function (host) {
  const s = JSON.parse(JSON.stringify(BOOT.settings));
  function paint() {
    host.innerHTML = `<div class="card"><div class="head"><h3>Billing sheet settings</h3><span class="note">values written into the Saleor bulk order import file</span></div>
     <div class="ogrid"><div><div class="wlbl" style="margin-bottom:6px">Warehouses &#183; code as used in the upload file</div>
       <div class="whl">${s.warehouses.map((w, i) => `<div class="whr"><input data-wc="${i}" value="${attr(w.code)}" placeholder="Code e.g. GGNER"><input data-wl="${i}" value="${attr(w.label)}" placeholder="Label e.g. Gurgaon ER"><label class="chk" title="Default"><input type="radio" name="whd" data-wd="${i}" ${w.code === s.default_warehouse ? "checked" : ""}>default</label><button class="rm" data-wr="${i}" ${s.warehouses.length < 2 ? "disabled" : ""}>&times;</button></div>`).join("")}</div>
       <button class="lnk" id="wh-add" style="margin-top:6px">+ Add warehouse</button></div>
      <div><div class="ogrid"><label class="field"><span>Channel slug</span><input id="s-ch" value="${attr(s.channel_slug)}"></label><label class="field"><span>Default transaction type</span><select id="s-dtx">${s.transaction_types.map(x => `<option ${x === s.default_txn ? "selected" : ""}>${esc(x)}</option>`).join("")}</select></label></div>
       <label class="field"><span>Transaction types <i>comma separated</i></span><input id="s-tx" value="${attr(s.transaction_types.join(", "))}"></label>
       <div class="ogrid"><label class="field"><span>Order number prefix</span><input id="s-px" value="${attr(s.ref_prefix)}"></label><label class="field"><span>Numbering starts at</span><input id="s-st" type="number" value="${attr(s.ref_start)}"></label></div></div></div>
     <div style="display:flex;justify-content:flex-end;gap:8px;align-items:center"><span class="mut" style="font-size:12px">Next new order looks like <b>${esc(s.ref_prefix)}${esc(s.ref_start)}&#8230;</b></span><button class="btn primary" id="s-save">Save settings</button></div></div>`;
    host.querySelectorAll("[data-wc]").forEach(i => i.oninput = () => { const k = +i.dataset.wc, old = s.warehouses[k].code; s.warehouses[k].code = i.value.trim(); if (s.default_warehouse === old) s.default_warehouse = s.warehouses[k].code; });
    host.querySelectorAll("[data-wl]").forEach(i => i.oninput = () => s.warehouses[+i.dataset.wl].label = i.value);
    host.querySelectorAll("[data-wd]").forEach(i => i.onchange = () => s.default_warehouse = s.warehouses[+i.dataset.wd].code);
    host.querySelectorAll("[data-wr]").forEach(b => b.onclick = () => { s.warehouses.splice(+b.dataset.wr, 1); paint(); });
    host.querySelector("#wh-add").onclick = () => { s.warehouses.push({ code: "", label: "" }); paint(); };
    host.querySelector("#s-tx").oninput = e => { s.transaction_types = e.target.value.split(",").map(x => x.trim()).filter(Boolean); };
    host.querySelector("#s-save").onclick = async () => {
      s.channel_slug = host.querySelector("#s-ch").value; s.default_txn = host.querySelector("#s-dtx").value;
      s.ref_prefix = host.querySelector("#s-px").value; s.ref_start = +host.querySelector("#s-st").value;
      try { const r = await B.api("settings_save", s); BOOT.settings = r.settings; Object.assign(s, JSON.parse(JSON.stringify(r.settings))); paint(); toast("Settings saved", "ok"); } catch (e) { toast(e.message, "err"); }
    };
  }
  paint();
};

/* =================================================================== DAILY SUMMARY — the daily email, previewed */
let DG = { day: "" };
async function renderDaily() {
  const host = document.getElementById("b-daily");
  const ymd = d => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const today = ymd(new Date()), yest = ymd(new Date(Date.now() - 864e5));
  if (!DG.day) DG.day = yest;
  const head = `<div class="ohead"><div><h2>Daily summary</h2><div class="mut">The summary that will be emailed every morning &#8212; it shows exactly what recipients will see. Pick a day to preview it.</div></div></div>
   <div class="periodbar obar"><span class="lbl">Day</span><div class="seg"><button data-dd="${yest}" class="${DG.day === yest ? "on" : ""}">Yesterday</button><button data-dd="${today}" class="${DG.day === today ? "on" : ""}">Today so far</button></div>
    <span class="dates"><input type="date" data-dday value="${DG.day}" max="${today}"></span></div>`;
  host.innerHTML = head + loading("Building the summary…");
  const wire = () => {
    host.querySelectorAll("[data-dd]").forEach(b => b.onclick = () => { DG.day = b.dataset.dd; renderDaily(); });
    const i = host.querySelector("[data-dday]"); i.onchange = () => { if (i.value) { DG.day = i.value; renderDaily(); } };
  };
  wire();
  const want = DG.day;
  let r; try { r = await B.api("digest&date=" + want); } catch (e) { if (tab === "b-daily") { host.innerHTML = head + errCard(e.message); wire(); } return; }
  if (tab !== "b-daily" || DG.day !== want) return;
  host.innerHTML = head + `<div class="mut" style="margin:0 0 8px">Email subject: <b>${esc(r.subject)}</b></div><div class="digest">${r.html}</div>`;
  wire();
}

/* =================================================================== DAILY EMAIL (Billing → Backend → Daily email) */
B.renderEmail = async function (host) {
  let st = { edit: null, busy: false }, R;
  host.innerHTML = loading("Loading the email list…");
  try { R = await B.api("digest_list"); } catch (e) { host.innerHTML = errCard(e.message); return; }
  const send = async (to, btn) => {
    if (btn) { btn.disabled = true; btn.textContent = "Sending…"; }
    try { const r = await B.api("digest_send", to ? { to } : {}); toast(`Sent to ${r.to.length === 1 ? r.to[0] : r.to.length + " people"}`, "ok"); }
    catch (e) { toast(e.message, "err"); }
    paint();
  };
  const save = async (row, id) => {
    const email = row.querySelector("[data-em]").value.trim(), name = row.querySelector("[data-nm]").value.trim();
    try { const r = await B.api("digest_save", { id, email, name }); R.recipients = r.recipients; st.edit = null; toast(id ? "Saved" : `${email} added`, "ok"); paint(); }
    catch (e) { toast(e.message, "err"); }
  };
  function paint() {
    const L = R.recipients, last = R.last;
    const status = R.connected
      ? `<span class="pill tagged">Connected</span> Sending from <b>${esc(R.sender)}</b> &#183; every morning at about 9 AM IST, with yesterday's numbers${R.scheduled ? "" : ' &#183; <span class="neg">daily schedule not switched on yet (CRON_SECRET missing)</span>'}`
      : `<span class="pill untagged">Not connected</span> The sending mailbox isn't set up yet &#8212; you can build the list now; emails start once it's connected.
         <details style="margin-top:8px"><summary class="lnk">How to connect it</summary><ol style="margin:6px 0 0;padding-left:20px;line-height:1.7">
          <li>Sign in to the sending Google account &#8594; <b>myaccount.google.com/security</b> &#8594; turn on <b>2-Step Verification</b>.</li>
          <li>Open <b>myaccount.google.com/apppasswords</b> &#8594; create one named &#8220;Offline sales email&#8221; &#8594; copy the 16-letter password.</li>
          <li>Vercel &#8594; this project &#8594; Settings &#8594; Environment Variables: add <b>GMAIL_USER</b> (the email address), <b>GMAIL_APP_PASSWORD</b> (the 16 letters) and <b>CRON_SECRET</b> (any long random text).</li>
          <li>Vercel &#8594; Deployments &#8594; &#8943; on the latest &#8594; <b>Redeploy</b>. Then come back here and press <b>Send test</b>.</li></ol></details>`;
    const by = last && last.by ? ` (${esc(last.by)})` : "";
    const lastTxt = (last ? (last.ok ? `Last sent ${dLong(last.at)}${by} &#183; ${shortDate(last.day)} summary to ${last.to} ${last.to === 1 ? "person" : "people"}` : `<span class="neg">Last attempt ${dLong(last.at)}${by} failed: ${esc(last.error || "")}</span>`) : "Not sent yet.")
      + ` &#183; 9 AM schedule last ran: ${R.hit ? dLong(R.hit.at) + (R.hit.auth ? "" : ' <span class="neg">(refused &#8212; CRON_SECRET does not match)</span>') : "never recorded"}`
      + `<br>If the 9 AM email hasn't gone out, it is sent automatically the first time anyone opens the app after 10 AM.`;
    const row = r => st.edit === r.id
      ? `<tr data-row="${r.id}"><td><input data-nm value="${attr(r.name)}" placeholder="Name (optional)"></td><td><input data-em type="email" value="${attr(r.email)}"></td>
          <td class="acts"><button class="btn primary sm" data-sv="${r.id}">Save</button> <button class="btn ghost sm" data-cx>Cancel</button></td></tr>`
      : `<tr><td>${r.name ? esc(r.name) : '<span class="mut">&#8212;</span>'}</td><td><b>${esc(r.email)}</b></td>
          <td class="acts"><button class="btn ghost sm" data-ed="${r.id}">Edit</button> <button class="btn ghost sm" data-ts="${attr(r.email)}" ${R.connected ? "" : "disabled"} title="Send yesterday's summary to this address only">Send test</button> <button class="btn ghost sm danger" data-rm="${r.id}">Remove</button></td></tr>`;
    host.innerHTML = `<div class="card"><div class="head"><h3>Daily summary email</h3><span class="note">who gets the morning summary &#183; <a href="#" data-pv>preview it</a></span></div>
     <div style="margin:0 0 6px;font-size:13px">${status}</div><div class="mut" style="font-size:12px;margin-bottom:14px">${lastTxt}</div>
     <div class="scroll"><table class="otbl"><thead><tr><th style="width:30%">Name</th><th>Email</th><th style="width:250px"></th></tr></thead><tbody>
      ${L.map(row).join("") || `<tr><td colspan="3" class="mut" style="padding:14px">Nobody on the list yet &#8212; add the first email below.</td></tr>`}
      <tr data-row="new"><td><input data-nm placeholder="Name (optional)"></td><td><input data-em type="email" placeholder="name@srt10athleisure.com"></td><td class="acts"><button class="btn primary sm" data-add>+ Add</button></td></tr>
     </tbody></table></div>
     <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px"><button class="btn" data-all ${R.connected && L.length ? "" : "disabled"}>Send yesterday's summary to everyone now</button></div></div>`;
    host.querySelector("[data-pv]").onclick = e => { e.preventDefault(); show("b-daily"); };
    host.querySelectorAll("[data-ed]").forEach(b => b.onclick = () => { st.edit = +b.dataset.ed; paint(); const i = host.querySelector(`[data-row="${st.edit}"] [data-em]`); i.focus(); });
    host.querySelectorAll("[data-cx]").forEach(b => b.onclick = () => { st.edit = null; paint(); });
    host.querySelectorAll("[data-sv]").forEach(b => b.onclick = () => save(b.closest("tr"), +b.dataset.sv));
    host.querySelectorAll("[data-row] input").forEach(i => i.onkeydown = e => { if (e.key !== "Enter") return; const tr = i.closest("tr"); tr.dataset.row === "new" ? save(tr, null) : save(tr, +tr.dataset.row); });
    host.querySelector("[data-add]").onclick = () => save(host.querySelector('[data-row="new"]'), null);
    host.querySelectorAll("[data-rm]").forEach(b => b.onclick = async () => {
      const r = R.recipients.find(x => x.id === +b.dataset.rm); if (!confirm(`Remove ${r.email} from the daily summary?`)) return;
      try { const x = await B.api("digest_remove", { id: r.id }); R.recipients = x.recipients; toast(`${r.email} removed`, "ok"); paint(); } catch (e) { toast(e.message, "err"); }
    });
    host.querySelectorAll("[data-ts]").forEach(b => b.onclick = () => send(b.dataset.ts, b));
    const all = host.querySelector("[data-all]"); all.onclick = () => { if (confirm(`Email yesterday's summary to all ${R.recipients.length} people now?`)) send(null, all); };
  }
  paint();
};

/* =================================================================== router */
B.render = function (id) {
  if (id === "b-new") renderNew();
  else if (id === "b-orders" || id === "b-desk") renderOrders(id);
  else if (id === "b-dealers") renderDealers();
  else if (id === "b-score") renderScore();
  else if (id === "b-daily") renderDaily();
};
B.resetForUser = function () { ORD = null; ORDERS = null; PREFS = {}; prefsP = null; Object.values(OV).forEach(st => { st.sel.clear(); st.team = ""; st.dealer = ""; st.q = ""; st.lim = 0; }); };
})();
