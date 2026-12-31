// AI assisted with Claude
// llmdif.com: one prompt, two models, side by side. Built on the course kit (dmb-kit.js).
// Learning goals: (1) quality vs speed vs cost, including thinking tokens,
// (2) conversations resend their history (context window, KV cache), (3) cost at scale.
(function () {
  "use strict";

  const CFG = window.LLMDIF_CONFIG;
  const STATE_KEY = "llmdif_state_v2";
  const MAX_TOKENS = 8000; // room for thinking plus the answer
  const SIDES = ["A", "B"];
  const CRITERIA = [
    { id: "accuracy", name: "Accuracy", def: "Follows the prompt and gets the facts right. Nothing made up." },
    { id: "usefulness", name: "Usefulness", def: "Could you use it as is, or with only light editing?" },
    { id: "clarity", name: "Clarity", def: "Easy to read, with the right tone and length for the reader." }
  ];

  // Built-in tasks. All text is original sample content.
  const PRESETS = [
    {
      id: "apology", name: "Customer apology email",
      system: "You are a customer service writer for an online home goods retailer. Be warm, specific and brief.",
      user: "Write an email to a customer whose sofa order (order 48213) is three weeks late because of a supplier delay. Offer a 15% refund on the order or free white glove delivery when it ships. Keep it under 150 words.",
      followup: "Now write a two sentence text message version for customers who chose SMS updates."
    },
    {
      id: "summary", name: "Executive summary of results",
      system: "You write concise, accurate summaries of financial results for senior executives. Use only the figures given and state the period for every number.",
      user: "The CEO needs three bullet points and one recommended action, under 150 words, from the notes below. Every number must keep its correct time period.\n\nNotes from the finance team (draft, figures in USD unless stated):\nQ3 FY2026 (Jul to Sep) net revenue came in at $41.2M against a plan of $42.5M, which is 3.1% short of plan but 6.2% ahead of Q3 FY2025's $38.8M; sequentially, against Q2 FY2026's $39.6M, it is up roughly 4%. Year to date (nine months) revenue is $118.9M, versus $112.4M in the same nine months last year, although last year's YTD figure was restated upward by $0.7M in August after a returns-accounting correction, so the originally reported comparable was $111.7M. Online revenue grew 22% year over year in Q3 and is now 47% of revenue (it was 41% a year ago), while stores fell 4% in the quarter and 2% YTD. Gross margin was 36.4% in Q3, down from 38.1% in Q3 last year (that is 170 basis points, or 1.7 percentage points, not a 1.7% decline), and 37.2% for the trailing twelve months; management attributes about 110 bps of the quarterly decline to shipping costs and the rest to promotions in the final six weeks of the quarter, which were extended into October. Customer acquisition cost rose 18% in Q3 to $64 per new customer (Q3 last year: $54), but the repeat purchase rate on a trailing twelve month basis improved from 31% to 34%. Inventory at quarter end was $27.3M, 12% above the $24.4M target, with roughly two thirds of the excess in outdoor furniture, a category whose sell-through typically drops after September. Operating expenses, excluding a one-time $1.1M lease termination charge in Q2, were flat as a share of revenue at 29%. Note that the board deck from October rounded Q3 revenue to $41M and quoted margin as 36%; the figures here supersede it.",
      followup: "The CEO asks: what is the single biggest risk in these numbers? Answer in two sentences and cite the figures and periods you rely on."
    },
    {
      id: "classify", name: "Label customer reviews",
      system: "Return only valid JSON. No commentary.",
      user: "Label each review as positive, negative or mixed, and give the main topic (product, delivery, price or service). Return a JSON array of objects with fields id, sentiment, topic.\n\n1. The lamp looks great but arrived with a cracked base.\n2. Fast shipping and the price beat every other site.\n3. Customer support never answered my two emails.\n4. Comfortable chair, exactly as pictured.\n5. Good quality but way too expensive for what it is.\n6. Delivery driver left it in the rain. Box was soaked.\n7. Returned it easily and got my refund in two days.\n8. Fabric started pilling after a month.",
      followup: "Add a field suggested_reply with a one sentence reply for each negative or mixed review."
    },
    {
      id: "explain", name: "Explain a model to a manager",
      system: "You explain analytics results to non-technical managers in plain words.",
      user: "A logistic regression predicting whether a bank customer accepts a credit card offer gave these odds ratios: prior_purchases 1.35, age_under_30 0.72, has_mortgage 1.18, email_opens_last_90d 1.09 (per open). Accuracy on the test set was 81% but only 9% of customers accept. Explain what this means for the marketing manager in under 200 words, including one caution about the accuracy number.",
      followup: "The manager asks: so which customers should we send the offer to first? Answer in three bullets."
    },
    { id: "custom", name: "Write my own", system: "You are a helpful assistant.", user: "", followup: "" }
  ];

  const $ = (id) => document.getElementById(id);
  let models = [];
  let app = fresh();

  function fresh() {
    const p = PRESETS[0];
    return {
      presetId: p.id, user: p.user, followup: p.followup,
      side: { A: { model: "", system: p.system, turns: [], error: "" }, B: { model: "", system: p.system, turns: [], error: "" } },
      scores: { A: {}, B: {} }, volumeExp: 3, turnsPerConv: 1, kv: false, recModel: "", recommendation: "", reflection: ""
    };
  }
  function save() { try { localStorage.setItem(STATE_KEY, JSON.stringify(app)); } catch (e) { /* ignore */ } }
  function load() {
    try { const raw = localStorage.getItem(STATE_KEY); if (raw) app = Object.assign(fresh(), JSON.parse(raw)); } catch (e) { app = fresh(); }
  }

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
  function info(id) { return models.find(m => m.id === id) || { id: id, label: id, in_per_m: 0, out_per_m: 0, context: 0 }; }
  function sec(ms) { return ms == null ? "n/a" : (ms / 1000).toFixed(2) + " s"; }
  function n(x) { return Number(x || 0).toLocaleString(); }
  function money(x) {
    const v = Number(x || 0);
    if (v >= 100) return "$" + Math.round(v).toLocaleString();
    if (v >= 1) return "$" + v.toFixed(2);
    return "$" + v.toFixed(v < 0.01 ? 5 : 3);
  }
  function answerTokens(t) { return Math.max(0, (t.output_tokens || 0) - (t.reasoning_tokens || 0)); }

  // ---------- setup ----------
  async function setup() {
    try { if (!models.length) models = await DMB.models(); } catch (e) { $("runErr").textContent = "Could not load the model list. Reload the page."; return; }
    for (const s of SIDES) {
      const sel = $("model" + s);
      sel.innerHTML = models.map(m => '<option value="' + esc(m.id) + '">' + esc(m.label) + "</option>").join("");
      if (!app.side[s].model || !models.some(m => m.id === app.side[s].model)) app.side[s].model = models[s === "A" ? 0 : 1].id;
      sel.value = app.side[s].model;
      $("system" + s).value = app.side[s].system;
    }
    $("preset").innerHTML = PRESETS.map(p => '<option value="' + p.id + '">' + esc(p.name) + "</option>").join("");
    $("preset").value = app.presetId;
    $("user").value = app.user;
    $("followup").value = app.followup;
  }

  // ---------- running ----------
  function messagesFor(s, upToTurn) {
    const side = app.side[s];
    const msgs = [{ role: "system", content: side.system }, { role: "user", content: app.user }];
    for (let i = 0; i < upToTurn; i++) {
      const t = side.turns[i];
      if (!t) break;
      msgs.push({ role: "assistant", content: t.text });
      if (i === 0) msgs.push({ role: "user", content: app.followup });
    }
    return msgs;
  }

  async function runTurn(turnIndex) {
    $("runErr").textContent = "";
    $("run").disabled = true; $("sendFollowup").disabled = true;
    const jobs = SIDES.map(async (s) => {
      const side = app.side[s];
      if (turnIndex === 1 && !side.turns[0]) return;
      side.error = "";
      side.turns = side.turns.slice(0, turnIndex);
      side.live = { reasoning: "", text: "" };
      render();
      try {
        const r = await DMB.chat({
          model: side.model, messages: messagesFor(s, turnIndex), max_tokens: MAX_TOKENS, stream: true,
          label: "Model " + s + " turn " + (turnIndex + 1),
          onReasoning: (piece, all) => { side.live.reasoning = all; renderAnswer(s); },
          onDelta: (piece, all) => { side.live.text = all; renderAnswer(s); }
        });
        side.turns[turnIndex] = {
          text: r.text, reasoning: r.reasoning_text || "", ttft_ms: r.ttft_ms, total_ms: r.total_ms,
          input_tokens: r.usage.input_tokens, output_tokens: r.usage.output_tokens,
          reasoning_tokens: r.usage.reasoning_tokens, cached_tokens: r.usage.cached_tokens,
          cost_usd: r.usage.cost_usd, finish_reason: r.finish_reason
        };
        if (!r.text && r.finish_reason === "length") side.error = "This model used its whole output limit thinking and never wrote an answer. That is a lesson in itself: thinking tokens cost money and time.";
      } catch (e) {
        side.error = e.message;
      }
      side.live = null;
      save();
      render();
    });
    await Promise.allSettled(jobs);
    $("run").disabled = false; $("sendFollowup").disabled = false;
    render();
  }

  function runFirst() {
    app.user = $("user").value.trim();
    if (!app.user) { $("runErr").textContent = "Write a prompt first."; return; }
    for (const s of SIDES) { app.side[s].turns = []; app.side[s].error = ""; }
    app.scores = { A: {}, B: {} };
    save();
    runTurn(0);
  }

  function runFollowup() {
    app.followup = $("followup").value.trim();
    if (!app.followup) return;
    save();
    runTurn(1);
  }

  // ---------- rendering ----------
  function renderAnswer(s) {
    const side = app.side[s];
    const box = $("out" + s);
    $("name" + s).textContent = "Model " + s + " · " + info(side.model).label;
    const blocks = [];
    const turns = side.turns.slice();
    const showTurn = (i, t, live) => {
      blocks.push('<div class="who">' + (i === 0 ? "Answer" : "Answer to follow-up") + "</div>");
      const thinking = live ? live.reasoning : t.reasoning;
      if (thinking) blocks.push('<details class="thinking"' + (live && !live.text ? " open" : "") + '><summary>Thinking' + (t && t.reasoning_tokens ? " (" + n(t.reasoning_tokens) + " tokens)" : "...") + "</summary><div>" + esc(thinking) + "</div></details>");
      else if (t && t.reasoning_tokens) blocks.push('<details class="thinking"><summary>Thinking (' + n(t.reasoning_tokens) + " tokens, hidden by the provider)</summary><div>This model thought before answering but does not show its thinking. You still pay for it.</div></details>");
      blocks.push("<div>" + esc(live ? (live.text || (live.reasoning ? "" : "...")) : t.text) + "</div>");
    };
    turns.forEach((t, i) => { if (t) showTurn(i, t, null); });
    if (side.live) showTurn(turns.length, null, side.live);
    if (side.error) blocks.push('<p class="err">' + esc(side.error) + "</p>");
    box.className = "out" + (blocks.length ? "" : " empty");
    box.innerHTML = blocks.length ? blocks.join("") : "No response yet";
  }

  function renderMetrics() {
    const a = app.side.A.turns[0], b = app.side.B.turns[0];
    $("metricsCard").hidden = !(a || b);
    if (!(a || b)) return;
    const rows = [
      ["Time to first token", t => t.ttft_ms, sec, "low"],
      ["Total time", t => t.total_ms, sec, "low"],
      ["Input tokens", t => t.input_tokens, n, null],
      ["Thinking tokens", t => t.reasoning_tokens, n, null],
      ["Answer tokens", t => answerTokens(t), n, null],
      ["Cost", t => t.cost_usd, money, "low"]
    ];
    let h = "<tr><th></th><th class='num'>" + esc(info(app.side.A.model).label) + "</th><th class='num'>" + esc(info(app.side.B.model).label) + "</th></tr>";
    for (const [label, get, fmt, better] of rows) {
      const va = a ? get(a) : null, vb = b ? get(b) : null;
      const bestA = better && a && b && va < vb, bestB = better && a && b && vb < va;
      h += "<tr><td>" + label + "</td><td class='num" + (bestA ? " best" : "") + "'>" + (a ? fmt(va) : "-") +
        "</td><td class='num" + (bestB ? " best" : "") + "'>" + (b ? fmt(vb) : "-") + "</td></tr>";
    }
    $("metrics").innerHTML = h;
  }

  function renderStack() {
    const any = app.side.A.turns[0] || app.side.B.turns[0];
    $("turnCard").hidden = !any;
    if (!any) return;
    // Bars for each model: turn 1 = prompt + thinking + answer; turn 2 = resent history + follow-up + thinking + answer.
    const data = SIDES.map(s => {
      const side = app.side[s], t1 = side.turns[0], t2 = side.turns[1];
      if (!t1) return null;
      // The provider reports one input count. Split it between system and user prompt by text length (an estimate).
      const sysChars = (side.system || "").length, userChars = (app.user || "").length;
      const sys = Math.round(t1.input_tokens * sysChars / Math.max(1, sysChars + userChars));
      const user = t1.input_tokens - sys;
      const think1 = t1.reasoning_tokens || 0, ans1 = answerTokens(t1);
      const rows = [{ label: "Turn 1", segs: [["sys", sys], ["prompt", user], ["think", think1], ["ans1", ans1]] }];
      if (t2) {
        let follow = t2.input_tokens - t1.input_tokens - ans1;
        if (follow <= 0) follow = Math.ceil((app.followup || "").length / 4);
        rows.push({ label: "Turn 2", segs: [["sys", sys], ["prompt", user], ["ans1", ans1], ["follow", follow], ["think", t2.reasoning_tokens || 0], ["ans2", answerTokens(t2)]], input: t2.input_tokens, cached: t2.cached_tokens });
      }
      return { s: s, name: info(side.model).label, ctx: info(side.model).context, rows: rows };
    }).filter(Boolean);
    const max = Math.max(1, ...data.flatMap(d => d.rows.map(r => r.segs.reduce((a, x) => a + x[1], 0))));
    const names = { sys: "System prompt", prompt: "User prompt", ans1: "First answer", follow: "Follow-up", ans2: "Second answer", think: "Thinking" };
    let h = '<div class="legend">' + ["sys", "prompt", "ans1", "follow", "ans2", "think"].map(k => '<span><i class="seg ' + k + '"></i>' + names[k] + "</span>").join("") + "</div>";
    for (const d of data) {
      h += '<div><div class="model">' + esc(d.name) + "</div>";
      for (const r of d.rows) {
        const tot = r.segs.reduce((a, x) => a + x[1], 0);
        h += '<div class="row"><span class="lab">' + r.label + '</span><div class="bar">' +
          r.segs.filter(x => x[1] > 0).map(x => '<span class="seg ' + x[0] + '" style="width:' + (100 * x[1] / max).toFixed(2) + '%" data-tip="' + names[x[0]] + ": " + n(x[1]) + " tokens" + (x[0] === "sys" || x[0] === "prompt" ? " (estimated from length)" : "") + '"></span>').join("") +
          '</div><span class="tot">' + n(tot) + " tok</span></div>";
      }
      h += "</div>";
    }
    $("stack").innerHTML = h;
    const withT2 = data.filter(d => d.rows[1]);
    const note = "Turn 2 resends the system prompt, your prompt and the first answer, because the model has no memory between requests, so a long system prompt is paid for on every turn. Thinking is billed once and not resent." +
      (withT2.length ? " A key value (KV) cache is an efficient way to save previous conversation turns. It is billed at a discount but still fills the context window." : "");
    $("stackNote").textContent = note;
  }

  function renderRubric() {
    const ready = app.side.A.turns[0] && app.side.B.turns[0];
    $("scoreCard").hidden = !ready;
    if (!ready) return;
    let h = '<div class="head">Criterion</div><div class="head">' + esc(info(app.side.A.model).label) + '</div><div class="head">' + esc(info(app.side.B.model).label) + "</div>";
    for (const c of CRITERIA) {
      h += '<div class="crit"><strong>' + c.name + "</strong><span>" + c.def + "</span></div>";
      for (const s of SIDES) {
        const v = app.scores[s][c.id] || 3;
        h += '<div class="slider"><input type="range" min="1" max="5" step="1" value="' + v + '" data-s="' + s + '" data-c="' + c.id + '" aria-label="' + c.name + " for model " + s + '"><output>' + v + "</output></div>";
      }
    }
    $("rubric").innerHTML = h;
    $("rubric").querySelectorAll("input").forEach(el => {
      const write = () => {
        app.scores[el.dataset.s][el.dataset.c] = Number(el.value);
        el.nextElementSibling.textContent = el.value;
        save();
      };
      el.addEventListener("input", write);
      if (!app.scores[el.dataset.s][el.dataset.c]) app.scores[el.dataset.s][el.dataset.c] = Number(el.value);
    });
    save();
  }

  // Cost of one conversation with T turns, from this session's measured tokens and list prices.
  function conversationCost(s, T, kv) {
    const side = app.side[s], t1 = side.turns[0], t2 = side.turns[1];
    if (!t1) return null;
    const m = info(side.model);
    const prompt = t1.input_tokens, out = t1.output_tokens, ans = answerTokens(t1);
    const follow = t2 ? Math.max(1, t2.input_tokens - prompt - ans) : Math.ceil((app.followup || app.user).length / 4);
    let inTok = 0, inCost = 0, outCost = 0;
    for (let t = 1; t <= T; t++) {
      const fresh = t === 1 ? prompt : follow;
      const prior = t === 1 ? 0 : prompt + (t - 1) * ans + (t - 2) * follow;
      inTok += fresh + prior;
      inCost += (fresh * m.in_per_m + prior * m.in_per_m * (kv ? 0.1 : 1)) / 1e6;
      outCost += out * m.out_per_m / 1e6;
    }
    return { inTok: inTok, outTok: out * T, inCost: inCost, outCost: outCost, total: inCost + outCost };
  }

  function renderScale() {
    const ready = app.side.A.turns[0] || app.side.B.turns[0];
    $("scaleCard").hidden = !ready;
    if (!ready) return;
    const vol = Math.round(Math.pow(10, app.volumeExp));
    $("volumeVal").textContent = vol.toLocaleString();
    $("turnsVal").textContent = app.turnsPerConv;
    const rows = SIDES.map(s => {
      const c = conversationCost(s, app.turnsPerConv, app.kv);
      return c ? { s: s, name: info(app.side[s].model).label, c: c, total: c.total * vol } : null;
    }).filter(Boolean);
    const max = Math.max(1e-12, ...rows.map(r => r.total));
    $("scale").innerHTML = rows.map(r =>
      '<div class="scale-model"><div class="name">' + esc(r.name) + '</div><div class="big">' + money(r.total) + '</div>' +
      '<div class="sub">input ' + money(r.c.inCost * vol) + " · output " + money(r.c.outCost * vol) + " · " + n(r.c.inTok + r.c.outTok) + " tokens per conversation</div>" +
      '<div class="scale-bar" style="width:' + Math.max(2, 100 * r.total / max).toFixed(1) + '%"></div></div>'
    ).join("") + '<p class="dmb-status">Uses each model\'s list price and the tokens measured above.</p>';
  }

  function renderSubmit() {
    const ready = app.side.A.turns[0] || app.side.B.turns[0];
    $("submitCard").hidden = !ready;
    if (!ready) return;
    $("recModel").innerHTML = "<option value=''>Choose</option>" + SIDES.map(s =>
      "<option value='" + s + "'" + (app.recModel === s ? " selected" : "") + ">Model " + s + ": " + esc(info(app.side[s].model).label) + "</option>").join("");
    $("recommendation").value = app.recommendation || "";
    $("reflection").value = app.reflection || "";
  }

  function render() {
    for (const s of SIDES) renderAnswer(s);
    renderMetrics();
    renderStack();
    renderRubric();
    renderScale();
    renderSubmit();
  }

  // ---------- export ----------
  async function doExport() {
    app.recModel = $("recModel").value;
    app.recommendation = $("recommendation").value;
    app.reflection = $("reflection").value;
    save();
    $("exportErr").textContent = "";
    const missing = [];
    const sentences = (t) => t.split(/[.!?]+(?:\s|$)/).filter(x => x.trim().split(/\s+/).length >= 3).length;
    if (!SIDES.every(s => app.side[s].turns[0])) missing.push("run the prompt on both models");
    if (app.followup && !SIDES.every(s => app.side[s].turns[1])) missing.push("send the follow-up to both models");
    if (!app.recModel) missing.push("choose the model you would use");
    if (sentences(app.recommendation) < 2) missing.push("explain your choice in at least two sentences");
    if (!/\d/.test(app.recommendation)) missing.push("cite at least one measured number (cost, tokens or seconds) in your reason");
    if (sentences(app.reflection) < 3) missing.push("write a longer reflection (at least three sentences)");
    if (missing.length) { $("exportErr").textContent = "Before you download: " + missing.join(", ") + "."; return; }
    await DMB.exportBundle({
      fileTag: app.presetId,
      reflection: app.reflection,
      artifacts: {
        task: { preset: app.presetId, prompt: app.user, followup: app.followup },
        models: SIDES.map(s => ({ side: s, model: app.side[s].model, system_prompt: app.side[s].system, turns: app.side[s].turns.map(t => t && {
          ttft_ms: t.ttft_ms, total_ms: t.total_ms, input_tokens: t.input_tokens, reasoning_tokens: t.reasoning_tokens,
          answer_tokens: answerTokens(t), cached_tokens: t.cached_tokens, cost_usd: t.cost_usd }), error: app.side[s].error || null })),
        scores: app.scores,
        scale: { conversations: Math.round(Math.pow(10, app.volumeExp)), turns_per_conversation: app.turnsPerConv, kv_cache: app.kv },
        recommended: app.recModel ? { side: app.recModel, model: app.side[app.recModel].model } : null,
        recommendation: app.recommendation
      }
    });
  }

  // ---------- wiring ----------
  // Hover tooltip for the bar segments.
  function wireTooltip() {
    const tip = document.createElement("div");
    tip.className = "tip";
    tip.hidden = true;
    document.body.appendChild(tip);
    const box = $("stack");
    box.addEventListener("mousemove", (e) => {
      const seg = e.target.closest(".seg[data-tip]");
      if (!seg) { tip.hidden = true; return; }
      tip.textContent = seg.getAttribute("data-tip");
      tip.hidden = false;
      tip.style.left = (e.clientX + 12) + "px";
      tip.style.top = (e.clientY - 34) + "px";
    });
    box.addEventListener("mouseleave", () => { tip.hidden = true; });
  }

  function wire() {
    wireTooltip();
    for (const s of SIDES) {
      $("model" + s).addEventListener("change", () => { app.side[s].model = $("model" + s).value; app.side[s].turns = []; app.side[s].error = ""; save(); render(); });
      $("system" + s).addEventListener("input", () => { app.side[s].system = $("system" + s).value; save(); });
    }
    $("preset").addEventListener("change", () => {
      const p = PRESETS.find(x => x.id === $("preset").value);
      app.presetId = p.id; app.user = p.user; app.followup = p.followup;
      for (const s of SIDES) { app.side[s].system = p.system; $("system" + s).value = p.system; }
      $("user").value = p.user; $("followup").value = p.followup;
      for (const s of SIDES) { app.side[s].turns = []; app.side[s].error = ""; }
      app.scores = { A: {}, B: {} };
      save();
      render();
    });
    $("user").addEventListener("input", () => { app.user = $("user").value; save(); });
    $("followup").addEventListener("input", () => { app.followup = $("followup").value; save(); });
    $("run").addEventListener("click", runFirst);
    $("sendFollowup").addEventListener("click", runFollowup);
    $("volume").addEventListener("input", () => { app.volumeExp = Number($("volume").value); save(); renderScale(); });
    $("turns").addEventListener("input", () => { app.turnsPerConv = Number($("turns").value); save(); renderScale(); });
    $("kv").addEventListener("change", () => { app.kv = $("kv").checked; save(); renderScale(); });
    for (const id of ["recommendation", "reflection"]) $(id).addEventListener("input", () => { app[id] = $(id).value; save(); });
    $("recModel").addEventListener("change", () => { app.recModel = $("recModel").value; save(); });
    $("export").addEventListener("click", doExport);
    $("reset").addEventListener("click", async () => {
      const ok = await DMB.confirmModal("Clear and start over?", "This clears your answers, ratings and session cost from this browser so you can try again. Download your submission first if you need it. Your access code stays saved.", "Clear everything");
      if (!ok) return;
      try { localStorage.removeItem(STATE_KEY); } catch (e) { /* ignore */ }
      DMB.newSession();
      app = fresh();
      $("volume").value = app.volumeExp; $("turns").value = app.turnsPerConv; $("kv").checked = app.kv;
      $("runErr").textContent = "";
      await setup();
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }

  async function start() {
    DMB.init({ appId: CFG.appId, assignmentId: CFG.assignmentId, appVersion: CFG.appVersion, apiBase: CFG.apiBase });
    load();
    $("volume").value = app.volumeExp; $("turns").value = app.turnsPerConv; $("kv").checked = app.kv;
    wire();
    await setup();
    render();
  }

  start();
})();
