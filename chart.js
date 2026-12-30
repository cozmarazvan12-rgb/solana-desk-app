/* Interactive DPR-aware <canvas> equity chart (v2.0.2: live updates coalesced via requestAnimationFrame)
   pinch-to-zoom (>=5s window), drag-to-pan, tap&hold scrub callout,
   double-tap / Reset zoom, intervals LIVE/1H/4H/1D/1W/ALL, buy/sell markers,
   live-moving last point. Times shown in Europe/Bucharest. */
window.DeskChart = (function () {
  const TZ = "Europe/Bucharest";
  const MIN_SPAN = 5; // seconds
  const RANGES = { LIVE: 15 * 60, "1H": 3600, "4H": 4 * 3600, "1D": 86400, "1W": 7 * 86400, ALL: 0 };

  const st = {
    canvas: null, ctx: null, wrap: null, callout: null, resetBtn: null,
    points: [], marks: [], range: "LIVE",
    view: null,          // {t0, t1} zoomed window or null
    scrub: null,         // {t} while scrubbing
    liveTail: null,      // {ts, value}
    w: 0, h: 0, dpr: 1,
    mounted: false,
  };

  const fmtTime = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  const fmtDate = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "2-digit", month: "short" });
  const fmtFull = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

  function nowS() { return Date.now() / 1000; }
  function money(v) { return (v < 0 ? "-$" : "$") + Math.abs(v).toFixed(2); }
  function signed(v) { return (v >= 0 ? "+" : "-") + "$" + Math.abs(v).toFixed(2); }
  function pctStr(a, b) {
    if (!b) return "";
    const p = ((a - b) / Math.abs(b)) * 100;
    return " (" + (p >= 0 ? "+" : "") + p.toFixed(2) + "%)";
  }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

  function series() {
    const pts = st.points.slice();
    if (st.liveTail) {
      while (pts.length && pts[pts.length - 1].ts >= st.liveTail.ts) pts.pop();
      pts.push(st.liveTail);
    }
    return pts;
  }

  function baseWindow(pts) {
    const now = Math.max(nowS(), pts.length ? pts[pts.length - 1].ts : 0);
    if (st.range === "ALL") {
      const first = pts.length ? pts[0].ts : now - 3600;
      const span = Math.max(MIN_SPAN, now - first);
      return { t0: now - span * 1.02, t1: now + span * 0.02 };
    }
    const span = RANGES[st.range] || 3600;
    return { t0: now - span, t1: now + span * 0.01 };
  }

  // v2.0.7: full scrollable history bounds (not limited to the range's base window)
  function historyBounds(pts) {
    const b = baseWindow(pts);
    const span = b.t1 - b.t0;
    let minT = b.t0;
    if (pts.length && pts[0].ts - span * 0.02 < minT) minT = pts[0].ts - span * 0.02;
    const maxT = Math.max(nowS(), pts.length ? pts[pts.length - 1].ts : 0) + (st.range === "ALL" ? span * 0.02 / 1.04 : (RANGES[st.range] || 3600) * 0.01);
    return { minT, maxT: Math.max(maxT, b.t1) };
  }
  function clampWin(t0, t1, hb) {
    const span = Math.min(Math.max(MIN_SPAN, t1 - t0), hb.maxT - hb.minT);
    if (t1 > hb.maxT) { t1 = hb.maxT; t0 = t1 - span; }
    if (t0 < hb.minT) { t0 = hb.minT; t1 = t0 + span; }
    return { t0, t1: t0 + span };
  }
  function maxSpan(pts) { const b = baseWindow(pts), hb = historyBounds(pts); return Math.max(b.t1 - b.t0, Math.min(hb.maxT - hb.minT, (b.t1 - b.t0) * 4)); }
  function isLiveEdge(w, pts) { const b = baseWindow(pts), span = b.t1 - b.t0, hb = historyBounds(pts); return Math.abs((w.t1 - w.t0) - span) < span * 0.01 && hb.maxT - w.t1 < span * 0.01; }

  function currentWindow(pts) {
    const b = baseWindow(pts);
    if (!st.view) return b;
    return clampWin(st.view.t0, st.view.t1, historyBounds(pts));
  }

  function valueAt(pts, t) {
    if (!pts.length) return 0;
    if (t <= pts[0].ts) return pts[0].value;
    if (t >= pts[pts.length - 1].ts) return pts[pts.length - 1].value;
    let lo = 0, hi = pts.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m].ts <= t) lo = m; else hi = m; }
    const a = pts[lo], b = pts[hi];
    const f = b.ts === a.ts ? 0 : (t - a.ts) / (b.ts - a.ts);
    return a.value + (b.value - a.value) * f;
  }

  function nearestIndex(pts, t) {
    let best = 0, bd = Infinity;
    for (let i = 0; i < pts.length; i++) { const d = Math.abs(pts[i].ts - t); if (d < bd) { bd = d; best = i; } }
    return best;
  }

  function resize() {
    const c = st.canvas;
    st.dpr = window.devicePixelRatio || 1;
    // use the cached CSS size when known: reading layout on every live tick forces reflow
    const r = (st.w && st.h && !st.needsMeasure) ? { width: st.w, height: st.h } : c.getBoundingClientRect();
    st.needsMeasure = false;
    st.w = Math.max(10, Math.floor(r.width));
    st.h = Math.max(10, Math.floor(r.height));
    const pw = Math.round(st.w * st.dpr), ph = Math.round(st.h * st.dpr);
    if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
  }

  // v2.0.2: data-driven redraws (live tail, new points) are coalesced into one draw per
  // animation frame and postponed while the user drags / pinches / scrubs the chart.
  // Gesture-driven draws still call draw() directly so touch stays responsive.
  const rq = { raf: 0, touching: false, pending: false };
  const raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : (fn) => setTimeout(fn, 16);
  function requestDraw() {
    if (rq.raf) return;
    rq.raf = raf(() => {
      rq.raf = 0;
      // postponed: onEnd / visibility resume calls requestDraw() again
      if (rq.touching || document.hidden) { rq.pending = true; return; }
      rq.pending = false;
      draw();
    });
  }
  function isInteracting() { return rq.touching || g.scrubbing || g.panning || !!g.pinch; }

  function draw() {
    if (!st.canvas) return;
    resize();
    const ctx = st.ctx, w = st.w, h = st.h;
    ctx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const pts = series();
    if (st.resetBtn) st.resetBtn.classList.toggle("hidden", !st.view);

    if (!pts.length) {
      ctx.strokeStyle = "rgba(84,84,88,0.55)";
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(0, h * 0.5); ctx.lineTo(w, h * 0.5); ctx.stroke();
      ctx.setLineDash([]);
      return;
    }

    const win = currentWindow(pts);
    const span = win.t1 - win.t0;
    const xOf = (t) => ((t - win.t0) / span) * w;

    // visible values (+ edges)
    const vis = pts.filter((p) => p.ts >= win.t0 && p.ts <= win.t1).map((p) => p.value);
    vis.push(valueAt(pts, win.t0), valueAt(pts, win.t1));
    let minV = Math.min.apply(null, vis), maxV = Math.max.apply(null, vis);
    // v2.0.20: history keeps fractional cents, while the live balance is rounded to cents.
    // A visible variation below one cent is drawn as a flat, centered line.
    const isFlat = maxV - minV < 0.01 - 1e-7;
    if (isFlat) {
      const mid = (minV + maxV) / 2;
      minV = mid - 0.5; maxV = mid + 0.5;
    }
    const padTop = 22, padBot = 22;
    const yOf = (v, axis = false) => {
      const range = maxV - minV;
      if (!isFinite(range) || range <= 0 || !isFinite(v)) return h / 2;
      if (isFlat && !axis) return h / 2;
      const y = h - padBot - ((v - minV) / range) * (h - padTop - padBot);
      return isFinite(y) ? y : h / 2;
    };
    const xSafe = (t) => { const x = xOf(t); return isFinite(x) ? x : 0; };

    // time grid labels (3 ticks)
    ctx.fillStyle = "rgba(235,235,245,0.38)";
    ctx.font = "10px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textBaseline = "bottom";
    const longSpan = span > 2 * 86400;
    for (let k = 0; k <= 2; k++) {
      const t = win.t0 + (span * k) / 2;
      const label = longSpan ? fmtDate.format(t * 1000) : (span > 6 * 3600 ? fmtDate.format(t * 1000) + " " + fmtTime.format(t * 1000).slice(0, 5) : fmtTime.format(t * 1000).slice(0, span < 120 ? 8 : 5));
      ctx.textAlign = k === 0 ? "left" : k === 2 ? "right" : "center";
      ctx.fillText(label, k === 0 ? 2 : k === 2 ? w - 2 : w / 2, h - 2);
    }

    // v2.0.8 subtle dotted gridlines + right-aligned Y labels
    const axDec = (maxV - minV) >= 30 ? 0 : (maxV - minV) >= 3 ? 1 : 2;
    const fmtAx = (v) => { const a = Math.abs(v); return (v < 0 ? "-$" : "$") + (a >= 10000 && axDec === 0 ? (a / 1000).toFixed(1) + "k" : a.toFixed(axDec)); };
    const last = pts[pts.length - 1];
    const liveVisible = last.ts >= win.t0 && last.ts <= win.t1;
    const liveY = liveVisible ? yOf(last.value) : -999;
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,0.07)"; ctx.lineWidth = 1; ctx.setLineDash([2, 4]);
    ctx.font = "10px ui-monospace, 'SF Mono', -apple-system, monospace";
    ctx.textAlign = "right"; ctx.textBaseline = "middle"; ctx.fillStyle = "rgba(235,235,245,0.38)";
    let prevLbl = "";
    for (let k = 0; k < 4; k++) {
      const v = minV + ((maxV - minV) * k) / 3, y = Math.round(yOf(v, true)) + 0.5;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
      const lbl = fmtAx(v); if (lbl !== prevLbl && Math.abs(y - liveY) > 14 && y > 8 && y < h - 14) { ctx.fillText(lbl, w - 4, y - 7); prevLbl = lbl; }
    }
    ctx.restore();

    // dotted reference baseline at interval start balance (or $500 if in range)
    const startV = valueAt(pts, Math.max(win.t0, pts[0].ts));
    const refV = (500 >= minV && 500 <= maxV) ? 500 : startV;
    ctx.save();
    ctx.strokeStyle = "rgba(235,235,245,0.26)"; ctx.lineWidth = 1;
    ctx.setLineDash([1.5, 4]);
    ctx.beginPath(); ctx.moveTo(0, yOf(refV)); ctx.lineTo(w, yOf(refV)); ctx.stroke();
    ctx.restore();

    // build line path: start from value at left edge, through points, to right edge / last point
    const linePts = [];
    if (pts[0].ts > win.t0) linePts.push({ ts: pts[0].ts, value: pts[0].value });
    else linePts.push({ ts: win.t0, value: valueAt(pts, win.t0) });
    for (const p of pts) if (p.ts > win.t0 && p.ts < win.t1) linePts.push(p);
    if (last.ts >= win.t1) linePts.push({ ts: win.t1, value: valueAt(pts, win.t1) });
    else if (last.ts > win.t0) linePts.push(last);

    const endV = valueAt(pts, Math.min(win.t1, last.ts));
    const isUp = endV >= startV || startV - endV < 0.01 - 1e-7;
    const stroke = isUp ? "#00d35a" : "#ff453a";
    const rgb = isUp ? "0,211,90" : "255,69,58";
    const grad = ctx.createLinearGradient(0, padTop, 0, h - padBot + 18);
    grad.addColorStop(0, "rgba(" + rgb + ",0.34)");
    grad.addColorStop(0.45, "rgba(" + rgb + ",0.14)");
    grad.addColorStop(0.8, "rgba(" + rgb + ",0.04)");
    grad.addColorStop(1, "rgba(" + rgb + ",0)");

    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
    const tracePath = () => { ctx.beginPath(); linePts.forEach((p, i) => { const x = xOf(p.ts), y = yOf(p.value); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); }); };
    tracePath();
    const xe = xOf(linePts[linePts.length - 1].ts);
    ctx.lineTo(xe, h - padBot + 18); ctx.lineTo(xOf(linePts[0].ts), h - padBot + 18); ctx.closePath();
    ctx.fillStyle = grad; ctx.fill();
    tracePath();
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.shadowColor = "rgba(" + rgb + ",0.55)"; ctx.shadowBlur = 8;
    ctx.lineWidth = 2; ctx.strokeStyle = stroke; ctx.stroke();
    ctx.shadowBlur = 0; ctx.shadowColor = "transparent";

    // glowing buy/sell markers on the line
    for (const m of st.marks) {
      const t = Number(m.ts);
      if (t < win.t0 || t > win.t1) continue;
      const x = xOf(t), y = yOf(valueAt(pts, t));
      const buy = (m.side || (m.kind === "bought" ? "buy" : "sell")) === "buy";
      const mc = buy ? "10,132,255" : "255,159,10";
      ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.fillStyle = "rgba(" + mc + ",0.18)"; ctx.fill();
      ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fillStyle = "rgb(" + mc + ")"; ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(6,3,13,0.9)"; ctx.stroke();
      ctx.fillStyle = "#fff"; ctx.font = "bold 7px -apple-system, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(buy ? "B" : "S", x, y + 0.5);
    }

    // glowing live endpoint dot with halo + right-edge price pill
    if (liveVisible && !st.scrub) {
      const lx = xOf(last.ts), ly = liveY;
      const halo = ctx.createRadialGradient(lx, ly, 0, lx, ly, 12);
      halo.addColorStop(0, "rgba(" + rgb + ",0.45)"); halo.addColorStop(1, "rgba(" + rgb + ",0)");
      ctx.beginPath(); ctx.arc(lx, ly, 12, 0, Math.PI * 2); ctx.fillStyle = halo; ctx.fill();
      ctx.beginPath(); ctx.arc(lx, ly, 3.5, 0, Math.PI * 2); ctx.fillStyle = stroke; ctx.fill();
      ctx.lineWidth = 1.2; ctx.strokeStyle = "rgba(255,255,255,0.85)"; ctx.stroke();
      const label = money(last.value);
      ctx.font = "600 10px ui-monospace, 'SF Mono', -apple-system, monospace";
      const tw = ctx.measureText(label).width, pw = tw + 12, ph = 17;
      const px = w - pw - 2, py = Math.min(Math.max(ly - ph / 2, 2), h - padBot - ph);
      if (lx < px - 6) {
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(px, py, pw, ph, 8.5); else ctx.rect(px, py, pw, ph);
        ctx.fillStyle = "rgba(" + rgb + ",0.2)"; ctx.fill();
        ctx.lineWidth = 1; ctx.strokeStyle = "rgba(" + rgb + ",0.6)"; ctx.stroke();
        ctx.fillStyle = stroke; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(label, px + pw / 2, py + ph / 2 + 0.5);
      }
    }

    // scrub cursor
    if (st.scrub) {
      const t = Math.min(Math.max(st.scrub.t, win.t0), win.t1);
      const x = xOf(t), y = yOf(valueAt(pts, t));
      ctx.strokeStyle = "rgba(255,255,255,0.55)"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h - padBot + 4); ctx.stroke();
      ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill();
    }
    ctx.restore();

    if (st.scrub) renderCallout(pts, win);
  }

  function renderCallout(pts, win) {
    const el = st.callout;
    if (!el) return;
    const t = Math.min(Math.max(st.scrub.t, win.t0), win.t1);
    const idx = nearestIndex(pts, t);
    const v = pts[idx].value;
    const pt = pts[idx].ts;
    const startV = valueAt(pts, Math.max(win.t0, pts[0].ts));
    const prev = idx > 0 ? pts[idx - 1].value : v;
    const dStart = v - startV, dPrev = v - prev;

    // nearby marker: within ~4% of visible span (min 30s)
    const tol = Math.max(30, (win.t1 - win.t0) * 0.04);
    let near = null, nd = Infinity;
    for (const m of st.marks) {
      const d = Math.abs(Number(m.ts) - pt);
      if (d < tol && d < nd) { nd = d; near = m; }
    }
    let markHtml = "";
    if (near) {
      const buy = (near.side || (near.kind === "bought" ? "buy" : "sell")) === "buy";
      const sym = near.symbol && !/^(null|undefined|\?)$/i.test(String(near.symbol)) ? near.symbol : (near.mint ? String(near.mint).slice(0, 4) + "..." + String(near.mint).slice(-4) : "");
      markHtml = '<div class="cc-mark ' + (buy ? "buy" : "sell") + '">' + (buy ? "Buy" : "Sell") + " " + esc(sym) + (near.value ? " · " + esc(near.value) : "") + "</div>";
    }
    el.innerHTML =
      '<div class="cc-time">' + esc(fmtFull.format(pt * 1000)) + "</div>" +
      '<div class="cc-bal">' + money(v) + "</div>" +
      '<div class="cc-row"><span>vs start</span><b class="' + (dStart >= 0 ? "pos" : "neg") + '">' + signed(dStart) + pctStr(v, startV) + "</b></div>" +
      '<div class="cc-row"><span>vs prev</span><b class="' + (dPrev >= 0 ? "pos" : "neg") + '">' + signed(dPrev) + pctStr(v, prev) + "</b></div>" +
      markHtml;
    el.classList.remove("hidden");
    const span = win.t1 - win.t0;
    const x = ((t - win.t0) / span) * st.w;
    const cw = el.offsetWidth || 170;
    let left = x + 12;
    if (left + cw > st.w) left = x - cw - 12;
    el.style.left = Math.max(0, left) + "px";
    el.style.top = "4px";
  }

  function hideCallout() {
    st.scrub = null;
    if (st.callout) st.callout.classList.add("hidden");
  }

  function resetZoom() {
    st.view = null;
    hideCallout();
    draw();
  }

  // ---------- gestures ----------
  const g = { touches: 0, holdTimer: null, scrubbing: false, panning: false, startX: 0, startY: 0, startView: null, pinch: null, lastTap: 0, moved: false, downAt: 0, verticalScroll: false };

  function localX(clientX) {
    const r = st.canvas.getBoundingClientRect();
    return clientX - r.left;
  }
  function tAtX(x) {
    const win = currentWindow(series());
    return win.t0 + (x / st.w) * (win.t1 - win.t0);
  }
  function dist(a, b) { return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); }

  function clearHold() { if (g.holdTimer) { clearTimeout(g.holdTimer); g.holdTimer = null; } }

  function onStart(e) {
    rq.touching = true;
    const ts = e.touches;
    g.touches = ts.length;
    g.moved = false;
    if (ts.length === 2) {
      e.preventDefault();
      clearHold();
      g.scrubbing = false; hideCallout();
      const win = currentWindow(series());
      g.pinch = { d0: dist(ts[0], ts[1]) || 1, win: win, midT: tAtX((localX(ts[0].clientX) + localX(ts[1].clientX)) / 2), base: baseWindow(series()) };
      g.panning = false;
      return;
    }
    if (ts.length === 1) {
      g.verticalScroll = false;
      g.startX = ts[0].clientX; g.startY = ts[0].clientY; g.downAt = Date.now();
      g.startView = currentWindow(series());
      clearHold();
      const x = localX(ts[0].clientX);
      g.holdTimer = setTimeout(() => {
        g.holdTimer = null;
        if (!g.moved) {
          g.scrubbing = true;
          st.scrub = { t: tAtX(x) };
          if (navigator.vibrate) try { navigator.vibrate(8); } catch (_) {}
          draw();
        }
      }, 260);
    }
  }

  function onMove(e) {
    const ts = e.touches;
    if (ts.length === 2 && g.pinch) {
      e.preventDefault();
      const d = dist(ts[0], ts[1]) || 1;
      const p = g.pinch;
      const span0 = p.win.t1 - p.win.t0;
      const pts = series(), hb = historyBounds(pts);
      const baseSpan = p.base.t1 - p.base.t0, mSpan = maxSpan(pts);
      let span = span0 * (p.d0 / d);
      span = Math.max(MIN_SPAN, Math.min(mSpan, span));
      const midX = (localX(ts[0].clientX) + localX(ts[1].clientX)) / 2;
      // keep the time under the pinch midpoint stable, plus follow midpoint drag
      const frac = Math.min(1, Math.max(0, midX / st.w));
      let t0 = p.midT - frac * span;
      let t1 = t0 + span;
      const w = clampWin(t0, t1, hb);
      st.view = (Math.abs(span - baseSpan) < baseSpan * 0.01 && isLiveEdge(w, pts)) ? null : w;
      draw();
      return;
    }
    if (ts.length === 1) {
      const dx = ts[0].clientX - g.startX, dy = ts[0].clientY - g.startY;
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) g.moved = true;
      // one-finger mostly-vertical drag = page scroll: never capture it
      if (!g.scrubbing && !g.panning && Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) {
        g.verticalScroll = true;
        clearHold();
        return;
      }
      if (g.verticalScroll) return;
      if (g.scrubbing) {
        e.preventDefault();
        st.scrub = { t: tAtX(localX(ts[0].clientX)) };
        draw();
        return;
      }
      if (g.moved) clearHold();
      // v2.0.7: one-finger horizontal drag pans through full history, zoomed or not
      if (g.panning || (Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy))) {
        e.preventDefault();
        g.panning = true;
        const sv = g.startView;
        const span = sv.t1 - sv.t0;
        const dt = -(dx / st.w) * span;
        const pts = series();
        const w = clampWin(sv.t0 + dt, sv.t1 + dt, historyBounds(pts));
        st.view = isLiveEdge(w, pts) ? null : w;
        draw();
      }
    }
  }

  function onEnd(e) {
    if (!e.touches || e.touches.length === 0) { rq.touching = false; if (rq.pending) requestDraw(); }
    clearHold();
    if (g.scrubbing) {
      g.scrubbing = false;
      // keep callout briefly, then hide
      setTimeout(() => { if (!g.scrubbing) { hideCallout(); draw(); } }, 1200);
    }
    if (e.touches.length < 2) g.pinch = null;
    if (e.touches.length === 0) {
      const now = Date.now();
      if (!g.moved && !g.panning && !g.verticalScroll && now - g.downAt < 260) {
        if (now - g.lastTap < 320) { resetZoom(); g.lastTap = 0; }
        else g.lastTap = now;
      }
      g.panning = false;
    }
  }

  // mouse support (desktop testing)
  function mouseBridge() {
    const c = st.canvas;
    let down = false;
    c.addEventListener("mousedown", (e) => { down = true; onStart({ touches: [{ clientX: e.clientX, clientY: e.clientY }], preventDefault() {} }); });
    window.addEventListener("mousemove", (e) => { if (down) onMove({ touches: [{ clientX: e.clientX, clientY: e.clientY }], preventDefault() {} }); });
    window.addEventListener("mouseup", (e) => { if (down) { down = false; onEnd({ touches: [], changedTouches: [{ clientX: e.clientX }] }); } });
    c.addEventListener("dblclick", () => resetZoom());
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      const pts = series(); const win = currentWindow(pts); const base = baseWindow(pts); const hb = historyBounds(pts);
      const span0 = win.t1 - win.t0, baseSpan = base.t1 - base.t0;
      let w;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const dt = (e.deltaX / st.w) * span0;
        w = clampWin(win.t0 + dt, win.t1 + dt, hb);
      } else {
        let span = span0 * (e.deltaY > 0 ? 1.2 : 1 / 1.2);
        span = Math.max(MIN_SPAN, Math.min(maxSpan(pts), span));
        const frac = localX(e.clientX) / st.w;
        const tm = win.t0 + frac * span0;
        const t0 = tm - frac * span;
        w = clampWin(t0, t0 + span, hb);
      }
      st.view = isLiveEdge(w, pts) ? null : w; draw();
    }, { passive: false });
  }

  function mount(canvas, opts) {
    opts = opts || {};
    st.canvas = canvas;
    st.ctx = canvas.getContext("2d");
    st.wrap = canvas.parentElement;
    st.callout = opts.callout || document.getElementById("chartCallout");
    st.resetBtn = opts.resetBtn || document.getElementById("resetZoomBtn");
    if (st.mounted) return;
    st.mounted = true;
    canvas.style.touchAction = "pan-y"; // vertical page scroll stays native
    canvas.addEventListener("touchstart", onStart, { passive: false });
    canvas.addEventListener("touchmove", onMove, { passive: false });
    canvas.addEventListener("touchend", onEnd, { passive: false });
    canvas.addEventListener("touchcancel", onEnd, { passive: false });
    canvas.addEventListener("gesturestart", (e) => e.preventDefault());
    mouseBridge();
    if (st.resetBtn) st.resetBtn.addEventListener("click", resetZoom);
    window.addEventListener("resize", () => { st.needsMeasure = true; requestDraw(); });
    window.addEventListener("orientationchange", () => { st.needsMeasure = true; requestDraw(); setTimeout(() => { st.needsMeasure = true; draw(); }, 250); setTimeout(() => { st.needsMeasure = true; draw(); }, 600); });
    if (window.ResizeObserver) try { new ResizeObserver(() => { st.needsMeasure = true; requestDraw(); }).observe(canvas); } catch (_) {}
  }

  function setData(points, marks) {
    st.points = (points || []).map((p) => ({ ts: Number(p.ts), value: Number(p.value) })).filter((p) => isFinite(p.ts) && isFinite(p.value)).sort((a, b) => a.ts - b.ts);
    st.marks = (marks || []).filter((m) => isFinite(Number(m.ts)));
    if (st.liveTail && st.points.length && st.liveTail.ts < st.points[st.points.length - 1].ts) st.liveTail = null;
    requestDraw();
  }

  function mergeRecent(points) {
    if (!Array.isArray(points) || !points.length) return;
    const map = new Map(st.points.map((p) => [Math.round(p.ts * 10), p]));
    for (const p of points) {
      const q = { ts: Number(p.ts), value: Number(p.value) };
      if (isFinite(q.ts) && isFinite(q.value)) map.set(Math.round(q.ts * 10), q);
    }
    st.points = Array.from(map.values()).sort((a, b) => a.ts - b.ts);
    requestDraw();
  }

  function setRange(r) {
    st.range = RANGES.hasOwnProperty(r) ? r : "LIVE";
    st.view = null;
    hideCallout();
    draw();
  }

  function setLiveValue(value, ts) {
    value = Number(value);
    if (!isFinite(value)) return;
    st.liveTail = { ts: ts ? Number(ts) : nowS(), value };
    requestDraw();
  }

  // legacy helper
  function drawLegacy(canvas, points, marks) { mount(canvas); setData(points, marks); }

  return { mount, setData, mergeRecent, setRange, setLiveValue, resetZoom, draw: drawLegacy, redraw: requestDraw, isInteracting, _st: st, _test: { historyBounds, currentWindow, clampWin, isLiveEdge, baseWindow, series, onStart, onMove, onEnd } };
})();
