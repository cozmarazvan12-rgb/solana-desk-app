/* Solana Desk iPhone PWA client v2.0.0
   - live.json fast lane on the data branch (every 4s)
   - DexScreener live prices (every ~2s while visible)
   - Copy tab (Coins / Profit / Copy list), Home "My Coins"
   - Telegram control (Start / Pause / Sell now by mint)
   - iPhone Add to Home Screen handling of the private #d= link */
(function () {
  "use strict";
  const APP_VERSION = "2.0.0";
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

  async function fetchJsonAny(urls) {
    let lastErr = null;
    for (const u of urls) {
      if (!u) continue;
      try {
        const sep = u.indexOf("?") >= 0 ? "&" : "?";
        const r = await fetch(u + sep + "t=" + Date.now(), { cache: "no-store" });
        if (r.ok) return await r.json();
        lastErr = new Error("HTTP " + r.status);
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error("no source");
  }

  async function apiGet(path) {
    const t = localStorage.getItem(LS_TOKEN) || "";
    const resp = await fetch(path, { headers: t ? { Authorization: "Bearer " + t } : {}, cache: "no-store" });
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
    const profit = pick(doc, other, "profit") || (other && other.profit) || null;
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
  function tgLink(cmd) { return "https://t.me/" + TG_BOT + "?text=" + encodeURIComponent(cmd); }

  function tgButton(label, cmd, cls) {
    return '<a class="btn ' + (cls || "") + '" href="' + tgLink(cmd) + '" target="_blank" rel="noopener">' + esc(label) + "</a>" +
      '<button class="btn ghost copy-cmd" type="button" data-cmd="' + esc(cmd) + '" aria-label="Copy command">Copy</button>';
  }

  function renderControl(v) {
    const running = v.deskState === "running";
    $("ctrlDot").className = "dot " + (running ? "green" : "grey");
    $("ctrlTitle").textContent = running ? "Desk running" : "Desk paused";
    const hold = !running && v.desk && v.desk.buys_paused && v.desk.copy_enabled;
    $("ctrlSub").textContent = v.mode + (hold ? " · hold" : "") + " · " + v.open.length + " open";
    const box = $("ctrlActions");
    const html = running
      ? '<div class="tg-pair">' + tgButton("Pause · hold", "pause desk hold", "warn") + "</div>" +
        '<div class="tg-pair">' + tgButton("Pause · sell all", "pause desk sell_all", "danger") + "</div>"
      : '<div class="tg-pair">' + tgButton("Start desk", "start desk", "primary") + "</div>" +
        (v.open.length ? '<div class="tg-pair">' + tgButton("Pause · sell all", "pause desk sell_all", "danger") + "</div>" : "");
    if (box.dataset.html !== html) { box.innerHTML = html; box.dataset.html = html; }
  }

  function openRow(p, withSell) {
    const s = posStats(p);
    const name = coinName(p);
    const trader = cleanLabel(p.source_trader);
    const mint = String(p.mint || "");
    const cmd = "sell " + mint;
    const col = s.pnl >= 0 ? "#00d35a" : "#ff453a";
    return '<div class="coin-row" data-mint="' + esc(mint) + '">' +
      '<div class="coin-main"><div><div class="row-title">' + esc(name) + "</div>" +
      '<div class="row-sub">' + usd(p.size_usd) + " · entry " + priceFmt(p.entry_price) + " · now " + priceFmt(s.px) + (trader ? " · " + esc(trader) : "") + "</div></div>" +
      '<div class="row-val tabular"><div style="color:' + col + '">' + signedUsd(s.pnl) + '</div><div class="row-sub" style="color:' + col + '">' + signedPct(s.pct) + "</div></div></div>" +
      (withSell && mint
        ? '<div class="coin-actions"><a class="btn small danger" href="' + tgLink(cmd) + '" target="_blank" rel="noopener">Sell now</a>' +
          '<button class="btn small ghost copy-cmd" type="button" data-cmd="' + esc(cmd) + '">Copy command</button>' +
          (p.link ? '<a class="btn small ghost" href="' + esc(p.link) + '" target="_blank" rel="noopener">Chart</a>' : "") + "</div>"
        : "") +
      "</div>";
  }

  function soldRow(p) {
    const pnl = num(p.pnl_usd);
    const col = pnl >= 0 ? "#00d35a" : "#ff453a";
    const when = p.closed_at ? timeFmt.format(num(p.closed_at) * 1000) : "";
    return '<div class="list-row"><div><div class="row-title">' + esc(coinName(p)) + "</div>" +
      '<div class="row-sub">' + esc(when) + (p.exit_reason ? " · " + esc(p.exit_reason) : "") + (cleanLabel(p.source_trader) ? " · " + esc(p.source_trader) : "") + "</div></div>" +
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
    $("profitGrid").innerHTML = cells.map((c) =>
      '<div class="profit-cell"><div class="row-sub">' + c[0] + '</div><div class="profit-val tabular"' +
      (c[2] === null ? "" : ' style="color:' + (c[2] >= 0 ? "#00d35a" : "#ff453a") + '"') + ">" + c[1] + "</div></div>").join("");
    const by = Array.isArray(pr.by_trader) ? pr.by_trader : [];
    $("profitByTrader").innerHTML = !by.length
      ? '<div class="empty-row">No copy trades yet</div>'
      : by.map((b) => {
          const tot = num(b.realized_usd) + num(b.unrealized_usd);
          return '<div class="list-row"><div><div class="row-title">' + esc(cleanLabel(b.trader) || "desk") + "</div>" +
            '<div class="row-sub">' + num(b.trades) + " trades · " + num(b.wins) + " wins · realized " + signedUsd(b.realized_usd) + "</div></div>" +
            '<div class="row-val tabular" style="color:' + (tot >= 0 ? "#00d35a" : "#ff453a") + '">' + signedUsd(tot) + "</div></div>";
        }).join("");
  }

  function renderCopyList(v) {
    const list = v.copyList;
    $("copyListCount").textContent = String(list.length);
    const wd = v.desk && v.desk.wallets_date ? String(v.desk.wallets_date) : "";
    $("copyListDate").textContent = wd ? "updated " + timeFmt.format(new Date(wd)) : "";
    $("copyListEl").innerHTML = !list.length
      ? '<div class="empty-row">No traders yet</div>'
      : list.map((t) => {
          const kept = !!t.kept;
          const pnl = t.pnl_sol === null || t.pnl_sol === undefined ? "" : num(t.pnl_sol).toFixed(1) + " SOL";
          const wl = t.wins !== null && t.wins !== undefined ? num(t.wins) + "W / " + num(t.losses) + "L" : "";
          return '<div class="list-row"><div><div class="row-title">' + (t.rank ? "#" + esc(t.rank) + " " : "") + esc(cleanLabel(t.name) || shortMint(t.address)) + "</div>" +
            '<div class="row-sub">' + esc(shortMint(t.address)) + (wl ? " · " + wl : "") + "</div></div>" +
            '<div class="row-val tabular"><div>' + esc(pnl) + '</div><span class="badge ' + (kept ? "kept" : "top") + '">' + (kept ? "Kept" : "Top 10") + "</span></div></div>";
        }).join("");
  }

  function renderActivity() {
    const act = state.activity || [];
    const html = (rows) => !rows.length
      ? '<div class="empty-row">Nothing yet tonight</div>'
      : rows.map((r) =>
          '<div class="list-row"><div><div class="row-title">' + esc(cleanLabel(r.title) || cleanLabel(r.kind) || "Update") + '</div><div class="row-sub">' +
          esc(r.subtitle || "") + (r.ts ? " · " + esc(timeFmt.format(num(r.ts) * 1000)) : "") + '</div></div><div class="row-val tabular">' +
          esc(r.value || "") + "</div></div>").join("");
    $("homeActivityList").innerHTML = html(act.slice(0, 5));
    $("fullActivityList").innerHTML = html(act);
  }

  function render() {
    if (!state.stateDoc && !state.liveDoc) return;
    const v = view();
    const eq = liveEquity(v);

    setOdometer(eq);
    // today% recomputed from live equity against the desk's implied start balance
    let pct = v.todayPct;
    const startBal = v.mult > 0 ? v.equity / v.mult : 0;
    if (startBal > 0) pct = ((eq - startBal) / startBal) * 100;
    const pctEl = $("todayPct");
    pctEl.textContent = (pct >= 0 ? "+" : "") + pct.toFixed(2) + "%";
    pctEl.classList.toggle("neg", pct < 0);
    $("multPill").textContent = v.mult.toFixed(2) + "×";
    $("deskStatePill").textContent = v.deskState === "running" ? "Running" : "Paused";
    $("paperPill").classList.toggle("hidden", v.mode !== "PAPER");
    $("livePxPill").classList.toggle("hidden", !(v.open.length && Date.now() - state.dexOkAt < 10000));

    const s = state.stateDoc || v.doc;
    $("accHandle").textContent = s.fomo_handle || "--";
    $("accMode").textContent = v.mode;
    $("accCash").textContent = usd(v.cash);
    $("accPlan").textContent = (v.desk && v.desk.plan) || "B";

    renderControl(v);

    // Home: My Coins (open only)
    $("myCoinsCount").textContent = String(v.open.length);
    $("myCoinsList").innerHTML = v.open.length ? v.open.map((p) => openRow(p, true)).join("") : '<div class="empty-row">No open positions</div>';

    // Copy -> Coins
    $("copyOpenCount").textContent = String(v.open.length);
    $("copyOpenList").innerHTML = v.open.length ? v.open.map((p) => openRow(p, true)).join("") : '<div class="empty-row">No open positions</div>';
    $("copySoldList").innerHTML = v.sold.length ? v.sold.map(soldRow).join("") : '<div class="empty-row">No sold coins yet</div>';

    renderProfit(v);
    renderCopyList(v);
    renderActivity();

    // live chart tail follows live equity
    if (v.open.length && Date.now() - state.dexOkAt < 20000) window.DeskChart.setLiveValue(eq);
    else if (!v.open.length) window.DeskChart.setLiveValue(v.equity);
  }

  // ---------------- polling ----------------
  async function poll() {
    try {
      const base = dataBase();
      if (base) {
        const remote = dataBase("data");
        const [st, ch, act] = await Promise.all([
          fetchJsonAny([remote + "/state.json", base + "/state.json"]),
          fetchJsonAny([remote + "/chart.json", base + "/chart.json"]),
          fetchJsonAny([remote + "/activity.json", base + "/activity.json"]),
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
      render();
    } catch (err) {
      setOffline("Desk offline · retrying…");
    }
  }

  async function pollLiveFast() {
    if (document.hidden) return;
    try {
      let live = null;
      const base = dataBase();
      if (base) live = await fetchJsonAny([dataBase("data") + "/live.json", dataBase("live") + "/live.json", base + "/live.json"]);
      else if (localStorage.getItem(LS_TOKEN)) live = await apiGet("/api/live");
      if (live && typeof live === "object") {
        state.liveDoc = live;
        state.liveTs = num(live.ts);
        if (Array.isArray(live.chart_points)) window.DeskChart.mergeRecent(live.chart_points);
        setOffline("");
        render();
      }
    } catch (_) {}
  }

  async function pollDex() {
    if (document.hidden) return;
    if (!state.stateDoc && !state.liveDoc) return;
    const v = view();
    const mints = Array.from(new Set(v.open.map((p) => p.mint).filter(Boolean)));
    if (!mints.length) return;
    try {
      const r = await fetch(DEX_BASE + mints.slice(0, 30).map(encodeURIComponent).join(","), { cache: "no-store" });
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
        Object.assign(state.dex, best);
        state.dexOkAt = Date.now();
        render();
      }
    } catch (_) {}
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

  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest(".copy-cmd");
    if (b) { e.preventDefault(); copyText(b.dataset.cmd || ""); }
  });

  // ---------------- onboarding ----------------
  function showOnboarding() {
    $("onboard").classList.remove("hidden");
    const input = $("onboardInput");
    const connect = () => {
      const d = parseDataPath(input.value);
      if (!d) { $("onboardErr").classList.remove("hidden"); return; }
      localStorage.setItem(LS_DATA_PATH, d);
      if (isStandalone()) location.replace(location.pathname);
      else location.replace(location.pathname + location.search + "#d=" + encodeURIComponent(d));
      location.reload();
    };
    $("onboardBtn").addEventListener("click", connect);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") connect(); });
  }

  // ---------------- service worker (auto-reload once on new version) ----------------
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").then((reg) => { try { reg.update(); } catch (_) {} }).catch(() => {});
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloaded) return;
      reloaded = true;
      if (sessionStorage.getItem("sw_reloaded") !== APP_VERSION) {
        sessionStorage.setItem("sw_reloaded", APP_VERSION);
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
    setInterval(poll, 15000);
    setInterval(pollLiveFast, 4000);
    setInterval(pollDex, 2000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) { poll(); pollLiveFast(); pollDex(); }
    });
  }
  window.DeskApp = { version: APP_VERSION, state, view, render };
})();
