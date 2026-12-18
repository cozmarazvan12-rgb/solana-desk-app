/* iPhone PWA client (Step 10 + Phase 2 Step 21 live.json fast merge ready) */
(function () {
  const LS_TOKEN = "desk_app_token";
  const LS_DATA_PATH = "desk_data_path";

  // Extract #t=<token> or #d=<path> from URL fragment, store in localStorage, strip hash
  function consumeHashParams() {
    const hash = (window.location.hash || "").replace(/^#/, "");
    if (!hash) return;
    const params = new URLSearchParams(hash);
    if (params.get("t")) localStorage.setItem(LS_TOKEN, params.get("t"));
    if (params.get("d")) localStorage.setItem(LS_DATA_PATH, params.get("d"));
    if (params.get("t") || params.get("d")) {
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }

  consumeHashParams();

  const state = {
    range: "LIVE",
    lastStateTs: 0,
    snapshot: null,
    activity: [],
    chart: { points: [], marks: [] },
  };

  function getAuthHeaders() {
    const t = localStorage.getItem(LS_TOKEN) || "";
    return t ? { Authorization: "Bearer " + t } : {};
  }

  // Step 21: snapshots live on the "data" branch, fast live.json on the "live" branch.
  const RAW_BASE = "https://raw.githubusercontent.com/cozmarazvan12-rgb/solana-desk-app";

  function dataBase(branch) {
    const d = localStorage.getItem(LS_DATA_PATH) || "";
    if (!d) return null;
    const dp = encodeURIComponent(d);
    return branch ? RAW_BASE + "/" + branch + "/d/" + dp : "./d/" + dp;
  }

  async function fetchJsonAny(urls) {
    let lastErr = null;
    for (const u of urls) {
      if (!u) continue;
      try {
        const r = await fetch(u, { cache: "no-store" });
        if (r.ok) return await r.json();
        lastErr = new Error("HTTP " + r.status);
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error("no source");
  }

  async function apiGet(path) {
    const resp = await fetch(path, { headers: getAuthHeaders(), cache: "no-store" });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    return resp.json();
  }

  // Phase 2 Step 21 compatible fast-lane merge (older snapshot never replaces newer)
  function mergeLive(live) {
    if (!live || typeof live !== "object") return;
    const ts = Number(live.ts || 0);
    if (ts && ts < state.lastStateTs) return;
    state.lastStateTs = ts || state.lastStateTs;
    if (!state.snapshot) state.snapshot = {};
    if (live.balance !== undefined) state.snapshot.balance = live.balance;
    if (live.free_cash !== undefined) state.snapshot.free_cash = live.free_cash;
    if (live.today_pct !== undefined) state.snapshot.today_pct = live.today_pct;
    if (live.multiplier !== undefined) state.snapshot.multiplier = live.multiplier;
    if (Array.isArray(live.positions)) state.snapshot.positions = live.positions;
    if (live.desk && typeof live.desk === "object" && live.desk.state) {
      state.snapshot.desk = Object.assign({}, state.snapshot.desk || {}, live.desk);
    } else if (live.desk_state === "running" || live.desk_state === "paused") {
      state.snapshot.desk = Object.assign({}, state.snapshot.desk || {}, { state: live.desk_state });
    }
    render();
  }

  function setOffline(msg) {
    const el = document.getElementById("offlineBanner");
    if (!msg) {
      el.classList.add("hidden");
      return;
    }
    el.textContent = msg;
    el.classList.remove("hidden");
  }

  function render() {
    const s = state.snapshot;
    if (!s) return;

    const bal = Number(s.balance || 0);
    const pct = Number(s.today_pct || 0);
    const mult = Number(s.multiplier || 1);
    const mode = String(s.mode || "PAPER").toUpperCase();
    const deskState = (s.desk && s.desk.state) || s.desk_state || "paused";

    document.getElementById("balanceVal").textContent = "$" + bal.toFixed(2);
    const pctEl = document.getElementById("todayPct");
    pctEl.textContent = (pct >= 0 ? "+" : "") + pct.toFixed(2) + "%";
    pctEl.classList.toggle("neg", pct < 0);
    document.getElementById("multPill").textContent = mult.toFixed(2) + "×";
    document.getElementById("deskStatePill").textContent = deskState === "running" ? "Running" : "Paused";
    document.getElementById("paperPill").classList.toggle("hidden", mode !== "PAPER");

    document.getElementById("accHandle").textContent = s.fomo_handle || "--";
    document.getElementById("accMode").textContent = mode;
    document.getElementById("accCash").textContent = "$" + Number(s.free_cash || 0).toFixed(2);
    document.getElementById("accPlan").textContent = (s.desk && s.desk.plan) || "B";

    // Bots carousel & full tab
    const bots = Array.isArray(s.bots) ? s.bots : [];
    const running = bots.filter((b) => !b.paused).length;
    document.getElementById("botsRunningCount").textContent = String(running);
    const carousel = document.getElementById("botsCarousel");
    carousel.innerHTML = bots
      .map(
        (b) =>
          '<div class="bot-card">' +
          '<div class="bot-card-head"><span class="bot-name" style="color:' +
          b.color +
          '">' +
          b.name.charAt(0).toUpperCase() +
          b.name.slice(1) +
          '</span><span class="dot ' +
          (b.paused ? "grey" : "green") +
          '"></span></div>' +
          '<div class="bot-sub">' +
          (b.paused ? "Paused" : "Active") +
          "</div></div>"
      )
      .join("");

    document.getElementById("botsFullList").innerHTML = bots
      .map(
        (b) =>
          '<div class="card"><div class="bot-card-head"><span class="bot-name" style="color:' +
          b.color +
          '">' +
          b.name.charAt(0).toUpperCase() +
          b.name.slice(1) +
          '</span><span class="bot-sub">' +
          (b.paused ? "Paused" : "Running") +
          "</span></div></div>"
      )
      .join("");

    // Open positions
    const pos = Array.isArray(s.positions) ? s.positions : [];
    const posEl = document.getElementById("openPositionsList");
    if (!pos.length) {
      posEl.innerHTML = '<div class="empty-row">Waiting for the first trade</div>';
    } else {
      posEl.innerHTML = pos
        .map(
          (p) =>
            '<div class="list-row"><div><div class="row-title">' +
            p.symbol +
            '</div><div class="row-sub">$' +
            Number(p.size_usd).toFixed(2) +
            ' · <a href="' +
            p.link +
            '" target="_blank" rel="noopener" style="color:#0a84ff">Open on FOMO</a></div></div>' +
            '<div class="row-val tabular" style="color:' +
            (p.pct >= 0 ? "#00d35a" : "#ff453a") +
            '">' +
            (p.pct >= 0 ? "+" : "") +
            Number(p.pct).toFixed(1) +
            "%</div></div>"
        )
        .join("");
    }

    // Activity
    const act = state.activity || [];
    const renderAct = (rows) =>
      !rows.length
        ? '<div class="empty-row">Nothing yet tonight</div>'
        : rows
            .map(
              (r) =>
                '<div class="list-row"><div><div class="row-title">' +
                r.title +
                '</div><div class="row-sub">' +
                (r.subtitle || "") +
                '</div></div><div class="row-val tabular">' +
                (r.value || "") +
                "</div></div>"
            )
            .join("");
    document.getElementById("homeActivityList").innerHTML = renderAct(act.slice(0, 5));
    document.getElementById("fullActivityList").innerHTML = renderAct(act);

    window.DeskChart.draw(
      document.getElementById("balanceChart"),
      state.chart.points,
      state.chart.marks
    );
  }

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
        if (!state.lastStateTs || Number(st.ts || 0) >= state.lastStateTs) {
          state.snapshot = st;
          state.lastStateTs = Number(st.ts || 0);
        }
        state.chart = ch;
        state.activity = act.rows || [];
      } else if (localStorage.getItem(LS_TOKEN)) {
        const [st, ch, act] = await Promise.all([
          apiGet("/api/state"),
          apiGet("/api/chart?range=" + encodeURIComponent(state.range)),
          apiGet("/api/activity"),
        ]);
        state.snapshot = st;
        state.lastStateTs = Number(st.ts || 0);
        state.chart = ch;
        state.activity = act.rows || [];
      } else {
        setOffline("Connect with #t=<token> or #d=<path> to load live desk data.");
        return;
      }
      setOffline("");
      render();
    } catch (err) {
      setOffline("Desk offline · retrying in 5s");
    }
  }

  async function pollLiveFast() {
    const base = dataBase();
    try {
      if (base) {
        const live = await fetchJsonAny([dataBase("live") + "/live.json", base + "/live.json"]);
        mergeLive(live);
      } else if (localStorage.getItem(LS_TOKEN)) {
        const live = await apiGet("/api/live");
        mergeLive(live);
      }
    } catch (_) {}
  }

  // Tab navigation
  function switchTab(name) {
    document.querySelectorAll(".tab-view").forEach((el) => el.classList.remove("active"));
    document.querySelectorAll(".tab-btn").forEach((el) => el.classList.remove("active"));
    const view = document.getElementById("tab-" + name);
    if (view) view.classList.add("active");
    const btn = document.querySelector('.tab-btn[data-tab="' + name + '"]');
    if (btn) btn.classList.add("active");
  }

  document.querySelectorAll(".tab-btn").forEach((btn) =>
    btn.addEventListener("click", () => switchTab(btn.dataset.tab))
  );
  document.querySelectorAll("[data-goto]").forEach((btn) =>
    btn.addEventListener("click", () => switchTab(btn.dataset.goto))
  );
  document.getElementById("avatarBtn").addEventListener("click", () => switchTab("account"));

  document.querySelectorAll(".range-btn").forEach((btn) =>
    btn.addEventListener("click", () => {
      document.querySelectorAll(".range-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.range = btn.dataset.range;
      poll();
    })
  );

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }

  poll();
  setInterval(poll, 15000);
  setInterval(pollLiveFast, 4000);
})();
