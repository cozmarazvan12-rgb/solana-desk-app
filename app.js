/* Solana Desk iPhone PWA client v2.0.9 (Liquid Glass obsidian-purple UI + richer chart; keeps v2.0.7 pan + direct Render commands)
   v2.0.3 (MyCoins sparklines, desk status badge, Helius fast lane, rAF-coalesced rendering)
   - zero-cache live lane: self-hosted ntfy (Render) SSE stream (+ initial poll) derived from the #d= path
   - live.json fast lane fallback (GitHub), picks whichever snapshot is newest
   - DexScreener live prices (every ~1s while visible, backed off while hidden)
   - v2.0.2 fluidity: renders coalesced with requestAnimationFrame, lists patched only when
     their HTML changed, renders deferred while the page is scrolling / chart is touched
   - Copy tab (Coins / Profit / Copy list), Home "My Coins"
   - Telegram control (Start / Pause / Sell now by mint)
   - iPhone Add to Home Screen handling of the private #d= link */
(function () {
  "use strict";
  const APP_VERSION = "2.0.19";
  const LS_TOKEN = "desk_app_token";
  const LS_DATA_PATH = "desk_data_path";
  const TG_BOT = "Razz250_bot";
  const RAW_BASE = "https://raw.githubusercontent.com/cozmarazvan12-rgb/solana-desk-app";
  const DEX_BASE = "https://api.dexscreener.com/tokens/v1/solana/";

  // ---------------- private data path / PWA handling ----------------
  function isStandalone() {
    try {
      return window.navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
    } catch (_) { return false; }
  }

  function parseDataPath(input) {
    const s = String(input || "").trim();
    if (!s) return "";
    let m = s.match(/[#&?]d=([A-Za-z0-9_\-]{16,})/);
    if (m) return m[1];
    m = s.match(/\/d\/([A-Za-z0-9_\-]{16,})/);
    if (m) return m[1];
    if (/^[A-Za-z0-9_\-]{16,}$/.test(s)) return s;
    return "";
  }

  function consumeHashParams() {
    const hash = (window.location.hash || "").replace(/^#/, "");
    if (!hash) return;
    const params = new URLSearchParams(hash);
    const d = params.get("d");
    const t = params.get("t");
    if (t) localStorage.setItem(LS_TOKEN, t);
    if (d && parseDataPath(d)) localStorage.setItem(LS_DATA_PATH, parseDataPath(d));
    if (d || t) {
      if (isStandalone()) {
        // installed app: hide the private hash, keep it only in localStorage
        history.replaceState(null, "", window.location.pathname + window.location.search);
      } else if (d) {
        // Safari: keep #d= in the URL so "Add to Home Screen" captures it
        history.replaceState(null, "", window.location.pathname + window.location.search + "#d=" + encodeURIComponent(d));
      }
    }
  }
  consumeHashParams();

  function dataPath() { return localStorage.getItem(LS_DATA_PATH) || ""; }

  // ---------------- state ----------------
  const state = {
    range: "LIVE",
    stateDoc: null, stateTs: 0,
    liveDoc: null, liveTs: 0,
    activity: [],
    chart: { points: [], marks: [] },
    dex: {},          // mint -> { price, symbol }
    dexOkAt: 0,
    seg: "coins",
    lastRender: "",
  };

  const $ = (id) => document.getElementById(id);
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
  function num(v, d) { const n = Number(v); return isFinite(n) ? n : (d || 0); }
  function usd(v) { const n = num(v); return (n < 0 ? "-$" : "$") + Math.abs(n).toFixed(2); }
  function signedUsd(v) { const n = num(v); return (n >= 0 ? "+" : "-") + "$" + Math.abs(n).toFixed(2); }
  function signedPct(v) { const n = num(v); return (n >= 0 ? "+" : "") + n.toFixed(1) + "%"; }
  function priceFmt(v) {
    const n = num(v);
    if (!n) return "$0";
    if (n >= 1) return "$" + n.toFixed(3);
    if (n >= 0.001) return "$" + n.toFixed(5);
    return "$" + n.toPrecision(3);
  }
  const timeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Bucharest", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
  // v2.0.10: exact simulated entry price + entry time (with seconds, Romania time)
  const entryTimeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Bucharest", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  function entryPriceFmt(v) {
    const n = num(v);
    if (!n) return "$0";
    return "$" + n.toLocaleString("en-US", { maximumSignificantDigits: 8, useGrouping: false });
  }
  function entryInfo(p) {
    const parts = [];
    if (num(p.entry_price) > 0) parts.push("entry " + entryPriceFmt(p.entry_price));
    if (num(p.opened_at) > 0) parts.push("intrare " + entryTimeFmt.format(num(p.opened_at) * 1000));
    return parts.join(" · ");
  }

  function cleanLabel(v) {
    if (v === null || v === undefined) return "";
    const s = String(v).trim();
    return /^(null|undefined|none|\?|nan|)$/i.test(s) ? "" : s;
  }
  function shortMint(m) { m = String(m || ""); return m.length > 10 ? m.slice(0, 4) + "..." + m.slice(-4) : (m || "coin"); }
  function coinName(p) {
    const dex = state.dex[p.mint] || {};
    return cleanLabel(p.symbol) || cleanLabel(p.name) || cleanLabel(dex.symbol) || shortMint(p.mint);
  }

  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add("hidden"), 1800);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast(text.length > 40 ? "Command copied" : "Copied: " + text);
    } catch (_) {
      const ta = document.createElement("textarea");
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); toast("Command copied"); } catch (e) { toast(text); }
      document.body.removeChild(ta);
    }
  }

  // ---------------- data sources ----------------
  function dataBase(branch) {
    const d = dataPath();
    if (!d) return null;
    const dp = encodeURIComponent(d);
    return branch ? RAW_BASE + "/" + branch + "/d/" + dp : "./d/" + dp;
  }

  const FETCH_TIMEOUT_MS = 8000;
  async function fetchT(url, opts, ms) {
    opts = Object.assign({}, opts || {});
    if (typeof AbortController === "undefined") return fetch(url, opts);
    const ac = new AbortController();
    const timer = setTimeout(() => { try { ac.abort(); } catch (_) {} }, ms || FETCH_TIMEOUT_MS);
    opts.signal = ac.signal;
    try { return await fetch(url, opts); }
    finally { clearTimeout(timer); }
  }

  async function fetchJsonAny(urls) {
    let lastErr = null;
    for (const u of urls) {
      if (!u) continue;
      try {
        const sep = u.indexOf("?") >= 0 ? "&" : "?";
        const r = await fetchT(u + sep + "t=" + Date.now(), { cache: "no-store" });
        if (r.ok) return await r.json();
        lastErr = new Error("HTTP " + r.status);
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error("no source");
  }

  async function apiGet(path) {
    const t = localStorage.getItem(LS_TOKEN) || "";
    const resp = await fetchT(path, { headers: t ? { Authorization: "Bearer " + t } : {}, cache: "no-store" });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    return resp.json();
  }

  function setOffline(msg) {
    const el = $("offlineBanner");
    if (!msg) { el.classList.add("hidden"); return; }
    el.textContent = msg;
    el.classList.remove("hidden");
  }

  // ---------------- merged view (freshest of state.json / live.json) ----------------
  function freshest() {
    const s = state.stateDoc, l = state.liveDoc;
    if (l && (!s || num(l.ts) > num(s.ts))) return { doc: l, other: s, fromLive: true };
    if (s) return { doc: s, other: l, fromLive: false };
    return { doc: l || {}, other: null, fromLive: !!l };
  }

  function pick(doc, other, key) {
    if (doc && Array.isArray(doc.ntfy_trimmed) && doc.ntfy_trimmed.indexOf(key) >= 0 && other && other[key] !== undefined) {
      // v2.0.4: trimmed ntfy snapshot dropped this bulky field; use the other snapshot's copy
      // unless the other snapshot is older and this is the sold list of a newer trade.
      return other[key];
    }
    if (doc && doc[key] !== undefined) return doc[key];
    if (other && other[key] !== undefined) return other[key];
    return undefined;
  }

  function view() {
    const f = freshest();
    const doc = f.doc, other = f.other;
    const desk = pick(doc, other, "desk") || {};
    const deskState = cleanLabel(pick(doc, other, "desk_state")) || cleanLabel(desk.state) || "paused";
    const mode = String(pick(doc, other, "mode") || "PAPER").toUpperCase();
    let open = pick(doc, other, "open_positions") || pick(doc, other, "positions") || [];
    open = Array.isArray(open) ? open.slice() : [];
    let sold = pick(doc, other, "sold_positions");
    if (!Array.isArray(sold) && other) sold = other.sold_positions;
    sold = Array.isArray(sold) ? sold : [];
    // sold coins vanish from open immediately: drop an open position if the same
    // position id (or mint opened before that sale) shows up as sold in a fresher doc
    const soldById = new Map();
    const soldByMint = new Map();
    for (const sp of sold) {
      if (sp.id !== undefined) soldById.set(sp.id, sp);
      const prev = soldByMint.get(sp.mint);
      if (!prev || num(sp.closed_at) > num(prev.closed_at)) soldByMint.set(sp.mint, sp);
    }
    open = open.filter((p) => {
      if (p.id !== undefined && soldById.has(p.id)) return false;
      const sp = soldByMint.get(p.mint);
      if (sp && p.opened_at !== undefined && num(sp.closed_at) >= num(p.opened_at)) return false;
      return true;
    });
    let profit = pick(doc, other, "profit") || (other && other.profit) || null;
    if (profit && Array.isArray(doc && doc.ntfy_trimmed) && doc.ntfy_trimmed.indexOf("profit_by_trader") >= 0 &&
        !Array.isArray(profit.by_trader) && other && other.profit && Array.isArray(other.profit.by_trader)) {
      profit = Object.assign({}, profit, { by_trader: other.profit.by_trader });
    }
    const copyList = pick(doc, other, "copy_list") || (other && other.copy_list) || [];
    const cash = num(pick(doc, other, "cash_usd") !== undefined ? pick(doc, other, "cash_usd") : pick(doc, other, "free_cash"));
    const equity = num(pick(doc, other, "equity_usd") !== undefined ? pick(doc, other, "equity_usd") : pick(doc, other, "balance"));
    return {
      doc, desk, deskState, mode, open, sold, profit, copyList: Array.isArray(copyList) ? copyList : [],
      cash, equity,
      todayPct: num(pick(doc, other, "today_pct")),
      mult: num(pick(doc, other, "multiplier"), 1) || 1,
      ts: num(doc.ts),
    };
  }

  // live price for a position: DexScreener if fresh, else desk price
  function livePrice(p) {
    const d = state.dex[p.mint];
    if (d && d.price > 0 && Date.now() - state.dexOkAt < 20000) return d.price;
    return num(p.current_price !== undefined ? p.current_price : p.price, num(p.entry_price));
  }
  function posTokens(p) {
    if (p.tokens !== undefined) return num(p.tokens);
    if (p.qty !== undefined) return num(p.qty);
    const px = num(p.entry_price);
    return px > 0 ? num(p.size_usd) / px : 0;
  }
  function posStats(p) {
    const px = livePrice(p);
    const entry = num(p.entry_price);
    const tokens = posTokens(p);
    const value = tokens * px;
    const cost = num(p.size_usd);
    return { px, value, pnl: value - cost, pct: entry > 0 ? ((px - entry) / entry) * 100 : 0 };
  }
  function liveEquity(v) {
    if (!v.open.length) return v.equity;
    // cash + open positions marked at live prices
    let cash = v.cash;
    if (!cash && v.equity) {
      let deskVal = 0;
      for (const p of v.open) deskVal += posTokens(p) * num(p.current_price !== undefined ? p.current_price : p.price, num(p.entry_price));
      cash = v.equity - deskVal;
    }
    let val = 0;
    for (const p of v.open) val += posStats(p).value;
    return cash + val;
  }

  // ---------------- odometer ----------------
  const odo = { text: "", built: false };
  function setOdometer(value) {
    const el = $("balanceVal");
    const text = usd(value);
    if (text === odo.text && odo.built) return;
    const prev = odo.text;
    odo.text = text;
    // rebuild if structure (length / non-digit positions) changed
    const chars = text.split("");
    if (!odo.built || el.children.length !== chars.length) {
      el.innerHTML = "";
      chars.forEach((c) => {
        if (/\d/.test(c)) {
          const d = document.createElement("span");
          d.className = "odo-digit";
          const strip = document.createElement("span");
          strip.className = "odo-strip";
          for (let i = 0; i <= 9; i++) { const s = document.createElement("span"); s.textContent = String(i); strip.appendChild(s); }
          d.appendChild(strip);
          el.appendChild(d);
        } else {
          const s = document.createElement("span");
          s.className = "odo-static";
          s.textContent = c;
          el.appendChild(s);
        }
      });
      odo.built = true;
    }
    chars.forEach((c, i) => {
      const node = el.children[i];
      if (/\d/.test(c)) {
        const strip = node.firstChild;
        const changed = prev && prev[i] !== c;
        strip.style.transition = changed || !prev ? "transform 0.55s cubic-bezier(0.22, 1, 0.36, 1)" : "none";
        strip.style.transform = "translateY(-" + Number(c) * 10 + "%)";
      } else {
        node.textContent = c;
      }
    });
    el.setAttribute("aria-label", text);
  }

  // ---------------- rendering ----------------
  // v2.0.2: only touch the DOM when the generated HTML actually changed, so live ticks
  // that do not alter a list keep its nodes (and any in-progress tap) intact.
  function setHTML(el, html) {
    if (!el) return;
    if (el.__deskHtml === html) return;
    el.__deskHtml = html;
    el.innerHTML = html;
  }
  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  function tgLink(cmd) { return "https://t.me/" + TG_BOT + (cmd ? "?text=" + encodeURIComponent(cmd) : ""); }
  function openTelegram(cmd) {
    const tgUrl = "tg://resolve?domain=" + TG_BOT + (cmd ? "&text=" + encodeURIComponent(cmd) : "");
    const webUrl = "https://t.me/" + TG_BOT + (cmd ? "?text=" + encodeURIComponent(cmd) : "");
    let timer = null;
    const cancel = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      document.removeEventListener("visibilitychange", cancel);
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("blur", cancel);
    };
    document.addEventListener("visibilitychange", cancel);
    window.addEventListener("pagehide", cancel);
    window.addEventListener("blur", cancel);
    timer = setTimeout(() => {
      const hidden = document.hidden;
      cancel();
      if (!hidden) window.location.href = webUrl;
    }, 900);
    window.location.href = tgUrl;
  }

  function tgButton(label, cmd, cls) {
    return '<button class="btn direct-cmd ' + (cls || "") + '" type="button" data-cmd="' + esc(cmd) + '">' + esc(label) + "</button>" +
      '<a class="btn ghost tg-backup" data-tg-cmd="' + esc(cmd) + '" href="' + tgLink(cmd) + '" aria-label="Telegram backup" title="Telegram backup">TG</a>';
  }

  function renderControl(v) {
    const running = v.deskState === "running";
    $("ctrlDot").className = "dot " + (running ? "green" : "grey");
    setText($("ctrlTitle"), running ? "Desk running" : "Desk paused");
    const hold = !running && v.desk && v.desk.buys_paused && v.desk.copy_enabled;
    setText($("ctrlSub"), v.mode + (hold ? " · hold" : "") + " · " + v.open.length + " open");
    const box = $("ctrlActions");
    const html = running
      ? '<div class="tg-pair">' + tgButton("Pause · hold", "pause desk hold", "warn") + "</div>" +
        '<div class="tg-pair">' + tgButton("Pause · sell all", "pause desk sell_all", "danger") + "</div>"
      : '<div class="tg-pair">' + tgButton("Start desk", "start desk", "primary") + "</div>" +
        (v.open.length ? '<div class="tg-pair">' + tgButton("Pause · sell all", "pause desk sell_all", "danger") + "</div>" : "");
    setHTML(box, html);
  }

  // ---------------- v2.0.3 MyCoins sparklines ----------------
  // Per-position price history kept in memory: server "spark" (prices table + entry) merged
  // with live DexScreener ticks, capped at SPARK_CAP points. Pure string building, no layout reads.
  const SPARK_CAP = 48;
  const LIVE_CAP = 40;
  const sparkHist = new Map(); // position key -> { base: sig, basePts: number[], liveTicks: number[] }
  function sparkKey(p) { return String(p.id !== undefined ? p.id : p.mint); }
  function sparkSame(a, b) { return Math.abs(a - b) <= Math.max(a, b) * 1e-9; }
  function sparkPoints(p) {
    const key = sparkKey(p);
    const base = Array.isArray(p.spark) ? p.spark.map(Number).filter((n) => isFinite(n) && n > 0) : [];
    let h = sparkHist.get(key);
    const baseSig = base.join(",");
    if (!h) {
      // older snapshots without "spark": start the line at the entry price
      const e0 = num(p.entry_price);
      h = { base: baseSig, basePts: base.length ? base.slice() : (e0 > 0 ? [e0] : []), liveTicks: [] };
      sparkHist.set(key, h);
    } else if (baseSig && baseSig !== h.base) {
      // v2.0.15: server history advanced -> adopt it, but KEEP live ticks collected in memory
      h.basePts = base.slice();
      h.base = baseSig;
      h.snaps = (h.snaps || 0) + 1;
      const lastB = h.basePts[h.basePts.length - 1];
      while (h.liveTicks.length && lastB > 0 && sparkSame(h.liveTicks[0], lastB)) h.liveTicks.shift();
    }
    const live = livePrice(p);
    const lt = h.liveTicks;
    if (live > 0 && (!lt.length || !sparkSame(lt[lt.length - 1], live))) {
      lt.push(live);
      if (lt.length > LIVE_CAP) lt.splice(0, lt.length - LIVE_CAP);
    }
    let pts = h.basePts.concat(lt);
    if (!pts.length) {
      const e = num(p.entry_price);
      if (e > 0) pts = [e, live > 0 ? live : e];
    }
    if (pts.length === 1) pts.push(pts[0]);
    if (pts.length > SPARK_CAP) pts = pts.slice(pts.length - SPARK_CAP);
    return pts;
  }
  function pruneSparks(open) {
    if (!sparkHist.size) return;
    const keep = new Set(open.map(sparkKey));
    for (const k of Array.from(sparkHist.keys())) if (!keep.has(k)) sparkHist.delete(k);
  }
  let sparkGradSeq = 0;
  function sparkSVG(p) {
    const pts = sparkPoints(p);
    const W = 220, H = 48, pad = 3;
    const entry = num(p.entry_price) > 0 ? num(p.entry_price) : pts[0];
    const up = pts[pts.length - 1] >= entry;
    const col = up ? "#00d35a" : "#ff453a";
    let lo = Math.min.apply(null, pts), hi = Math.max.apply(null, pts);
    lo = Math.min(lo, entry); hi = Math.max(hi, entry);
    const span = hi - lo;
    const n = pts.length;
    const xy = pts.map((v, i) => {
      const x = pad + (n > 1 ? (i * (W - 2 * pad)) / (n - 1) : 0);
      const y = span > 0 ? H - pad - ((v - lo) / span) * (H - 2 * pad) : H / 2;
      return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
    });
    const ey = span > 0 ? Math.round((H - pad - ((entry - lo) / span) * (H - 2 * pad)) * 10) / 10 : H / 2;
    let d = "M " + xy[0][0] + " " + xy[0][1];
    for (let i = 0; i < xy.length - 1; i++) {
      const p0 = xy[Math.max(i - 1, 0)], p1 = xy[i], p2 = xy[i + 1], p3 = xy[Math.min(i + 2, xy.length - 1)];
      const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = p1[1] + (p2[1] - p0[1]) / 6;
      const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = p2[1] - (p3[1] - p1[1]) / 6;
      d += " C " + c1x.toFixed(1) + " " + c1y.toFixed(1) + ", " + c2x.toFixed(1) + " " + c2y.toFixed(1) + ", " + p2[0] + " " + p2[1];
    }
    const last = xy[xy.length - 1];
    const gid = "sg" + (++sparkGradSeq);
    const grid = [12, 24, 36].map((y) =>
      '<line x1="0" x2="' + W + '" y1="' + y + '" y2="' + y + '" stroke="rgba(255,255,255,0.10)" stroke-width="0.6" vector-effect="non-scaling-stroke"/>'
    ).join("");
    return '<svg class="spark ' + (up ? "up" : "down") + '" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="none" width="' + W + '" height="' + H +
      '" aria-hidden="true" focusable="false">' +
      '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + col + '" stop-opacity="0.28"/><stop offset="1" stop-color="' + col + '" stop-opacity="0"/></linearGradient></defs>' +
      grid +
      '<line x1="0" x2="' + W + '" y1="' + ey + '" y2="' + ey + '" stroke="rgba(142,142,147,0.35)" stroke-width="0.6" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/>' +
      '<path d="' + d + " L " + last[0] + " " + H + " L " + xy[0][0] + " " + H + ' Z" fill="url(#' + gid + ')" stroke="none"/>' +
      '<path d="' + d + '" fill="none" stroke="' + col + '" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>' +
      '<circle cx="' + last[0] + '" cy="' + last[1] + '" r="1.6" fill="' + col + '"/></svg>';
  }

  function layoutSparks() {
    const list = $("myCoinsList");
    if (!list) return;
    list.querySelectorAll(".coin-row").forEach((r) => {
      const main = r.querySelector(".coin-main");
      const entry = r.querySelector(".entry-info");
      const spark = r.querySelector(".spark");
      if (!main || !entry || !spark) return;
      const rg = document.createRange();
      rg.selectNodeContents(entry);
      const eb = rg.getBoundingClientRect();
      const mb = main.getBoundingClientRect();
      if (eb.width > 0 && mb.right > eb.right) {
        spark.style.setProperty("--spark-w", Math.max(68, Math.round(mb.right - eb.right)) + "px");
      } else {
        spark.style.removeProperty("--spark-w");
      }
    });
  }

  function openRow(p, withSell, withSpark) {
    const s = posStats(p);
    const name = coinName(p);
    const trader = cleanLabel(p.source_trader);
    const mint = String(p.mint || "");
    const cmd = "sell " + mint;
    const col = s.pnl >= 0 ? "#00d35a" : "#ff453a";
    return '<div class="coin-row" data-mint="' + esc(mint) + '">' +
      '<div class="coin-main"><div><div class="row-title">' + esc(name) + "</div>" +
      '<div class="row-sub">' + usd(p.size_usd) + " · now " + priceFmt(s.px) + (trader ? " · " + esc(trader) : "") + "</div>" +
      '<div class="row-sub entry-info">' + esc(entryInfo(p)) + "</div></div>" +
      '<div class="row-val tabular">' + (withSpark ? sparkSVG(p) : "") + '<div style="color:' + col + '">' + signedUsd(s.pnl) + '</div><div class="row-sub" style="color:' + col + '">' + signedPct(s.pct) + "</div></div></div>" +
      (withSell && mint
        ? '<div class="coin-actions"><button class="btn small danger direct-cmd" type="button" data-cmd="' + esc(cmd) + '">Sell now</button>' +
          '<a class="btn small ghost tg-backup" data-tg-cmd="' + esc(cmd) + '" href="' + tgLink(cmd) + '" aria-label="Telegram backup" title="Telegram backup">TG</a>' +
          (p.link ? '<a class="btn small ghost" href="' + esc(p.link) + '" target="_blank" rel="noopener">Chart</a>' : "") + "</div>"
        : "") +
      "</div>";
  }

  function soldRow(p) {
    const pnl = num(p.pnl_usd);
    const col = pnl >= 0 ? "#00d35a" : "#ff453a";
    const when = p.closed_at ? timeFmt.format(num(p.closed_at) * 1000) : "";
    return '<div class="list-row"><div><div class="row-title">' + esc(coinName(p)) + "</div>" +
      '<div class="row-sub">' + (when ? "ieșire " + esc(when) : "") + (p.exit_reason ? " · " + esc(p.exit_reason) : "") + (cleanLabel(p.source_trader) ? " · " + esc(p.source_trader) : "") + "</div>" +
      '<div class="row-sub entry-info">' + esc(entryInfo(p)) + "</div></div>" +
      '<div class="row-val tabular" style="color:' + col + '">' + signedUsd(pnl) + "</div></div>";
  }

  function renderProfit(v) {
    const pr = v.profit || {};
    let unreal = 0;
    for (const p of v.open) unreal += posStats(p).pnl;
    const realized = num(pr.realized_usd);
    const cells = [
      ["Realized PnL", signedUsd(realized), realized],
      ["Unrealized PnL", signedUsd(unreal), unreal],
      ["Total PnL", signedUsd(realized + unreal), realized + unreal],
      ["Win rate", num(pr.win_rate).toFixed(1) + "%", null],
      ["Closed trades", String(num(pr.closed_trades)), null],
      ["Open trades", String(v.open.length), null],
    ];
    setHTML($("profitGrid"), cells.map((c) =>
      '<div class="profit-cell"><div class="row-sub">' + c[0] + '</div><div class="profit-val tabular"' +
      (c[2] === null ? "" : ' style="color:' + (c[2] >= 0 ? "#00d35a" : "#ff453a") + '"') + ">" + c[1] + "</div></div>").join(""));
    const by = Array.isArray(pr.by_trader) ? pr.by_trader : [];
    setHTML($("profitByTrader"), !by.length
      ? '<div class="empty-row">No copy trades yet</div>'
      : by.map((b) => {
          const tot = num(b.realized_usd) + num(b.unrealized_usd);
          return '<div class="list-row"><div><div class="row-title">' + esc(cleanLabel(b.trader) || "desk") + "</div>" +
            '<div class="row-sub">' + num(b.trades) + " trades · " + num(b.wins) + " wins · realized " + signedUsd(b.realized_usd) + "</div></div>" +
            '<div class="row-val tabular" style="color:' + (tot >= 0 ? "#00d35a" : "#ff453a") + '">' + signedUsd(tot) + "</div></div>";
        }).join(""));
  }

  function renderCopyList(v) {
    const list = v.copyList;
    setText($("copyListCount"), String(list.length));
    const wd = v.desk && v.desk.wallets_date ? String(v.desk.wallets_date) : "";
    setText($("copyListDate"), wd ? "updated " + timeFmt.format(new Date(wd)) : "");
    setHTML($("copyListEl"), !list.length
      ? '<div class="empty-row">No traders yet</div>'
      : list.map((t) => {
          const kept = !!t.kept;
          const pnl = t.pnl_sol === null || t.pnl_sol === undefined ? "" : num(t.pnl_sol).toFixed(1) + " SOL";
          const wl = t.wins !== null && t.wins !== undefined ? num(t.wins) + "W / " + num(t.losses) + "L" : "";
          return '<div class="list-row"><div><div class="row-title">' + (t.rank ? "#" + esc(t.rank) + " " : "") + esc(cleanLabel(t.name) || shortMint(t.address)) + "</div>" +
            '<div class="row-sub">' + esc(shortMint(t.address)) + (wl ? " · " + wl : "") + "</div></div>" +
            '<div class="row-val tabular"><div>' + esc(pnl) + '</div><span class="badge ' + (kept ? "kept" : "top") + '">' + (kept ? "Kept" : "Top 10") + "</span></div></div>";
        }).join(""));
  }

  function activityEntry(r) {
    if (r.kind !== "bought" || !r.mint) return "";
    const v = view();
    const all = [].concat(v.open || [], v.sold || []);
    let best = null, bestGap = 5;
    for (const p of all) {
      if (p.mint !== r.mint || !p.opened_at) continue;
      const gap = Math.abs(num(p.opened_at) - num(r.ts));
      if (gap <= bestGap) { best = p; bestGap = gap; }
    }
    if (best) return entryInfo(best);
    return num(r.ts) > 0 ? "intrare " + entryTimeFmt.format(num(r.ts) * 1000) : "";
  }

  function renderActivity() {
    const act = state.activity || [];
    const html = (rows) => !rows.length
      ? '<div class="empty-row">Nothing yet tonight</div>'
      : rows.map((r) => {
          const ent = activityEntry(r);
          return '<div class="list-row"><div><div class="row-title">' + esc(cleanLabel(r.title) || cleanLabel(r.kind) || "Update") + '</div><div class="row-sub">' +
          esc(r.subtitle || "") + (r.ts ? " · " + esc(timeFmt.format(num(r.ts) * 1000)) : "") + '</div>' +
          (ent ? '<div class="row-sub entry-info">' + esc(ent) + "</div>" : "") + '</div><div class="row-val tabular">' +
          esc(r.value || "") + "</div></div>";
        }).join("");
    setHTML($("homeActivityList"), html(act.slice(0, 5)));
    setHTML($("fullActivityList"), html(act));
  }

  // v2.0.3: unmistakable desk status badge (header + home status row)
  const DESK_STATUS = {
    running: ["ACTIV · RUNNING", "running"],
    paused: ["PAUZĂ · PAUSED", "paused"],
    stopped: ["OPRIT · STOPPED", "stopped"],
  };
  function renderDeskStatus(v) {
    const st = String(v.deskState || "").toLowerCase();
    const key = st === "running" ? "running" : st === "stopped" ? "stopped" : "paused";
    const [label, cls] = DESK_STATUS[key];
    for (const id of ["deskStatePill", "navDeskState", "navDeskStateInline"]) {
      const el = $(id);
      if (!el) continue;
      setText(el, label);
      const base = id === "navDeskStateInline"
        ? "desk-status-badge nav-status nav-status-inline"
        : (id === "navDeskState" ? "desk-status-badge nav-status" : "desk-state-pill desk-status-badge");
      const cn = base + " st-" + cls;
      if (el.className !== cn) el.className = cn;
      if (el.dataset.state !== key) el.dataset.state = key;
    }
  }

  // ---------------- v2.0.18 Trading Mode card (purely reactive to desk mode) ----------------
  function modeLimitsText(v) {
    const f = freshest();
    const ll = pick(f.doc, f.other, "live_limits");
    const fallback = "Limite LIVE: $500 buget · $20–$50/trade · stop -$150/zi";
    if (!ll || typeof ll !== "object") return fallback;
    const b = num(ll.budget_usd), t = num(ll.ticket_usd), mn = num(ll.min_buy_usd), cap = num(ll.daily_loss_cap_usd);
    if (!(b > 0) || !(t > 0)) return fallback;
    const fmt = (x) => "$" + (Math.round(x * 100) / 100);
    const range = mn > 0 ? fmt(mn) + "–" + fmt(t) : fmt(t);
    return "Limite LIVE: " + fmt(b) + " buget · " + range + "/trade · stop -" + fmt(cap > 0 ? cap : 150) + "/zi";
  }

  function renderModeCard(v) {
    const card = $("modeCard");
    if (!card) return;
    const live = v.mode === "LIVE";
    card.classList.toggle("mode-card-live", live);
    const pill = $("modeCardPill");
    setText(pill, live ? "● LIVE · bani reali" : "PAPER · simulare");
    pill.classList.toggle("live-pill", live);
    const sp = $("modeSegPaper"), sl = $("modeSegLive");
    sp.className = "seg-btn" + (live ? "" : " active paper-active");
    sl.className = "seg-btn" + (live ? " active live-active" : "");
    const dot = $("modeStatusDot");
    dot.className = "dot" + (live ? " red glow-red" : "");
    dot.style.background = live ? "" : "var(--yellow)";
    $("modeStatusTxt").innerHTML = live
      ? "Desk-ul tranzacționează pe <b>LIVE</b> cu SOL real din wallet-ul Desk Bot."
      : "Desk-ul rulează pe <b>PAPER</b> — doar simulare, fără bani reali.";
    $("modeForm").classList.toggle("hidden", live);
    $("modeSwitchPaper").classList.toggle("hidden", !live);
    $("modeNote").innerHTML = live
      ? "1 tap și revii imediat pe PAPER (simulare, fără bani reali). Pozițiile LIVE deschise rămân gestionate până le vinzi."
      : "Scrie <b>live</b> în căsuță ca să activezi butonul. Pe LIVE se folosesc bani reali.";
    setText($("modeLimits"), modeLimitsText(v));
    syncModeInput();
  }

  function syncModeInput() {
    const inp = $("modeLiveInput"), btn = $("modeStartLive");
    if (!inp || !btn) return;
    const ready = inp.value.trim().toLowerCase() === "live";
    inp.classList.toggle("typed", ready);
    btn.disabled = !ready;
    btn.classList.toggle("ready", ready);
  }

  function bindModeCard() {
    const inp = $("modeLiveInput"), start = $("modeStartLive"), back = $("modeSwitchPaper");
    if (!inp || !start || !back) return;
    inp.addEventListener("input", syncModeInput);
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter" && !start.disabled) { e.preventDefault(); start.click(); } });
    start.addEventListener("click", async () => {
      if (inp.value.trim().toLowerCase() !== "live") return;
      inp.value = "";
      syncModeInput();
      // The card only changes when the desk reports the new mode in its live snapshot.
      await sendDirectCmd("set_mode LIVE LIVE", start);
    });
    back.addEventListener("click", async () => {
      await sendDirectCmd("set_mode PAPER", back);
    });
    syncModeInput();
  }

  // v2.0.19: read-only Solana congestion indicator
  const networkTimeFmt = new Intl.DateTimeFormat("ro-RO", { timeZone: "Europe/Bucharest", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  function renderNetwork() {
    const card = $("networkCard");
    if (!card) return;
    const candidates = [state.stateDoc, state.liveDoc]
      .map(d => d && d.network_congestion)
      .filter(d => d && typeof d === "object");
    candidates.sort((a, b) => num(b.updated_at) - num(a.updated_at));
    const n = candidates[0];
    const labels = { calm: "Liniștită", busy: "Aglomerată", very_busy: "Foarte aglomerată" };
    const ts = n ? num(n.updated_at) : 0;
    const age = ts ? Math.max(0, Math.floor(Date.now() / 1000 - ts)) : 0;
    let level = n && labels[n.level] ? n.level : "unknown";
    let label = level === "unknown" ? "Date indisponibile" : labels[level];
    if (n && ts && age > 90) { level = "unknown"; label = "Date vechi"; }
    card.className = "card network-card net-" + level.replace("_", "-");
    setText($("networkStatus"), label);
    if (!n || level === "unknown" || n.priority_fee_lamports == null) {
      setText($("networkFee"), "—");
      setText($("networkShare"), "Estimare după taxele rețelei");
      setText($("networkUpdated"), ts ? "Ultima actualizare " + networkTimeFmt.format(ts * 1000) : "Se așteaptă date");
      return;
    }
    const sol = num(n.priority_fee_lamports) / 1e9;
    setText($("networkFee"), "≈ " + sol.toLocaleString("ro-RO", { maximumSignificantDigits: 3 }) + " SOL/tranzacție");
    setText($("networkShare"), num(n.nonzero_slots) + " din " + num(n.total_slots) + " sloturi cu taxe");
    setText($("networkUpdated"), "Actualizat la " + networkTimeFmt.format(ts * 1000));
  }

  function render() {
    if (!state.stateDoc && !state.liveDoc) return;
    const v = view();
    const eq = liveEquity(v);

    setOdometer(eq);
    setText($("navBalance"), usd(eq));
    // today% recomputed from live equity against the desk's implied start balance
    let pct = v.todayPct;
    const startBal = v.mult > 0 ? v.equity / v.mult : 0;
    if (startBal > 0) pct = ((eq - startBal) / startBal) * 100;
    const pctStr = (pct >= 0 ? "+" : "") + pct.toFixed(2) + "%";
    const pctEl = $("todayPct");
    setText(pctEl, pctStr);
    pctEl.classList.toggle("neg", pct < 0);
    const navPctEl = $("navPct");
    if (navPctEl) {
      setText(navPctEl, pctStr);
      navPctEl.classList.toggle("neg", pct < 0);
    }
    const liveMult = startBal > 0 ? eq / startBal : v.mult;
    const multStr = liveMult.toFixed(2) + "×";
    setText($("multPill"), multStr);
    const navMultEl = $("navMult");
    if (navMultEl) {
      setText(navMultEl, multStr);
      navMultEl.classList.toggle("mult-neg", liveMult < 1);
    }
    renderDeskStatus(v);
    // v2.0.18: header pill always visible — yellow PAPER, red "● LIVE" in LIVE mode
    const isLiveMode = v.mode === "LIVE";
    [$("paperPill"), $("navPaper")].forEach((pill) => {
      if (!pill) return;
      pill.classList.remove("hidden");
      setText(pill, isLiveMode ? "● LIVE" : "PAPER");
      pill.classList.toggle("live-pill", isLiveMode);
    });
    renderModeCard(v);
    $("livePxPill").classList.toggle("hidden", !(v.open.length && Date.now() - state.dexOkAt < 10000));

    const s = state.stateDoc || v.doc;
    setText($("accHandle"), s.fomo_handle || "--");
    setText($("accMode"), v.mode);
    const accModeEl = $("accMode");
    if (accModeEl) { accModeEl.classList.toggle("mode-live-txt", v.mode === "LIVE"); accModeEl.classList.toggle("mode-paper-txt", v.mode !== "LIVE"); }
    setText($("accCash"), usd(v.cash));
    setText($("accPlan"), (v.desk && v.desk.plan) || "B");
    // v2.0.2 metadata only (no visible change): active RPC provider label + Telegram trade alerts status
    const meta = $("tab-account");
    if (meta) {
      const rpc = cleanLabel(pick(v.doc, freshest().other, "rpc")) || cleanLabel(v.desk && v.desk.rpc_label);
      if (rpc && /^[a-z_]{2,16}$/.test(rpc)) meta.dataset.rpc = rpc; else delete meta.dataset.rpc;
      const ta = pick(v.doc, freshest().other, "telegram_trade_alerts");
      if (ta && typeof ta === "object" && ta.status) meta.dataset.tgTradeAlerts = String(ta.status).slice(0, 20);
      else delete meta.dataset.tgTradeAlerts;
    }

    renderControl(v);
    renderNetwork();

    // Home: My Coins (open only)
    setText($("myCoinsCount"), String(v.open.length));
    pruneSparks(v.open);
    setHTML($("myCoinsList"), v.open.length ? v.open.map((p) => openRow(p, true, true)).join("") : '<div class="empty-row">No open positions</div>');
    layoutSparks();

    // Copy -> Coins
    setText($("copyOpenCount"), String(v.open.length));
    setHTML($("copyOpenList"), v.open.length ? v.open.map((p) => openRow(p, true)).join("") : '<div class="empty-row">No open positions</div>');
    setHTML($("copySoldList"), v.sold.length ? v.sold.map(soldRow).join("") : '<div class="empty-row">No sold coins yet</div>');

    renderProfit(v);
    renderCopyList(v);
    renderActivity();

    // live chart tail follows live equity
    if (v.open.length && Date.now() - state.dexOkAt < 20000) window.DeskChart.setLiveValue(eq);
    else if (!v.open.length) window.DeskChart.setLiveValue(v.equity);
  }

  // ---------------- v2.0.2 render scheduler ----------------
  // Incoming SSE messages, ntfy polls, GitHub polls and DexScreener prices can all land
  // within the same frame. They now mark the view dirty and render once per animation
  // frame; while the user is scrolling or touching the chart the render waits until idle.
  const ui = { raf: 0, dirty: false, scrolling: false, scrollTimer: null, lastRenderAt: 0 };
  const raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : (fn) => setTimeout(fn, 16);

  function chartBusy() {
    try { return !!(window.DeskChart && window.DeskChart.isInteracting && window.DeskChart.isInteracting()); } catch (_) { return false; }
  }
  function flushRender() {
    ui.raf = 0;
    if (!ui.dirty) return;
    if (document.hidden) return;               // render once on resume instead
    if (ui.scrolling || chartBusy()) {
      // wait for idle without spinning animation frames
      clearTimeout(ui.idleTimer);
      ui.idleTimer = setTimeout(() => { ui.idleTimer = null; if (ui.dirty && !ui.raf) ui.raf = raf(flushRender); }, 120);
      return;
    }
    ui.dirty = false;
    ui.lastRenderAt = Date.now();
    render();
  }
  function scheduleRender() {
    ui.dirty = true;
    if (!ui.raf) ui.raf = raf(flushRender);
  }
  // v2.0.13: show the balance + live meta beside the top-left avatar while the main balance is scrolled away
  function updateNavBalance() {
    const wrap = $("navBalanceWrap");
    const navBal = $("navBalance");
    const block = document.querySelector("#tab-home .balance-block");
    const nav = document.querySelector(".navbar");
    if (!wrap || !block) return;
    const homeActive = !!document.querySelector("#tab-home.active");
    const navBottom = nav ? nav.getBoundingClientRect().bottom : 0;
    const rect = block.getBoundingClientRect();
    const away = homeActive ? rect.bottom <= navBottom + 2 : (window.scrollY || document.documentElement.scrollTop || 0) > 40;
    if (wrap.classList.contains("show") !== away) wrap.classList.toggle("show", away);
    wrap.setAttribute("aria-hidden", away ? "false" : "true");
    if (navBal) {
      if (navBal.classList.contains("show") !== away) navBal.classList.toggle("show", away);
      navBal.setAttribute("aria-hidden", away ? "false" : "true");
    }
    if (nav && nav.classList.contains("has-nav-bal") !== away) nav.classList.toggle("has-nav-bal", away);
    if (document.body.classList.contains("has-nav-bal") !== away) document.body.classList.toggle("has-nav-bal", away);
  }
  window.addEventListener("scroll", updateNavBalance, { passive: true });
  window.addEventListener("resize", () => { updateNavBalance(); layoutSparks(); });
  window.addEventListener("orientationchange", () => setTimeout(() => { updateNavBalance(); layoutSparks(); }, 80));
  document.addEventListener("click", () => setTimeout(updateNavBalance, 0));

  window.addEventListener("scroll", () => {
    ui.scrolling = true;
    clearTimeout(ui.scrollTimer);
    ui.scrollTimer = setTimeout(() => { ui.scrolling = false; if (ui.dirty) scheduleRender(); }, 140);
  }, { passive: true });

  // ---------------- polling ----------------
  const busy = { poll: false, live: false, dex: false, ntfy: false };

  async function poll() {
    if (busy.poll) return;
    busy.poll = true;
    try {
      const base = dataBase();
      if (base) {
        const remote = dataBase("data");
        const [st, ch, act] = await Promise.all([
          fetchJsonAny([remote + "/state.json", dataBase("live") + "/state.json"]),
          fetchJsonAny([remote + "/chart.json"]),
          fetchJsonAny([remote + "/activity.json"]),
        ]);
        state.stateDoc = st;
        state.stateTs = num(st.ts);
        state.chart = ch || state.chart;
        state.activity = (act && act.rows) || [];
        window.DeskChart.setData(state.chart.points, state.chart.marks);
      } else if (localStorage.getItem(LS_TOKEN)) {
        const [st, ch, act] = await Promise.all([apiGet("/api/state"), apiGet("/api/chart?range=ALL"), apiGet("/api/activity")]);
        state.stateDoc = st;
        state.chart = ch;
        state.activity = act.rows || [];
        window.DeskChart.setData(ch.points, ch.marks);
      } else {
        return;
      }
      setOffline("");
      scheduleRender();
    } catch (err) {
      if (!state.liveDoc) setOffline("Desk offline · retrying…");
    } finally {
      busy.poll = false;
    }
  }

  // v2.0.4: expand a compact ntfy snapshot (columnar positions, duplicated open_positions
  // omitted, Chart link / spark omitted) back into the normal live.json shape. Missing spark
  // keeps the sparkline history already held in memory (sparkPoints), missing link is rebuilt.
  function coinLink(mint) {
    return "https://fomo.family/coin?address=" + encodeURIComponent(mint) + "&chainId=1399811149&r=Razva250&source=share_link";
  }
  function expandCompactLive(live) {
    if (!live || typeof live !== "object") return live;
    const trimmed = Array.isArray(live.ntfy_trimmed) ? live.ntfy_trimmed : [];
    if (trimmed.indexOf("positions_compact") < 0) return live;
    const out = Object.assign({}, live);
    const cols = Array.isArray(live.positions_cols) ? live.positions_cols : null;
    const list = Array.isArray(live.positions) ? live.positions : [];
    out.positions = list.map((row) => {
      let p = row;
      if (cols && Array.isArray(row)) {
        p = {};
        cols.forEach((c, i) => { if (row[i] !== null && row[i] !== undefined) p[c] = row[i]; });
      } else if (row && typeof row === "object") {
        p = Object.assign({}, row);
      }
      if (p && typeof p === "object") {
        if (p.price === undefined && p.current_price !== undefined) p.price = p.current_price;
        if (p.qty === undefined && p.tokens !== undefined) p.qty = p.tokens;
        if (!p.link && p.mint) p.link = coinLink(p.mint);
      }
      return p;
    });
    out.open_positions = out.positions;
    return out;
  }

  // Apply a live snapshot only if it is not older than the one already shown.
  function acceptLive(live, src) {
    if (!live || typeof live !== "object") return false;
    live = expandCompactLive(live);
    const ts = num(live.ts);
    if (state.liveDoc && ts && ts < num(state.liveDoc.ts) - 0.001) return false;
    state.liveDoc = live;
    state.liveTs = ts;
    state.liveSrc = src;
    state.liveArrivedAt = Date.now();
    if (Array.isArray(live.chart_points)) window.DeskChart.mergeRecent(live.chart_points);
    handleCmdAck(live.cmd_ack);
    setOffline("");
    scheduleRender();
    return true;
  }

  async function pollLiveFast(force) {
    if ((document.hidden && !force) || busy.live) return;
    busy.live = true;
    try {
      let live = null;
      const base = dataBase();
      if (base) live = await fetchJsonAny([dataBase("data") + "/live.json", dataBase("live") + "/live.json"]);
      else if (localStorage.getItem(LS_TOKEN)) live = await apiGet("/api/live");
      // While the zero-cache ntfy lane is healthy, ignore the CDN-cached GitHub copy
      // (it can be minutes old). Use it only as a fallback when ntfy is silent.
      const ntfyFresh = lane.topic && lane.lastMsgAt && Date.now() - lane.lastMsgAt < 45000;
      const waitingForNtfy = lane.topic && !lane.failed && Date.now() - lane.startedAt < 6000;
      if (force || (!ntfyFresh && !waitingForNtfy)) acceptLive(live, "github");
    } catch (_) {}
    finally { busy.live = false; }
  }

  // ---------------- v2.0.1 zero-cache live lane (ntfy SSE, self-hosted on Render since v2.0.5) ----------------
  const NTFY_BASE = "https://sd-ntfy-eu.onrender.com";
  const lane = { topic: "", es: null, ok: false, lastMsgAt: 0, retry: 0, retryTimer: null, startedAt: Date.now(), failed: false };

  async function sha256Hex(text) {
    if (window.crypto && crypto.subtle && window.TextEncoder) {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
    }
    return sha256Fallback(text);
  }

  // Tiny pure-JS SHA-256 fallback (only used if Web Crypto is unavailable)
  function sha256Fallback(ascii) {
    function rr(n, x) { return (x >>> n) | (x << (32 - n)); }
    const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
    const H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const bytes = Array.from(new TextEncoder().encode(ascii));
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (let i = 7; i >= 0; i--) bytes.push(Math.floor(bitLen / Math.pow(2, i * 8)) & 0xff);
    for (let off = 0; off < bytes.length; off += 64) {
      const w = new Array(64);
      for (let i = 0; i < 16; i++) w[i] = (bytes[off + i*4] << 24) | (bytes[off + i*4+1] << 16) | (bytes[off + i*4+2] << 8) | bytes[off + i*4+3];
      for (let i = 16; i < 64; i++) {
        const s0 = rr(7, w[i-15]) ^ rr(18, w[i-15]) ^ (w[i-15] >>> 3);
        const s1 = rr(17, w[i-2]) ^ rr(19, w[i-2]) ^ (w[i-2] >>> 10);
        w[i] = (w[i-16] + s0 + w[i-7] + s1) | 0;
      }
      let [a,b,c,d,e,f,g,h] = H;
      for (let i = 0; i < 64; i++) {
        const S1 = rr(6, e) ^ rr(11, e) ^ rr(25, e);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + w[i]) | 0;
        const S0 = rr(2, a) ^ rr(13, a) ^ rr(22, a);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      [a,b,c,d,e,f,g,h].forEach((v, i) => { H[i] = (H[i] + v) | 0; });
    }
    return H.map((v) => (v >>> 0).toString(16).padStart(8, "0")).join("");
  }

  async function liveTopic(d) {
    if (!d) return "";
    return "sd-" + (await sha256Hex("solana-desk-live:" + d)).slice(0, 28);
  }

  // ---------------- v2.0.7 direct instant commands over Render ntfy ----------------
  const cmdState = { inFlight: new Set(), pendingNonces: new Map(), seenAcks: new Set() };

  async function cmdTopic(d) {
    if (!d) return "";
    return "sd-cmd-" + (await sha256Hex("solana-desk-cmd:" + d)).slice(0, 28);
  }

  function randomHex(bytesLen) {
    const arr = new Uint8Array(bytesLen || 8);
    if (window.crypto && crypto.getRandomValues) {
      crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(arr).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function signCmd(d, cmd) {
    const clean = String(cmd || "").trim().replace(/\s+/g, " ");
    const ts = Math.floor(Date.now() / 1000);
    const nonce = randomHex(8);
    const key = await sha256Hex("solana-desk-cmd-key:" + d);
    const sig = await sha256Hex(key + ":" + clean + ":" + ts + ":" + nonce + ":" + key);
    return { v: 1, cmd: clean, ts: ts, nonce: nonce, sig: sig };
  }

  function handleCmdAck(ack) {
    if (!ack || typeof ack !== "object" || !ack.nonce) return;
    const nonce = String(ack.nonce);
    if (cmdState.seenAcks.has(nonce)) return;
    if (!cmdState.pendingNonces.has(nonce)) return;
    cmdState.seenAcks.add(nonce);
    const meta = cmdState.pendingNonces.get(nonce);
    cmdState.pendingNonces.delete(nonce);
    const rtt = meta ? Math.max(1, Date.now() - meta.sentAt) : 0;
    const msg = cleanLabel(ack.msg) || "Done";
    toast(rtt ? msg + " (" + rtt + "ms)" : msg);
  }

  async function sendDirectCmd(cmd, btnEl) {
    const clean = String(cmd || "").trim().replace(/\s+/g, " ");
    if (!clean) return false;
    const d = dataPath();
    if (!d) { toast("Desk not connected"); return false; }
    if (cmdState.inFlight.has(clean)) return false;
    cmdState.inFlight.add(clean);
    const origLabel = btnEl ? btnEl.textContent : "";
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.classList.add("is-busy");
      btnEl.textContent = "Sending...";
    }
    try {
      const topic = await cmdTopic(d);
      const payload = await signCmd(d, clean);
      cmdState.pendingNonces.set(payload.nonce, { cmd: clean, sentAt: Date.now() });
      const r = await fetchT(NTFY_BASE + "/" + topic, {
        method: "POST",
        headers: { "Content-Type": "text/plain", "Title": "cmd" },
        body: JSON.stringify(payload),
      }, 6000);
      if (!r.ok) throw new Error("HTTP " + r.status);
      if (btnEl) {
        btnEl.classList.remove("is-busy");
        btnEl.classList.add("is-sent");
        btnEl.textContent = "Sent ✓";
      }
      toast("Command sent...");
      setTimeout(() => {
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.classList.remove("is-sent");
          if (origLabel) btnEl.textContent = origLabel;
        }
        cmdState.inFlight.delete(clean);
        if (btnEl && btnEl.id === "modeStartLive") syncModeInput(); // v2.0.18: stays disabled until "live" is typed again
      }, 1200);
      return true;
    } catch (_) {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.classList.remove("is-busy", "is-sent");
        if (origLabel) btnEl.textContent = origLabel;
      }
      cmdState.inFlight.delete(clean);
      if (btnEl && btnEl.id === "modeStartLive") syncModeInput();
      toast("Direct send failed — tap TG backup");
      return false;
    }
  }

  async function ntfyEventToLive(ev) {
    if (!ev || (ev.event && ev.event !== "message")) return null;
    let text = ev.message || "";
    if (ev.attachment && ev.attachment.url) {
      try {
        const r = await fetchT(ev.attachment.url, { cache: "no-store" });
        if (r.ok) text = await r.text();
      } catch (_) { return null; }
    }
    try { const doc = JSON.parse(text); return doc && typeof doc === "object" ? doc : null; } catch (_) { return null; }
  }

  async function pollNtfyOnce() {
    if (!lane.topic || busy.ntfy) return;
    busy.ntfy = true;
    try {
      const r = await fetchT(NTFY_BASE + "/" + lane.topic + "/json?poll=1&since=10m", { cache: "no-store" });
      if (!r.ok) return;
      const lines = (await r.text()).split("\n").filter(Boolean);
      const evs = [];
      for (const line of lines) {
        let ev; try { ev = JSON.parse(line); } catch (_) { continue; }
        if (ev && (!ev.event || ev.event === "message")) evs.push(ev);
      }
      // v2.0.4: newest first; stop at the first decodable snapshot (at most 3 attachment downloads)
      let best = null;
      let tries = 0;
      for (let i = evs.length - 1; i >= 0 && !best && tries < 3; i--) {
        if (evs[i].attachment) tries++;
        const doc = await ntfyEventToLive(evs[i]);
        if (doc) best = doc;
      }
      if (best) {
        lane.lastMsgAt = Date.now();
        acceptLive(best, "ntfy-poll");
      } else if (evs.length) {
        // messages exist but none could be decoded: do not pretend the lane is healthy
        lane.failed = true;
      }
    } catch (_) {}
    finally { busy.ntfy = false; }
  }

  function closeStream() {
    if (lane.es) { try { lane.es.close(); } catch (_) {} lane.es = null; }
    lane.ok = false;
  }

  function connectStream() {
    if (!lane.topic || typeof EventSource === "undefined" || document.hidden) return;
    // never stack streams: an open or still-connecting EventSource is reused
    if (lane.es && lane.es.readyState !== 2) return;
    closeStream();
    clearTimeout(lane.retryTimer);
    let es;
    try { es = new EventSource(NTFY_BASE + "/" + lane.topic + "/sse?since=30s"); } catch (_) { return; }
    lane.es = es;
    lane.connectedAt = Date.now();
    es.onopen = () => { lane.ok = true; lane.retry = 0; lane.lastKeepAt = Date.now(); };
    es.onmessage = (m) => {
      let ev; try { ev = JSON.parse(m.data); } catch (_) { return; }
      if (ev.event === "open" || ev.event === "keepalive") { lane.ok = true; lane.lastKeepAt = Date.now(); return; }
      // v2.0.4: serialize decoding (attachment downloads) in arrival order
      lane.chain = (lane.chain || Promise.resolve()).then(async () => {
        if (lane.es !== es) return;
        const doc = await ntfyEventToLive(ev);
        if (doc) { lane.lastMsgAt = Date.now(); lane.ok = true; lane.failed = false; acceptLive(doc, "sse"); }
      }).catch(() => {});
    };
    es.onerror = () => {
      lane.ok = false;
      if (lane.es !== es) return;
      // EventSource reconnects itself while CONNECTING; if CLOSED, reconnect with backoff
      if (es.readyState === 2) {
        closeStream();
        clearTimeout(lane.retryTimer);
        const wait = Math.min(15000, 1000 * Math.pow(2, lane.retry++));
        lane.retryTimer = setTimeout(() => { connectStream(); pollNtfyOnce(); }, wait);
      }
    };
  }

  async function startLiveLane() {
    lane.topic = await liveTopic(dataPath());
    if (!lane.topic) return;
    await pollNtfyOnce();
    connectStream();
    // safety net: if the stream is silent for >45s (heartbeat is 20s) or broken, poll once
    setInterval(() => {
      if (document.hidden) return;
      if (!lane.es || !lane.ok || Date.now() - lane.lastMsgAt > 45000) { pollNtfyOnce(); if (!lane.es) connectStream(); }
    }, 10000);
    // resume handling lives in one place (resumeLive) so visibilitychange + pageshow
    // firing together on iPhone cannot open two streams or double-poll.
  }

  let resumeTimer = null;
  function resumeLive() {
    if (document.hidden) return;
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => {
      if (document.hidden) return;
      closeStream();                 // v2.0.4: never keep a possibly dead stream after background
      clearTimeout(lane.retryTimer);
      lane.retry = 0;
      connectStream();
      pollNtfyOnce();
      pollLiveFast(true);            // fresh live.json right away (acceptLive keeps the newest ts)
      // let the stream deliver first; refresh fallbacks on the next frames, not synchronously
      raf(() => { pollLiveFast(); pollDex(); });
      setTimeout(() => { if (!document.hidden) poll(); }, 300);
      if (ui.dirty) scheduleRender();
    }, 50);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { closeStream(); }
    else resumeLive();
  });
  window.addEventListener("pageshow", () => { if (!document.hidden) resumeLive(); });
  window.addEventListener("focus", () => { if (!document.hidden) resumeLive(); });
  // v2.0.4 watchdog: iOS may suspend the SSE stream without an error. If no message or
  // keepalive arrived for 50s while visible, reconnect cleanly and refetch.
  setInterval(() => {
    if (document.hidden || !lane.topic) return;
    const last = Math.max(lane.lastMsgAt || 0, lane.lastKeepAt || 0, lane.connectedAt || 0);
    if (lane.es && last && Date.now() - last > 50000) { resumeLive(); }
  }, 15000);

  async function pollDex() {
    if (document.hidden || busy.dex) return;
    if (!state.stateDoc && !state.liveDoc) return;
    const v = view();
    const mints = Array.from(new Set(v.open.map((p) => p.mint).filter(Boolean)));
    if (!mints.length) return;
    try {
      busy.dex = true;
      const r = await fetchT(DEX_BASE + mints.slice(0, 30).map(encodeURIComponent).join(","), { cache: "no-store" });
      if (!r.ok) return;
      const data = await r.json();
      const pairs = Array.isArray(data) ? data : (data && Array.isArray(data.pairs) ? data.pairs : []);
      const best = {};
      for (const pr of pairs) {
        const px = Number(pr.priceUsd);
        if (!isFinite(px) || px <= 0) continue;
        const liq = pr.liquidity && Number(pr.liquidity.usd) || 0;
        for (const tok of [pr.baseToken, pr.quoteToken]) {
          if (!tok || !tok.address || mints.indexOf(tok.address) < 0) continue;
          // price of the token: if it is the quote token, invert via priceNative is unreliable; only use base token price
          if (tok !== pr.baseToken) continue;
          if (!best[tok.address] || liq > best[tok.address].liq) best[tok.address] = { price: px, symbol: cleanLabel(tok.symbol), liq };
        }
      }
      if (Object.keys(best).length) {
        let changed = false;
        for (const m of Object.keys(best)) {
          const prev = state.dex[m];
          if (!prev || prev.price !== best[m].price || prev.symbol !== best[m].symbol) changed = true;
        }
        const wasStale = Date.now() - state.dexOkAt >= 10000;
        Object.assign(state.dex, best);
        state.dexOkAt = Date.now();
        if (changed || wasStale) scheduleRender();
      }
    } catch (_) {}
    finally { busy.dex = false; }
  }

  // ---------------- UI events ----------------
  function switchTab(name) {
    document.querySelectorAll(".tab-view").forEach((el) => el.classList.remove("active"));
    document.querySelectorAll(".tab-btn").forEach((el) => el.classList.remove("active"));
    const v = $("tab-" + name);
    if (v) v.classList.add("active");
    const b = document.querySelector('.tab-btn[data-tab="' + name + '"]');
    if (b) b.classList.add("active");
    if (name === "home") window.DeskChart.redraw();
    window.scrollTo(0, 0);
  }
  document.querySelectorAll(".tab-btn").forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.tab)));
  document.querySelectorAll("[data-goto]").forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.goto)));
  $("avatarBtn").addEventListener("click", () => switchTab("account"));
  if ($("bellBtn")) $("bellBtn").addEventListener("click", (e) => { e.preventDefault(); openTelegram(""); });

  document.querySelectorAll(".seg-btn").forEach((btn) =>
    btn.addEventListener("click", () => {
      document.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".seg-view").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.seg = btn.dataset.seg;
      $("seg-" + state.seg).classList.add("active");
    })
  );

  document.querySelectorAll(".range-btn").forEach((btn) =>
    btn.addEventListener("click", () => {
      document.querySelectorAll(".range-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.range = btn.dataset.range;
      window.DeskChart.setRange(state.range);
    })
  );

  bindModeCard();

  document.addEventListener("click", (e) => {
    const tgA = e.target.closest && e.target.closest(".tg-backup");
    if (tgA) {
      e.preventDefault();
      openTelegram(tgA.getAttribute("data-tg-cmd") || "");
      return;
    }
    const direct = e.target.closest && e.target.closest(".direct-cmd");
    if (direct) {
      e.preventDefault();
      sendDirectCmd(direct.dataset.cmd || "", direct);
      return;
    }
    const b = e.target.closest && e.target.closest(".copy-cmd");
    if (b) { e.preventDefault(); copyText(b.dataset.cmd || ""); }
  });

  window.addEventListener("orientationchange", () => {
    setTimeout(() => { try { window.DeskChart.redraw(); } catch (_) {} }, 150);
  });

  // ---------------- onboarding ----------------
  function showOnboarding() {
    $("onboard").classList.remove("hidden");
    const input = $("onboardInput");
    const connect = () => {
      const d = parseDataPath(input.value);
      if (!d) { $("onboardErr").classList.remove("hidden"); return; }
      localStorage.setItem(LS_DATA_PATH, d);
      // replaceState never navigates, so the reload below cannot race with it (iOS Safari)
      try {
        if (isStandalone()) history.replaceState(null, "", location.pathname);
        else history.replaceState(null, "", location.pathname + location.search + "#d=" + encodeURIComponent(d));
      } catch (_) {}
      location.reload();
    };
    $("onboardBtn").addEventListener("click", connect);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") connect(); });
  }

  // ---------------- service worker (auto-reload once on new version) ----------------
  if ("serviceWorker" in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register("sw.js").then((reg) => { try { reg.update(); } catch (_) {} }).catch(() => {});
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      // First install (page had no controller yet): the page already runs the latest
      // network files, so do NOT reload. Only reload once when an UPDATED worker takes over.
      if (!hadController || reloaded) return;
      reloaded = true;
      let seen = null;
      try { seen = sessionStorage.getItem("sw_reloaded"); } catch (_) { return; }
      if (seen !== APP_VERSION) {
        try { sessionStorage.setItem("sw_reloaded", APP_VERSION); } catch (_) { return; }
        location.reload();
      }
    });
  }

  window.DeskChart.mount($("balanceChart"));
  window.DeskChart.setRange("LIVE");

  if (!dataPath() && !localStorage.getItem(LS_TOKEN)) {
    showOnboarding();
  } else {
    poll();
    pollLiveFast();
    startLiveLane();
    // v2.0.2 self-scheduling loops (one timer each, never stacked):
    //  - full snapshots every 15s visible / 60s hidden
    //  - GitHub live.json fallback every 4s while the ntfy lane is healthy (it is ignored then),
    //    every 2s when ntfy is silent, 20s while hidden
    //  - DexScreener prices every 1s visible / 15s hidden
    const laneHealthy = () => lane.topic && lane.lastMsgAt && Date.now() - lane.lastMsgAt < 45000;
    const loop = (fn, delayFn) => {
      const tick = async () => {
        try { await fn(); } catch (_) {}
        setTimeout(tick, delayFn());
      };
      setTimeout(tick, delayFn());
    };
    loop(poll, () => (document.hidden ? 60000 : 15000));
    loop(pollLiveFast, () => (document.hidden ? 20000 : (laneHealthy() ? 4000 : 2000)));
    loop(pollDex, () => (document.hidden ? 15000 : 1000));
  }
  setInterval(renderNetwork, 5000);
  window.DeskApp = { version: APP_VERSION, state, view, render, lane, sparkPoints, sparkSVG, liveTopic, cmdTopic, signCmd, sendDirectCmd, sha256Hex, sha256Fallback };
})();
