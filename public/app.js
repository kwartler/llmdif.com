// AI assisted with Claude
// LLM Dif: one task, 2 to 4 models, side by side. Built on the course kit (dmb-kit.js).
(function () {
  "use strict";

  const CFG = window.LLMDIF_CONFIG;
  const STATE_KEY = "llmdif_state";
  const CRITERIA = [
    { id: "accuracy", label: "Accuracy" },
    { id: "usefulness", label: "Useful for the business task" },
    { id: "clarity", label: "Clarity and format" }
  ];

  // Built-in tasks. All text is original sample content.
  const PRESETS = [
    {
      id: "apology",
      name: "Customer apology email",
      system: "You are a customer service writer for an online home goods retailer. Be warm, specific and brief.",
      user: "Write an email to a customer whose sofa order (order 48213) is three weeks late because of a supplier delay. Offer a 15% refund on the order or free white glove delivery when it ships. Keep it under 150 words."
    },
    {
      id: "summary",
      name: "Executive summary of results",
      system: "You write concise summaries for senior executives.",
      user: "Summarize these quarterly results for the CEO in three bullet points and one recommended action.\n\nRevenue was $41.2M, up 6% year over year but 3% below plan. Online sales grew 22% while store sales fell 4%. Gross margin slipped from 38.1% to 36.4%, mainly from higher shipping costs and promotions in the last six weeks. Customer acquisition cost rose 18%. Repeat purchase rate improved from 31% to 34%. Inventory is 12% above target, concentrated in outdoor furniture."
    },
    {
      id: "classify",
      name: "Classify customer reviews (JSON)",
      system: "Return only valid JSON. No commentary.",
      user: "Label each review as positive, negative or mixed, and give the main topic (product, delivery, price or service). Return a JSON array of objects with fields id, sentiment, topic.\n\n1. The lamp looks great but arrived with a cracked base.\n2. Fast shipping and the price beat every other site.\n3. Customer support never answered my two emails.\n4. Comfortable chair, exactly as pictured.\n5. Good quality but way too expensive for what it is.\n6. Delivery driver left it in the rain. Box was soaked.\n7. Returned it easily and got my refund in two days.\n8. Fabric started pilling after a month."
    },
    {
      id: "explain",
      name: "Explain a model to a manager",
      system: "You explain analytics results to non-technical managers. Avoid jargon or define it in plain words.",
      user: "A logistic regression predicting whether a bank customer accepts a credit card offer gave these odds ratios: prior_purchases 1.35, age_under_30 0.72, has_mortgage 1.18, email_opens_last_90d 1.09 (per open). Accuracy on the test set was 81% but only 9% of customers accept. Explain what this means for the marketing manager in under 200 words, including one caution about the accuracy number."
    },
    { id: "custom", name: "Write my own", system: "", user: "" }
  ];

  const $ = (id) => document.getElementById(id);
  let allModels = [];
  let app = freshState();

  function freshState() {
    return {
      presetId: "apology", system: PRESETS[0].system, user: PRESETS[0].user,
      temperature: 0.7, max_tokens: 600, selected: [], columns: [], turns: 0,
      scores: {}, callsPerDay: 5000, daysPerMonth: 30, recModel: "", recommendation: "", reflection: ""
    };
  }

  function saveState() {
    try { localStorage.setItem(STATE_KEY, JSON.stringify(app)); } catch (e) { /* ignore */ }
  }
  function loadState() {
    try {
      const raw = localStorage.getItem(STATE_KEY);
      if (raw) app = Object.assign(freshState(), JSON.parse(raw));
    } catch (e) { app = freshState(); }
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }
  function estTokens(text) { return Math.ceil(String(text || "").length / 4); }
  function fmtMs(ms) { return ms == null ? "n/a" : (ms >= 1000 ? (ms / 1000).toFixed(2) + " s" : ms + " ms"); }
  function modelLabel(id) {
    const m = allModels.find(x => x.id === id);
    return m ? m.label : id;
  }

  // ---------- setup UI ----------
  function renderPresets() {
    const sel = $("preset");
    sel.innerHTML = "";
    for (const p of PRESETS) {
      const o = document.createElement("option");
      o.value = p.id; o.textContent = p.name;
      sel.appendChild(o);
    }
    sel.value = app.presetId;
    $("system").value = app.system;
    $("user").value = app.user;
    $("temperature").value = app.temperature;
    $("maxTokens").value = app.max_tokens;
  }

  async function renderPicker() {
    const box = $("modelPicker");
    try {
      allModels = await DMB.models();
    } catch (e) {
      box.innerHTML = '<p class="dmb-error">Could not load the model list. Check your connection and reload.</p>';
      return;
    }
    box.innerHTML = "";
    for (const m of allModels) {
      const id = "m_" + m.id.replace(/[^a-z0-9]/gi, "_");
      const lab = document.createElement("label");
      lab.setAttribute("for", id);
      lab.innerHTML = '<input type="checkbox" id="' + id + '" value="' + esc(m.id) + '"> ' + esc(m.label) +
        ' <span class="badge ' + (m.tier === "premium" ? "premium" : "class") + '">' + (m.tier === "premium" ? "premium" : "class") + '</span>' +
        ' <span class="price">$' + m.in_per_m + ' / $' + m.out_per_m + ' per M</span>';
      box.appendChild(lab);
      const cb = lab.querySelector("input");
      cb.checked = app.selected.includes(m.id);
      cb.addEventListener("change", () => {
        const picked = [...box.querySelectorAll("input:checked")].map(x => x.value);
        if (picked.length > CFG.maxModels) {
          cb.checked = false;
          $("runErr").textContent = "Pick at most " + CFG.maxModels + " models.";
          return;
        }
        $("runErr").textContent = "";
        app.selected = picked;
        saveState();
      });
    }
  }

  // ---------- running ----------
  function setBusy(b) {
    $("run").disabled = b;
    $("sendFollowup").disabled = b;
  }

  async function runFirst() {
    $("runErr").textContent = "";
    app.system = $("system").value.trim();
    app.user = $("user").value.trim();
    app.temperature = Number($("temperature").value);
    app.max_tokens = Number($("maxTokens").value);
    if (app.selected.length < 2) { $("runErr").textContent = "Pick at least 2 models to compare."; return; }
    if (!app.user) { $("runErr").textContent = "Write a prompt first."; return; }
    if (app.columns.length && !confirm("Run a new comparison? The current answers stay in your session log but the columns will reset.")) return;

    const base = [];
    if (app.system) base.push({ role: "system", content: app.system });
    base.push({ role: "user", content: app.user });
    app.columns = app.selected.map(id => ({ model: id, history: base.slice(), turns: [], error: "" }));
    app.turns = 0;
    app.scores = {};
    await runTurn();
  }

  async function runFollowup() {
    const msg = $("followup").value.trim();
    if (!msg) return;
    for (const c of app.columns) {
      if (!c.error) c.history.push({ role: "user", content: msg });
    }
    $("followup").value = "";
    await runTurn();
  }

  async function runTurn() {
    setBusy(true);
    app.turns += 1;
    const turnNo = app.turns;
    showResults();
    renderColumns();
    const jobs = app.columns.map(async (c, idx) => {
      if (c.error && turnNo > 1) return;
      c.error = "";
      const live = document.querySelector('[data-live="' + idx + '"]');
      try {
        const r = await DMB.chat({
          model: c.model,
          messages: c.history.slice(),
          temperature: app.temperature,
          max_tokens: app.max_tokens,
          stream: true,
          label: modelLabel(c.model) + " turn " + turnNo,
          onDelta: (piece, all) => { if (live) live.textContent = all; }
        });
        c.history.push({ role: "assistant", content: r.text });
        c.turns.push({
          turn: turnNo, text: r.text, ttft_ms: r.ttft_ms, total_ms: r.total_ms,
          input_tokens: r.usage.input_tokens, output_tokens: r.usage.output_tokens,
          cost_usd: r.usage.cost_usd, cost_estimated: r.usage.cost_estimated,
          est_input_tokens: estTokens(c.history.slice(0, -1).map(m => m.content).join("\n")),
          est_output_tokens: estTokens(r.text), verified: r.verified, model_used: r.model_used
        });
      } catch (e) {
        c.error = e.message;
        c.history.pop(); // drop the unanswered user message for this column
      }
      saveState();
      renderColumns();
      renderTables();
    });
    await Promise.allSettled(jobs);
    setBusy(false);
    saveState();
    renderAll();
  }

  // ---------- rendering ----------
  function showResults() {
    for (const id of ["resultsCard", "scoreCard", "scaleCard", "submitCard"]) $(id).hidden = app.columns.length === 0;
  }

  function renderColumns() {
    const box = $("columns");
    box.innerHTML = "";
    app.columns.forEach((c, idx) => {
      const last = c.turns[c.turns.length - 1];
      const total = c.turns.reduce((a, t) => a + Number(t.cost_usd || 0), 0);
      const col = document.createElement("div");
      col.className = "col";
      let body = "";
      // Show the conversation: user turns and model answers.
      const msgs = c.history.filter(m => m.role !== "system");
      for (const m of msgs) {
        body += '<div class="turn"><div class="who">' + (m.role === "user" ? "You" : "Model") + "</div>" + esc(m.content) + "</div>";
      }
      const pending = c.history.length && c.history[c.history.length - 1].role === "user" && !c.error;
      if (pending) body += '<div class="turn"><div class="who">Model</div><span data-live="' + idx + '">...</span></div>';
      col.innerHTML =
        '<div class="col-head"><strong>' + esc(modelLabel(c.model)) + '</strong>' +
        '<div class="col-stats">' + (last ? ("first token " + fmtMs(last.ttft_ms) + " · total " + fmtMs(last.total_ms) +
          " · " + last.input_tokens + " in / " + last.output_tokens + " out · " + DMB.fmtUsd(last.cost_usd)) : "waiting") +
        "<br>conversation cost " + DMB.fmtUsd(total) + "</div></div>" +
        '<div class="col-body">' + body + "</div>" +
        (c.error ? '<div class="col-err">' + esc(c.error) + "</div>" : "");
      box.appendChild(col);
    });
  }

  function avg(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0; }

  function renderTables() {
    // Metrics: first turn plus session averages.
    let h = "<tr><th>Model</th><th class='num'>First token</th><th class='num'>Total time</th><th class='num'>Output tokens/s</th>" +
      "<th class='num'>Input tokens</th><th class='num'>Output tokens</th><th class='num'>Cost (turn 1)</th><th class='num'>Cost (all turns)</th></tr>";
    const costs = app.columns.map(c => c.turns[0] ? Number(c.turns[0].cost_usd || 0) : Infinity);
    const minCost = Math.min.apply(null, costs);
    const times = app.columns.map(c => c.turns[0] ? c.turns[0].total_ms : Infinity);
    const minTime = Math.min.apply(null, times);
    for (const c of app.columns) {
      const t = c.turns[0];
      if (!t) { h += "<tr><td>" + esc(modelLabel(c.model)) + "</td><td colspan='7'>" + esc(c.error || "no answer yet") + "</td></tr>"; continue; }
      const gen = Math.max(1, t.total_ms - (t.ttft_ms || 0));
      const tps = t.output_tokens ? (t.output_tokens / (gen / 1000)).toFixed(1) : "n/a";
      const all = c.turns.reduce((a, x) => a + Number(x.cost_usd || 0), 0);
      h += "<tr><td>" + esc(modelLabel(c.model)) + "</td><td class='num'>" + fmtMs(t.ttft_ms) + "</td>" +
        "<td class='num" + (t.total_ms === minTime ? " best" : "") + "'>" + fmtMs(t.total_ms) + "</td><td class='num'>" + tps + "</td>" +
        "<td class='num'>" + t.input_tokens + "</td><td class='num'>" + t.output_tokens + "</td>" +
        "<td class='num" + (Number(t.cost_usd) === minCost ? " best" : "") + "'>" + DMB.fmtUsd(t.cost_usd) + (t.cost_estimated ? "*" : "") + "</td>" +
        "<td class='num'>" + DMB.fmtUsd(all) + "</td></tr>";
    }
    $("metrics").innerHTML = h;

    // Context growth.
    const maxTurns = Math.max(0, ...app.columns.map(c => c.turns.length));
    const maxIn = Math.max(1, ...app.columns.flatMap(c => c.turns.map(t => t.input_tokens || 0)));
    let g = "<tr><th>Turn</th>" + app.columns.map(c => "<th>" + esc(modelLabel(c.model)) + "</th>").join("") + "</tr>";
    for (let i = 0; i < maxTurns; i++) {
      g += "<tr><td>" + (i + 1) + "</td>";
      for (const c of app.columns) {
        const t = c.turns[i];
        if (!t) { g += "<td></td>"; continue; }
        const w = Math.round(120 * (t.input_tokens || 0) / maxIn);
        g += "<td class='num'><span class='bar' style='width:" + w + "px'></span>" + t.input_tokens + "</td>";
      }
      g += "</tr>";
    }
    $("growth").innerHTML = g;

    // Estimated vs billed.
    let e = "<tr><th>Model</th><th class='num'>Est. input</th><th class='num'>Billed input</th><th class='num'>Est. output</th><th class='num'>Billed output</th><th class='num'>Billed / est. (output)</th></tr>";
    for (const c of app.columns) {
      const t = c.turns[0];
      if (!t) continue;
      const ratio = t.est_output_tokens ? (t.output_tokens / t.est_output_tokens).toFixed(2) : "n/a";
      e += "<tr><td>" + esc(modelLabel(c.model)) + "</td><td class='num'>" + t.est_input_tokens + "</td><td class='num'>" + t.input_tokens +
        "</td><td class='num'>" + t.est_output_tokens + "</td><td class='num'>" + t.output_tokens + "</td><td class='num'>" + ratio + "</td></tr>";
    }
    $("estimate").innerHTML = e;
    renderScale();
  }

  function renderRubric() {
    let h = "<tr><th>Model</th>" + CRITERIA.map(k => "<th>" + k.label + "</th>").join("") + "<th>Notes</th></tr>";
    for (const c of app.columns) {
      const s = app.scores[c.model] || {};
      h += "<tr><td>" + esc(modelLabel(c.model)) + "</td>";
      for (const k of CRITERIA) {
        h += "<td><select data-model='" + esc(c.model) + "' data-k='" + k.id + "' aria-label='" + k.label + " for " + esc(modelLabel(c.model)) + "'>" +
          "<option value=''>-</option>" + [1, 2, 3, 4, 5].map(n => "<option" + (Number(s[k.id]) === n ? " selected" : "") + ">" + n + "</option>").join("") +
          "</select></td>";
      }
      h += "<td><input type='text' data-model='" + esc(c.model) + "' data-k='notes' value='" + esc(s.notes || "") + "' aria-label='Notes for " + esc(modelLabel(c.model)) + "'></td></tr>";
    }
    $("rubric").innerHTML = h;
    $("rubric").querySelectorAll("select, input").forEach(el => {
      el.addEventListener("change", () => {
        const m = el.getAttribute("data-model"), k = el.getAttribute("data-k");
        app.scores[m] = app.scores[m] || {};
        app.scores[m][k] = k === "notes" ? el.value : (el.value ? Number(el.value) : null);
        saveState();
      });
    });
  }

  function renderScale() {
    app.callsPerDay = Number($("callsPerDay").value) || 0;
    app.daysPerMonth = Number($("daysPerMonth").value) || 0;
    let h = "<tr><th>Model</th><th class='num'>Avg cost per call</th><th class='num'>Avg time per call</th><th class='num'>Cost per day</th><th class='num'>Cost per month</th></tr>";
    const rows = [];
    for (const c of app.columns) {
      if (!c.turns.length) continue;
      const ac = avg(c.turns.map(t => Number(t.cost_usd || 0)));
      const at = avg(c.turns.map(t => t.total_ms || 0));
      rows.push({ model: c.model, ac: ac, at: at, day: ac * app.callsPerDay, month: ac * app.callsPerDay * app.daysPerMonth });
    }
    const minMonth = Math.min.apply(null, rows.map(r => r.month));
    for (const r of rows) {
      h += "<tr><td>" + esc(modelLabel(r.model)) + "</td><td class='num'>" + DMB.fmtUsd(r.ac) + "</td><td class='num'>" + fmtMs(Math.round(r.at)) +
        "</td><td class='num'>$" + r.day.toFixed(2) + "</td><td class='num" + (r.month === minMonth ? " best" : "") + "'>$" +
        r.month.toLocaleString(undefined, { maximumFractionDigits: 0 }) + "</td></tr>";
    }
    $("scale").innerHTML = h;
    app.scaleRows = rows;
  }

  function renderRecommend() {
    const sel = $("recModel");
    sel.innerHTML = "<option value=''>Choose a model</option>" +
      app.columns.map(c => "<option value='" + esc(c.model) + "'" + (app.recModel === c.model ? " selected" : "") + ">" + esc(modelLabel(c.model)) + "</option>").join("");
    $("recommendation").value = app.recommendation || "";
    $("reflection").value = app.reflection || "";
  }

  function renderAll() {
    showResults();
    renderColumns();
    renderTables();
    renderRubric();
    renderRecommend();
  }

  // ---------- export ----------
  async function doExport() {
    app.recModel = $("recModel").value;
    app.recommendation = $("recommendation").value;
    app.reflection = $("reflection").value;
    saveState();
    const missing = [];
    if (!app.columns.some(c => c.turns.length)) missing.push("run at least one comparison");
    if (!app.recModel) missing.push("choose a recommended model");
    if (!app.recommendation.trim()) missing.push("write a recommendation");
    if (missing.length && !confirm("Before submitting you may want to: " + missing.join(", ") + ". Download anyway?")) return;
    await DMB.exportBundle({
      reflection: app.reflection,
      artifacts: {
        task: { preset: app.presetId, system: app.system, prompt: app.user, temperature: app.temperature, max_tokens: app.max_tokens },
        models_compared: app.columns.map(c => c.model),
        per_model: app.columns.map(c => ({
          model: c.model,
          turns: c.turns.map(t => ({ turn: t.turn, ttft_ms: t.ttft_ms, total_ms: t.total_ms, input_tokens: t.input_tokens,
            output_tokens: t.output_tokens, cost_usd: t.cost_usd, est_input_tokens: t.est_input_tokens, est_output_tokens: t.est_output_tokens })),
          error: c.error || null
        })),
        scores: app.scores,
        scale: { calls_per_day: app.callsPerDay, days_per_month: app.daysPerMonth, rows: app.scaleRows || [] },
        recommended_model: app.recModel,
        recommendation: app.recommendation
      }
    });
  }

  // ---------- wiring ----------
  function wire() {
    $("preset").addEventListener("change", () => {
      const p = PRESETS.find(x => x.id === $("preset").value);
      app.presetId = p.id;
      app.system = p.system; app.user = p.user;
      $("system").value = p.system; $("user").value = p.user;
      saveState();
    });
    for (const id of ["system", "user"]) $(id).addEventListener("input", () => { app[id] = $(id).value; saveState(); });
    $("run").addEventListener("click", runFirst);
    $("sendFollowup").addEventListener("click", runFollowup);
    for (const id of ["callsPerDay", "daysPerMonth"]) $(id).addEventListener("input", () => { renderScale(); saveState(); });
    for (const id of ["recommendation", "reflection"]) $(id).addEventListener("input", () => { app[id] = $(id).value; saveState(); });
    $("recModel").addEventListener("change", () => { app.recModel = $("recModel").value; saveState(); });
    $("export").addEventListener("click", doExport);
    $("reset").addEventListener("click", () => {
      if (!confirm("Start over? This clears your answers, scores and session log from this browser. Download your submission first.")) return;
      try { localStorage.removeItem(STATE_KEY); } catch (e) { /* ignore */ }
      DMB.newSession();
      app = freshState();
      renderPresets();
      renderPicker();
      renderAll();
    });
  }

  async function start() {
    DMB.init({ appId: CFG.appId, assignmentId: CFG.assignmentId, appVersion: CFG.appVersion, apiBase: CFG.apiBase });
    loadState();
    renderPresets();
    $("callsPerDay").value = app.callsPerDay;
    $("daysPerMonth").value = app.daysPerMonth;
    wire();
    await renderPicker();
    renderAll();
  }

  start();
})();
