// Book Annotator – single-page UI (no build step)

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const ENT_COLORS = {
  PERSON: "#d6336c", GPE: "#2b8a3e", LOC: "#2f9e44", FAC: "#5c940d", ORG: "#1971c2", NORP: "#7048e8",
  DATE: "#e67700", TIME: "#e67700", MONEY: "#0c8599", QUANTITY: "#0c8599", CARDINAL: "#868e96",
  ORDINAL: "#868e96", WORK_OF_ART: "#ae3ec9", EVENT: "#f76707", LAW: "#495057", LANGUAGE: "#495057", PERCENT: "#0c8599",
};
const ENT_DESC = {
  PERSON: "people, incl. fictional", GPE: "countries, cities, states", LOC: "non-political locations", FAC: "buildings, bridges, roads",
  ORG: "organisations", NORP: "nationalities, religious/political groups", DATE: "dates, periods", TIME: "times of day",
  EVENT: "named events", WORK_OF_ART: "titles of works", LAW: "named laws", LANGUAGE: "languages", MONEY: "monetary values",
  QUANTITY: "measurements", PERCENT: "percentages", CARDINAL: "other numerals", ORDINAL: "first, second…",
};
const UPOS_DESC = {
  ADJ: "adjective", ADP: "adposition", ADV: "adverb", AUX: "auxiliary", CCONJ: "coordinating conj.", DET: "determiner",
  INTJ: "interjection", NOUN: "noun", NUM: "numeral", PART: "particle", PRON: "pronoun", PROPN: "proper noun",
  PUNCT: "punctuation", SCONJ: "subordinating conj.", SYM: "symbol", VERB: "verb", X: "other",
};
const USAS_FIELDS = {
  A: "General & abstract terms", B: "The body & the individual", C: "Arts & crafts", E: "Emotion",
  F: "Food & farming", G: "Government & public", H: "Architecture, housing & the home", I: "Money & commerce",
  K: "Entertainment, sports & games", L: "Life & living things", M: "Movement, location, travel & transport",
  N: "Numbers & measurement", O: "Substances, materials, objects & equipment", P: "Education",
  Q: "Language & communication", S: "Social actions, states & processes", T: "Time", W: "World & environment",
  X: "Psychological actions, states & processes", Y: "Science & technology", Z: "Names & grammar",
};
const LEVEL_INFO = {
  fixed: ["Fixed", "Automatic output is taken as is. Locked – unlock to correct errors."],
  suggestion: ["Suggestion", "Automatic output is only a suggestion. Check each sentence, correct it, then confirm."],
  manual: ["Manual", "Annotated from scratch. Mark each sentence done when finished."],
};
const NARRATOR = "narrator";
const CORE = new Set(["speech", "quotes", "entities", "pos", "sentences"]);

async function api(path, opts = {}) {
  const init = { ...opts };
  if (opts.json !== undefined) {
    init.body = JSON.stringify(opts.json);
    init.headers = { "Content-Type": "application/json" };
  }
  const r = await fetch(path, init);
  checkUiVersion(r.headers.get("X-UI-Version"));
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).detail || msg; } catch {}
    toast(msg, 3500);
    throw new Error(msg);
  }
  return r.json();
}

/** The server reports the version of the UI files; if they changed while this
 *  page was open, ask for a reload instead of running outdated code. */
let uiVersion = null;
function checkUiVersion(v) {
  if (!v) return;
  if (uiVersion === null) { uiVersion = v; return; }
  if (v !== uiVersion && !document.querySelector("#update-banner")) {
    const b = document.createElement("div");
    b.id = "update-banner";
    b.innerHTML = `Book Annotator was updated. <button class="btn small-btn inline">Reload page</button>`;
    b.querySelector("button").onclick = () => location.reload();
    document.body.appendChild(b);
  }
}

function toast(msg, ms = 1800) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}

// ------------------------------------------------------------------ state
const S = {
  book: null,          // {meta, layers, characters, chapters, n_pages, n_sentences, n_annotated, can_undo}
  page: 0,
  data: null,          // page payload
  sents: new Map(),    // sid -> sentence
  paraOf: new Map(),   // sid -> paragraph id
  order: [],           // sids on page
  toks: new Map(),     // token index -> {tok, sid}
  sel: new Set(),      // selected sentences
  cur: null,
  anchor: null,
  tsel: null,          // selected token range {a, b} (inclusive)
  tanchor: null,
  bsel: null,          // sentence whose start boundary is selected (move tool)
  segTool: "split",
  filter: "",
  candidates: null,
  issues: null,
  activeLayer: "speech",
  lastLabels: {},      // layer id -> last label/value applied (for p)
};

const bid = () => encodeURIComponent(S.book.meta.id);
const layer = (id) => S.book.layers.find((l) => l.id === id);
const activeLayer = () => layer(S.activeLayer) || S.book.layers[0];
const levelOf = (l) => l.level || (l.source === "auto" ? "fixed" : "manual");
const ready = (l) => (l.status || "ready") === "ready";
/** layers whose sentences carry a reviewed/done state */
const tracksReview = (l) => levelOf(l) !== "fixed";
const isSuggestion = (l, s) => levelOf(l) === "suggestion" && !s.rev.includes(l.id);
/** modes in which the selection is a range of words */
const tokenMode = (m = mode()) => m === "span" || m === "attr" || m === "speech";
const SPAN_KINDS = new Set(["token-span", "speech"]);

// speech & thought passages: label "DS:c3" = category + speaker
const speechTypes = () => S.book?.speech_types || [];
const typeInfo = (code) => speechTypes().find((t) => t.code === code);
function parseLabel(label) {
  const [type, speaker] = String(label).split(":");
  return { type: type || "DS", speaker: speaker || "?" };
}
function speakerName(id) { return id === "?" ? "unknown" : charById(id)?.name || id; }
function speakerColor(id) { return charById(id)?.color || "#868e96"; }

function allowedLevels(l) {
  if (l.kind === "speech" || l.kind === "sentence-label") return ["suggestion", "manual"];
  if (l.kind === "segmentation") return ["fixed", "suggestion"];
  if (l.source === "manual") return ["manual"];
  return ["fixed", "suggestion", "manual"];
}

/** What clicks and keys do right now, derived from the active layer. */
function mode() {
  const l = activeLayer();
  if (!l || !ready(l) || l.locked) return "view";
  return { speech: "speech", "token-span": "span", "token-attr": "attr", segmentation: "seg" }[l.kind] || "view";
}

// ------------------------------------------------------------------ router
window.addEventListener("hashchange", route);
route();

async function route() {
  const m = location.hash.match(/^#\/book\/([^/]+)(?:\/(\d+))?/);
  if (m) await openBook(decodeURIComponent(m[1]), Number(m[2] || 0));
  else { S.book = null; showLibrary(); }
}

// ------------------------------------------------------------------ library
let pollTimer = null;

async function showLibrary() {
  $("#workspace").hidden = true;
  $("#library").hidden = false;
  $("#crumbs").innerHTML = "";
  $("#topbar-right").innerHTML = "";
  await renderBooks();
}

async function renderBooks() {
  const books = await api("/api/books");
  const el = $("#books");
  if (!books.length) {
    el.innerHTML = `<div class="empty">No books yet. Upload a .txt file to start your corpus.</div>`;
  } else {
    el.innerHTML = books.map((b) => {
      const rd = b.status === "ready";
      const pct = rd ? Math.round((100 * (b.n_annotated || 0)) / (b.n_sentences || 1)) : Math.round(100 * (b.progress || 0));
      const stats = rd
        ? `${b.n_sentences.toLocaleString()} sentences · ${b.n_tokens.toLocaleString()} tokens · ${pct}% speech reviewed`
        : b.status === "error" ? `Error: ${esc(b.message)}` : `${b.status} ${pct}% ${esc(b.message || "")}`;
      return `<div class="book ${b.status}">
        <div><h3>${esc(b.title)}</h3><div class="stats">${esc(b.author || "")}</div></div>
        <div class="stats">${stats}</div>
        <div class="bar"><i style="width:${pct}%"></i></div>
        <div class="row">
          ${rd ? `<a class="btn primary" href="#/book/${encodeURIComponent(b.id)}">Annotate</a>
                  <a class="btn" href="/api/books/${encodeURIComponent(b.id)}/export.tsv">TSV</a>` : ""}
          ${b.status === "error" ? `<button class="btn" data-reprocess="${esc(b.id)}">Retry</button>` : ""}
          <button class="btn ghost danger" data-del="${esc(b.id)}" style="margin-left:auto">Delete</button>
        </div></div>`;
    }).join("");
  }
  clearTimeout(pollTimer);
  if (books.some((b) => b.status === "queued" || b.status === "processing") && !S.book) {
    pollTimer = setTimeout(renderBooks, 1500);
  }
}

$("#books").addEventListener("click", async (e) => {
  const del = e.target.closest("[data-del]");
  if (del && confirm(`Delete “${del.dataset.del}” and all its annotations? This cannot be undone.`)) {
    await api(`/api/books/${del.dataset.del}`, { method: "DELETE" });
    renderBooks();
  }
  const rp = e.target.closest("[data-reprocess]");
  if (rp) { await api(`/api/books/${rp.dataset.reprocess}/reprocess`, { method: "POST" }); renderBooks(); }
});

const fileInput = $("#file");
const drop = $("#drop");
fileInput.addEventListener("change", () => {
  const f = fileInput.files[0];
  $("#drop-label").innerHTML = f ? `<strong>${esc(f.name)}</strong> · ${(f.size / 1e6).toFixed(1)} MB` : "";
  if (f && !$("#up-title").value) $("#up-title").value = f.name.replace(/\.txt$/i, "");
});
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  fileInput.files = e.dataTransfer.files;
  fileInput.dispatchEvent(new Event("change"));
});
$("#upload").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = fileInput.files[0];
  if (!f) return toast("Choose a .txt file first");
  const fd = new FormData();
  fd.append("file", f);
  fd.append("title", $("#up-title").value);
  fd.append("author", $("#up-author").value);
  await api("/api/books", { method: "POST", body: fd });
  e.target.reset();
  $("#drop-label").innerHTML = "<strong>Choose a .txt file</strong> or drop it here";
  toast("Uploaded – processing with spaCy…");
  renderBooks();
});

// ------------------------------------------------------------------ book
async function openBook(id, page) {
  if (!S.book || S.book.meta.id !== id) {
    const b = await api(`/api/books/${encodeURIComponent(id)}`);
    if (b.meta.status !== "ready") { toast("Book is still processing"); location.hash = "#/"; return; }
    S.book = b;
    S.activeLayer = "speech";
    try { const saved = localStorage.getItem("active-layer:" + id); if (b.layers.some((l) => l.id === saved)) S.activeLayer = saved; } catch {}
    S.data = null;
    S.candidates = S.issues = null;
    $("#add-layer").hidden = true;
    renderLayers();
    pollLayers();
  }
  $("#library").hidden = true;
  $("#workspace").hidden = false;
  renderTopbar();
  await loadPage(page);
}

function renderTopbar() {
  const b = S.book;
  $("#crumbs").innerHTML = `<span class="muted">/</span><span class="title">${esc(b.meta.title)}</span>`;
  const chapters = b.chapters.map((c) => `<option value="${c.page}">${esc(c.title)}</option>`).join("");
  $("#topbar-right").innerHTML = `
    <button class="btn" id="undo" title="Undo last edit (⌘Z)">↶ Undo</button>
    <div class="progress" id="progress"><span id="prog-txt"></span><div class="bar"><i id="prog-bar"></i></div></div>
    <div class="pagenav">
      ${chapters ? `<select id="chap"><option value="">Chapter…</option>${chapters}</select>` : ""}
      <button class="btn" id="prev" title="Previous page ([)">‹</button>
      <input id="pageno" type="number" min="1" max="${b.n_pages}"> <span class="muted">/ ${b.n_pages}</span>
      <button class="btn" id="next" title="Next page (])">›</button>
    </div>
    <a class="btn" href="/api/books/${bid()}/export.tsv">Export</a>`;
  $("#undo").onclick = undo;
  $("#prev").onclick = () => gotoPage(S.page - 1);
  $("#next").onclick = () => gotoPage(S.page + 1);
  $("#pageno").onchange = (e) => gotoPage(Number(e.target.value) - 1);
  if ($("#chap")) $("#chap").onchange = (e) => { if (e.target.value !== "") gotoPage(Number(e.target.value)); e.target.value = ""; };
  updateProgress();
}

/** Done count for the active layer: reviewed (or done) sentences. */
function layerDone(l) {
  return l.n_reviewed || 0;
}

function updateProgress() {
  const b = S.book;
  if (!$("#prog-txt")) return;
  const l = activeLayer();
  const show = tracksReview(l);
  $("#progress").style.visibility = show ? "visible" : "hidden";
  if (show) {
    const done = layerDone(l);
    const what = levelOf(l) === "manual" ? "done" : "reviewed";
    $("#prog-txt").textContent = `${l.name}: ${done.toLocaleString()} / ${b.n_sentences.toLocaleString()} ${what}`;
    $("#prog-bar").style.width = (100 * done) / b.n_sentences + "%";
  }
  $("#undo").disabled = !b.can_undo;
}

/** Apply counters returned by every edit endpoint. */
function applyResult(r) {
  if (r.n_annotated !== undefined) S.book.n_annotated = r.n_annotated;
  if (r.n_sentences !== undefined) S.book.n_sentences = r.n_sentences;
  if (r.can_undo !== undefined) S.book.can_undo = r.can_undo;
  if (r.reviewed) for (const l of S.book.layers) l.n_reviewed = r.reviewed[l.id];
  updateProgress();
}

function gotoPage(p, cursor = "first") {
  if (p < 0 || p >= S.book.n_pages) return;
  S.pendingCursor = cursor;
  location.hash = `#/book/${bid()}/${p}`;
}

async function loadPage(page, { keepScroll = false } = {}) {
  const wrap = $("#reader-wrap");
  const scroll = wrap.scrollTop;
  if (!keepScroll) $("#reader").innerHTML = `<p class="loading">Loading…</p>`;
  const data = await api(`/api/books/${bid()}/page/${page}`);
  const pageChanged = S.page !== page || !S.data;
  S.page = page;
  S.data = data;
  S.book.can_undo = data.can_undo;
  S.sents.clear();
  S.toks.clear();
  S.paraOf.clear();
  S.order = [];
  for (const p of data.paragraphs) for (const s of p.sentences) {
    S.sents.set(s.id, s);
    S.paraOf.set(s.id, p.id);
    S.order.push(s.id);
    for (const t of s.tokens) S.toks.set(t.i, { tok: t, sid: s.id });
  }
  if (pageChanged || !S.sents.has(S.cur)) {
    const want = S.pendingCursor;
    S.pendingCursor = null;
    const sid = typeof want === "number" && S.sents.has(want) ? want
      : want === "last" ? S.order[S.order.length - 1] : S.order[0];
    S.sel = new Set([sid]);
    S.cur = S.anchor = sid;
    S.tsel = null;
    S.bsel = null;
    if (tokenMode()) selectFirstTokenOfCursor();
  }
  if (S.pendingItem) { applyItemSelection(S.pendingItem); S.pendingItem = null; }
  if (S.tsel && !(S.toks.has(S.tsel.a) && S.toks.has(S.tsel.b))) S.tsel = null;
  if (S.bsel !== null && !S.sents.has(S.bsel)) S.bsel = null;
  renderReader();
  $("#pageno").value = page + 1;
  updateProgress();
  if (keepScroll) wrap.scrollTop = scroll;
  else if (pageChanged) { wrap.scrollTop = 0; scrollToCursor(); }
  renderInspector();
  renderTools();
}

async function reloadPage() { await loadPage(S.page, { keepScroll: true }); }

// ------------------------------------------------------------------ rendering
function charById(id) { return S.book.characters.find((c) => c.id === id); }

function spanColor(l, label) {
  return l.id === "entities" ? ENT_COLORS[label] || "#868e96" : l.color;
}

/** Visible layers grouped by how they are drawn, in stack order (top first). */
function renderPlan() {
  const vis = S.book.layers.filter((l) => l.visible && ready(l));
  const spans = vis.filter((l) => l.kind === "token-span");
  const hl = spans.find((l) => l.style === "highlight");
  const act = activeLayer();
  return {
    attrs: vis.filter((l) => l.kind === "token-attr"),
    highlight: hl,
    text: spans.filter((l) => l.style === "text"),
    dotted: spans.filter((l) => l.style === "dotted"),
    underline: spans.filter((l) => l !== hl && l.style !== "text" && l.style !== "dotted"),
    speech: layer("speech"),
    showSpeech: vis.some((l) => l.id === "speech"),
    seg: layer("sentences"),
    // review markers (○ / ✓) for the active layer
    review: act && ready(act) && tracksReview(act) ? act : null,
    issues: act?.id === "sentences",
  };
}

function inTsel(i) { return S.tsel && i >= S.tsel.a && i <= S.tsel.b; }

/** Chip at the start of a speech/thought passage: speaker · category. */
function passageChip(p, sug) {
  const { type, speaker } = parseLabel(p[1]);
  const info = typeInfo(type);
  const why = p[4]?.why ? ` – ${p[4].why}` : "";
  return `<span class="pchip${sug ? " sug" : ""}${info?.group === "thought" ? " th" : ""}${speaker === "?" ? " unk" : ""}"
    style="--c:${speakerColor(speaker)}" title="${esc(`${info?.name || type} · ${speakerName(speaker)}${why}`)}">${esc(speakerName(speaker))}<b>${esc(type)}</b></span>`;
}

function sentenceHtml(s, prevKey, plan) {
  let chips = "";
  if (plan.issues && s.issue) chips = `<span class="issue" title="${esc(s.issue)}">⚠</span>`;
  const speechSug = plan.showSpeech && isSuggestion(plan.speech, s);

  const style = [];
  let cls = "s";
  if (S.sel.has(s.id)) cls += " sel";
  if (S.cur === s.id) cls += " cur";
  if (plan.review && !s.rev.includes(plan.review.id)) cls += " unrev";

  const hl = plan.highlight;
  const hlSug = hl && isSuggestion(hl, s);
  const segSug = plan.seg && isSuggestion(plan.seg, s);
  let html = "", hlOpen = false;
  s.tokens.forEach((t, k) => {
    const next = s.tokens[k + 1];
    const h = hl && t.s[hl.id];
    if (h && (h[2] || !hlOpen)) {
      if (hlOpen) html += `</span>`;
      html += `<span class="hl${hlSug ? " sug" : ""}" style="--ec:${spanColor(hl, h[1])};--op:var(--op-${hl.id})">`;
      hlOpen = true;
    }
    const shadows = [];
    let ulLabels = "";
    const labelOf = (l, x, sug) => (x[3] && l.showLabels !== false && (l.labels || []).length !== 1)  // end of span
      ? `<span class="ul-l${sug ? " sug" : ""}" style="color:${l.color}">${esc(x[1])}</span>` : "";
    plan.underline.forEach((l, n) => {
      const x = t.s[l.id];
      if (!x) return;
      const sug = isSuggestion(l, s);
      shadows.push(`0 ${2 + n * 3}px 0 0 color-mix(in srgb, ${l.color} calc(var(--op-${l.id}) * ${sug ? 40 : 100}%), transparent)`);
      ulLabels += labelOf(l, x, sug);
    });
    const dot = plan.dotted.find((l) => t.s[l.id]);
    if (dot) ulLabels += labelOf(dot, t.s[dot.id], isSuggestion(dot, s));
    // speech & thought passage covering this word
    const p = plan.showSpeech ? t.s.speech : null;
    const pNext = p && next && next.s.speech && next.s.speech[0] === p[0];
    const sameSpan = (l) => t.s[l.id] && next.s[l.id] && t.s[l.id][0] === next.s[l.id][0];
    const cont = next && t.ws && (pNext || plan.underline.some(sameSpan) || (dot && sameSpan(dot)));
    const textLayers = plan.text.filter((l) => t.s[l.id]);
    let tcls = "tk";
    if (textLayers.length) tcls += isSuggestion(textLayers[0], s) ? " tx sug" : " tx";
    if (dot) tcls += " dt";
    if (p) {
      const { type, speaker } = parseLabel(p[1]);
      tcls += " psg" + (typeInfo(type)?.group === "thought" ? " th" : "") + (speechSug ? " sug" : "")
        + (p[2] ? " pb" : "") + (p[3] ? " pe" : "") + (speaker === "?" ? " unk" : "");
      if (p[2]) html += passageChip(p, speechSug);
    }
    if (inTsel(t.i)) tcls += " tsel";
    if (t.i === s.start) {
      tcls += " first";
      if (segSug) tcls += " bsug";
      if (S.bsel === s.id) tcls += " bsel";
    }
    const tstyle = [];
    if (shadows.length) tstyle.push(`box-shadow:${shadows.join(",")}`);
    if (textLayers.length) tstyle.push(`--tc:${textLayers[0].color};--top:var(--op-${textLayers[0].id})`);
    if (dot) tstyle.push(`--dc:color-mix(in srgb, ${dot.color} calc(var(--op-${dot.id}) * 100%), transparent)`);
    if (p) tstyle.push(`--pc:${speakerColor(parseLabel(p[1]).speaker)}`);
    let il = "";
    for (const l of plan.attrs) {
      const v = t.a[l.id] || "";
      const show = v && !(l.id === "pos" && v === "PUNCT");
      il += `<span class="ia${isSuggestion(l, s) ? " sug" : ""}" style="color:${l.color};opacity:var(--op-${l.id})" title="${esc(t.d[l.id] || v)}">${show ? esc(v) : "&nbsp;"}</span>`;
    }
    html += `<span class="${tcls}" data-i="${t.i}" style="${tstyle.join(";")}"><span class="w">${esc(t.t)}${cont ? " " : ""}</span>${il}</span>${ulLabels}`;
    if (hlOpen && (!h || h[3])) {
      if (h && hl.showLabels !== false) html += `<span class="el" style="color:${spanColor(hl, h[1])}">${esc(h[1])}</span>`;
      html += `</span>`;
      hlOpen = false;
    }
    if (!cont) html += t.ws;
  });
  if (hlOpen) html += `</span>`;
  if (plan.review) {
    const done = s.rev.includes(plan.review.id);
    const word = levelOf(plan.review) === "manual" ? "done" : "reviewed";
    html += `<span class="rv${done ? " ok" : ""}" data-rv="${s.id}" title="${done ? `${word} – click to undo` : `not ${word} – click or Enter to confirm`}">${done ? "✓" : "○"}</span>`;
  }
  return { html: `<span class="${cls}" data-sid="${s.id}" style="${style.join(";")}"><span class="chips">${chips}</span>${html}</span> `, key: null };
}

function renderReader() {
  const plan = renderPlan();
  let out = "", prevKey = null;
  for (const p of S.data.paragraphs) {
    const text1 = p.sentences.length === 1 ? p.sentences[0].tokens.map((t) => t.t).join(" ") : "";
    const isChapter = /^(chapter|book|part|volume|stave)\b/i.test(text1) && text1.length < 80;
    out += `<p data-para="${p.id}"${isChapter ? ` class="chapter"` : ""}>`;
    for (const s of p.sentences) {
      const r = sentenceHtml(s, prevKey, plan);
      out += r.html;
      prevKey = r.key;
    }
    out += `</p>`;
    prevKey = null;
  }
  const reader = $("#reader");
  reader.innerHTML = out;
  reader.classList.toggle("il", plan.attrs.length > 0);
  reader.dataset.mode = mode();
  reader.dataset.segtool = S.segTool;
  applyLayerStyles();
  renderPager();
}

function renderPager() {
  const p = S.page, n = S.book.n_pages;
  $("#pager-bottom").innerHTML =
    `<button class="btn" ${p === 0 ? "disabled" : ""} id="pb-prev">‹ Previous page</button>
     <span class="muted small">page ${p + 1} of ${n} · sentences ${S.data.first_sentence + 1}–${S.data.last_sentence + 1}</span>
     <button class="btn" ${p >= n - 1 ? "disabled" : ""} id="pb-next">Next page ›</button>`;
  $("#pb-prev").onclick = () => gotoPage(p - 1);
  $("#pb-next").onclick = () => gotoPage(p + 1);
}

function refreshSelectionClasses() {
  for (const el of $("#reader").querySelectorAll(".s")) {
    const sid = Number(el.dataset.sid);
    el.classList.toggle("sel", S.sel.has(sid));
    el.classList.toggle("cur", S.cur === sid);
  }
  for (const el of $("#reader").querySelectorAll(".tk")) el.classList.toggle("tsel", inTsel(Number(el.dataset.i)));
  for (const el of $("#reader").querySelectorAll(".tk.first")) {
    el.classList.toggle("bsel", S.bsel !== null && S.toks.get(Number(el.dataset.i))?.sid === S.bsel);
  }
  renderInspector();
  renderTools();
}

function scrollToCursor() {
  const el = S.tsel ? $(`.tk[data-i="${S.tsel.b}"]`) : $(`.s[data-sid="${S.cur}"]`);
  if (el) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

// ------------------------------------------------------------------ layers panel
const EYE = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>`;
const LOCK = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;
const UNLOCK = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/></svg>`;
const KIND_LABEL = { speech: "passages", "token-span": "spans", "token-attr": "token tags", segmentation: "segmentation" };

function levelSub(l) {
  const lv = levelOf(l);
  if (lv === "fixed") return `fixed${l.edited ? " · edited" : ""}`;
  const pct = Math.floor((100 * layerDone(l)) / S.book.n_sentences);
  return `${lv} · ${pct}%`;
}

function renderLayers() {
  try { localStorage.setItem("active-layer:" + S.book.meta.id, S.activeLayer); } catch {}
  const L = S.book.layers;
  $("#layers").innerHTML = L.map((l) => {
    const st = l.status || "ready";
    const sub = st === "running" ? `computing ${Math.round(100 * (l.progress || 0))}%`
      : st === "error" ? "error" : `${levelSub(l)} · ${KIND_LABEL[l.kind] || l.kind}`;
    return `
    <li class="layer${l.id === S.activeLayer ? " active" : ""}${l.visible ? "" : " hidden"} ${st} lv-${levelOf(l)}" data-layer="${l.id}" draggable="true">
      <button class="ic eye${l.visible ? "" : " off"}" title="Show / hide">${EYE}</button>
      <span class="thumb" style="--c:${l.color};--o:${l.opacity}"></span>
      <span class="ln">${esc(l.name)}<small>${sub}</small>
        ${st === "running" ? `<span class="mini-bar"><i style="width:${100 * (l.progress || 0)}%"></i></span>` : ""}</span>
      <button class="ic lock${l.locked ? "" : " off unlocked"}" title="${l.locked ? "Locked – click to enable editing" : "Editable – click to lock"}">${l.locked ? LOCK : UNLOCK}</button>
    </li>`;
  }).join("");
  applyLayerStyles();
  renderLayerProps();
}

function renderLayerProps() {
  const a = activeLayer();
  const el = $("#layer-props");
  if (!a || !S.book) { el.innerHTML = ""; return; }
  const st = a.status || "ready";
  const lv = levelOf(a);
  let html = `<label>Opacity <input type="range" id="op" min="0" max="1" step="0.05" value="${a.opacity}"> <span id="opv">${Math.round(a.opacity * 100)}%</span></label>`;
  if (st === "running") html += `<p>Computing… ${esc(a.message || "")}</p>`;
  else if (st === "error") html += `<p class="err">${esc(a.message)}</p>`;
  else {
    const levels = allowedLevels(a);
    html += `<div class="levels">${["fixed", "suggestion", "manual"].map((x) =>
      `<button class="lvl${x === lv ? " on" : ""}" data-level="${x}" ${levels.includes(x) ? "" : "disabled"} title="${esc(LEVEL_INFO[x][1])}">${LEVEL_INFO[x][0]}</button>`).join("")}</div>
      <p class="hint">${esc(LEVEL_INFO[lv][1])}${a.source === "auto" ? ` Source: ${esc(a.annotator || "spaCy")}${a.edited ? ", manually edited" : ""}.` : ""}</p>`;
  }
  if (a.kind === "token-span" && ready(a)) {
    html += `<label class="check-row"><input type="checkbox" id="show-labels" ${a.showLabels !== false ? "checked" : ""}> Show labels in the text</label>`;
  }
  if (!CORE.has(a.id)) html += `<button class="btn ghost danger small-btn" id="del-layer">Delete layer</button>`;
  el.innerHTML = html;
  if ($("#show-labels")) $("#show-labels").onchange = (e) => { a.showLabels = e.target.checked; saveLayers(); renderReader(); };

  $("#op").oninput = (e) => {
    a.opacity = Number(e.target.value);
    $("#opv").textContent = Math.round(a.opacity * 100) + "%";
    $(`.layer[data-layer="${a.id}"] .thumb`).style.setProperty("--o", a.opacity);
    applyLayerStyles();
    saveLayers();
  };
  for (const b of el.querySelectorAll("[data-level]")) b.onclick = () => setLevel(a, b.dataset.level);
  if ($("#del-layer")) $("#del-layer").onclick = async () => {
    if (!confirm(`Delete layer “${a.name}”? This cannot be undone.`)) return;
    await api(`/api/books/${bid()}/layers/${a.id}`, { method: "DELETE" });
    S.book.layers = S.book.layers.filter((l) => l.id !== a.id);
    S.activeLayer = "speech";
    syncSelectionToMode();
    renderLayers();
    reloadPage();
  };
}

async function setLevel(l, level) {
  if (level === levelOf(l)) return;
  let clear = false;
  if (level === "manual" && l.source === "auto" && (l.kind === "token-span" || l.kind === "token-attr")) {
    clear = confirm(`Annotate “${l.name}” manually.\n\nOK: remove the automatic annotations and start from scratch.\nCancel: keep them as a starting point.\n\n(Either way you can undo with ⌘Z.)`);
  }
  const r = await api(`/api/books/${bid()}/layers/${l.id}/level`, { method: "PUT", json: { level, clear } });
  switchLayer(l.id);
  Object.assign(l, { level: r.layer.level, locked: r.layer.locked });
  applyResult(r);
  syncSelectionToMode();
  l.visible = true;
  renderLayers();
  saveLayers();
  await reloadPage();
  toast(`${l.name}: ${LEVEL_INFO[level][0]}`);
}

async function setLocked(l, locked) {
  if (!locked) {
    switchLayer(l.id); // ends editing on the previously active layer
    l.visible = true;
  }
  l.locked = locked;
  syncSelectionToMode();
  renderLayers();
  saveLayers();
  renderReader();
  renderTools();
  renderInspector();
  updateProgress();
}

function applyLayerStyles() {
  const root = document.documentElement.style;
  for (const l of S.book.layers) {
    root.setProperty("--op-" + l.id, l.opacity);
    root.setProperty("--c-" + l.id, l.color);
  }
  const sl = layer("sentences");
  $("#reader").classList.toggle("show-sentences", !!sl?.visible);
}

let saveLayersT;
function saveLayers() {
  clearTimeout(saveLayersT);
  saveLayersT = setTimeout(() => api(`/api/books/${bid()}/layers`, {
    method: "PUT",
    json: { layers: S.book.layers.map(({ id, visible, opacity, locked, color, name, labels, style, showLabels }) => ({ id, visible, opacity, locked, color, name, labels, style, showLabels })) },
  }), 300);
}

/** Make `lid` the active layer. Leaving a layer ends its editing session:
 *  a fixed layer that was unlocked for editing is locked again, and the
 *  selection made with the old layer's tools is dropped. */
function switchLayer(lid) {
  const prev = activeLayer();
  if (prev && prev.id !== lid) {
    if (levelOf(prev) === "fixed" && !prev.locked && ready(prev)) {
      prev.locked = true;
      saveLayers();
      toast(`${prev.name}: editing finished, locked again`);
    }
    S.filter = "";
    S.bsel = null;
    S.tsel = null;
    S.tanchor = null;
    if (S.cur !== null) { S.sel = new Set([S.cur]); S.anchor = S.cur; }
  }
  S.activeLayer = lid;
  syncSelectionToMode();
}

/** Keep only the kind of selection the current mode works with:
 *  words for span/tag layers, a boundary for segmentation, sentences otherwise. */
function syncSelectionToMode() {
  const m = mode();
  const tokenLayer = ["token-span", "token-attr", "speech"].includes(activeLayer()?.kind);
  if (tokenMode(m)) { if (!S.tsel) selectFirstTokenOfCursor(); }
  else if (!tokenLayer) { S.tsel = null; S.tanchor = null; } // read-only token layers keep a browsed item
  if (activeLayer()?.kind !== "segmentation") S.bsel = null;
}

function activate(lid) {
  switchLayer(lid);
  renderLayers();
  renderReader();
  renderTools();
  renderInspector();
  updateProgress();
}

$("#layers").addEventListener("click", (e) => {
  const li = e.target.closest(".layer");
  if (!li) return;
  const l = layer(li.dataset.layer);
  if (e.target.closest(".eye")) { l.visible = !l.visible; renderLayers(); saveLayers(); renderReader(); return; }
  if (e.target.closest(".lock")) return setLocked(l, !l.locked);
  activate(l.id);
});

let dragId = null;
$("#layers").addEventListener("dragstart", (e) => { dragId = e.target.closest(".layer")?.dataset.layer; });
$("#layers").addEventListener("dragover", (e) => e.preventDefault());
$("#layers").addEventListener("drop", (e) => {
  e.preventDefault();
  const target = e.target.closest(".layer")?.dataset.layer;
  if (!dragId || !target || dragId === target) return;
  const L = S.book.layers;
  const [moved] = L.splice(L.findIndex((l) => l.id === dragId), 1);
  L.splice(L.findIndex((l) => l.id === target), 0, moved);
  renderLayers();
  saveLayers();
  renderReader();
});

// poll while annotators run
let layerPoll = null;
async function pollLayers() {
  clearTimeout(layerPoll);
  if (!S.book) return;
  if (!S.book.layers.some((l) => l.status === "running")) return;
  layerPoll = setTimeout(async () => {
    const fresh = await api(`/api/books/${bid()}/layers`);
    const wasRunning = new Set(S.book.layers.filter((l) => l.status === "running").map((l) => l.id));
    for (const f of fresh) {
      const l = layer(f.id);
      if (l) Object.assign(l, { status: f.status, progress: f.progress, message: f.message, labels: f.labels });
      else S.book.layers.push(f);
    }
    renderLayers();
    const done = fresh.find((f) => wasRunning.has(f.id) && f.status !== "running");
    if (done) {
      toast(done.status === "ready" ? `Layer “${done.name}” is ready` : `Layer “${done.name}” failed`);
      await reloadPage();
    }
    pollLayers();
  }, 1000);
}

// ------------------------------------------------------------------ add layer
$("#add-layer-btn").addEventListener("click", async () => {
  const box = $("#add-layer");
  if (!box.hidden) { box.hidden = true; return; }
  const cat = await api("/api/annotators");
  box.hidden = false;
  const levelSelect = `<label>Annotation level <select name="level">
      <option value="fixed">Fixed – take the output as is</option>
      <option value="suggestion">Suggestion – review every sentence</option></select></label>`;
  box.innerHTML = `<div class="al-head"><b>Add layer</b><button class="x" id="al-close">×</button></div>` + cat.map((a) => `
    <div class="annot${a.available ? "" : " na"}" data-aid="${a.id}">
      <div class="an-name"><span class="dot" style="background:${a.color}"></span>${esc(a.name)}
        <small>${a.source === "auto" ? "automatic" : "manual"} · ${KIND_LABEL[a.kind]}</small></div>
      <div class="an-desc">${esc(a.description)}</div>
      ${a.available ? "" : `<div class="an-missing">Not installed (${esc(a.missing)}). Run:<code>${esc(a.install)}</code></div>`}
      ${a.available ? `<form class="an-form">${a.options.map((o) => o.type === "textarea"
        ? `<label>${esc(o.label)}${o.file ? ` <input type="file" accept=".txt,.tsv,.csv" data-fill="${o.id}">` : ""}</label><textarea name="${o.id}" rows="5" placeholder="river\nflood*\tWATER_MOVEMENT"></textarea>`
        : o.type === "checks"
          ? `<fieldset class="checks"><legend>${esc(o.label)}</legend>${o.choices.map((c) => `
              <label class="check"><input type="checkbox" name="${o.id}" value="${esc(c.value)}" ${c.default ? "checked" : ""}>
                <span>${esc(c.label)}<small>${esc(c.hint || "")}</small></span></label>`).join("")}</fieldset>`
          : `<label>${esc(o.label)}<input name="${o.id}" value="${esc(o.default || "")}"></label>`).join("")}
        ${a.source === "auto" ? levelSelect : ""}
        <button class="btn primary small-btn">${a.source === "auto" ? "Run" : "Create"}</button></form>` : ""}
    </div>`).join("");
  $("#al-close").onclick = () => (box.hidden = true);
  for (const f of box.querySelectorAll("input[type=file][data-fill]")) {
    f.onchange = async () => { f.closest("form").querySelector(`textarea[name=${f.dataset.fill}]`).value = await f.files[0].text(); };
  }
  for (const form of box.querySelectorAll(".an-form")) {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const aid = form.closest(".annot").dataset.aid;
      const fd = new FormData(form);
      const options = Object.fromEntries([...fd].filter(([, v]) => typeof v === "string"));
      for (const box of form.querySelectorAll("fieldset.checks")) {  // multi-value options
        const name = box.querySelector("input")?.name;
        if (name) options[name] = fd.getAll(name);
      }
      const r = await api(`/api/books/${bid()}/layers`, { method: "POST", json: { annotator: aid, options } });
      const added = r.layers || [r];
      S.book.layers.splice(1, 0, ...added);
      box.hidden = true;
      activate(added[0].id);
      if (added.some((l) => l.status === "running")) pollLayers();
    };
  }
});

// ================================================================== TOOL PANELS
// The left panel shows the tools of the active layer.

function renderTools() {
  if (!S.book || !S.data) return;
  const l = activeLayer();
  const el = $("#tools");
  const keepFilter = document.activeElement?.id === "tool-filter";
  let body = "";
  if (!ready(l)) body = `<p class="hint">This layer is still being computed or failed.</p>`;
  else if (l.kind === "speech") body = speechTools(l);
  else if (l.kind === "segmentation") body = segTools(l);
  else if (l.kind === "token-attr") body = attrTools(l);
  else if (l.kind === "token-span") body = spanTools(l);
  el.innerHTML = toolHead(l) + body;
  if (keepFilter) { const f = $("#tool-filter"); f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
  highlightCharacters();
}

function toolHead(l) {
  const lv = levelOf(l);
  const done = layerDone(l);
  const prog = tracksReview(l) && ready(l)
    ? `<div class="th-prog"><div class="bar"><i style="width:${(100 * done) / S.book.n_sentences}%"></i></div>
       <span>${done.toLocaleString()} / ${S.book.n_sentences.toLocaleString()} sentences ${lv === "manual" ? "done" : "reviewed"}</span></div>` : "";
  const banner = l.locked && ready(l)
    ? `<div class="banner">${lv === "fixed" ? "Fixed automatic layer – read only." : "Layer is locked."}
        <button class="btn small-btn inline" data-act="unlock">Enable editing</button></div>`
    : lv === "fixed" && ready(l)
      ? `<div class="banner edit">Correcting a fixed layer: changes are saved, but sentences are not tracked as reviewed
          (no <kbd>Enter</kbd> / <kbd>u</kbd>). Use level <b>Suggestion</b> to review sentence by sentence.
          <button class="btn small-btn inline" data-act="lock">Done editing</button></div>` : "";
  return `<div class="tool-head">
      <div class="th-name"><span class="dot" style="background:${l.color}"></span>${esc(l.name)}
        <span class="badge lv-${lv}" title="${esc(LEVEL_INFO[lv][1])}">${LEVEL_INFO[lv][0]}</span></div>
      ${prog}</div>${banner}`;
}

function reviewSection(l) {
  if (!tracksReview(l) || l.locked) return "";
  const manual = levelOf(l) === "manual";
  return `<section class="tool-sec"><h2>${manual ? "Progress" : "Review"}</h2>
    <div class="actions">
      <button class="btn small-btn primary" data-act="confirm">${manual ? "Mark sentence done" : "Confirm sentence"} <kbd>Enter</kbd></button>
      <button class="btn small-btn" data-act="confirm-page">${manual ? "Mark page done" : "Confirm whole page"}</button>
      <div class="btnpair"><button class="btn small-btn" data-act="prev-unrev" title="Previous ${manual ? "open" : "unreviewed"} sentence">‹ Previous <kbd>U</kbd></button>
      <button class="btn small-btn" data-act="next-unrev" title="Next ${manual ? "open" : "unreviewed"} sentence">Next › <kbd>u</kbd></button></div>
    </div></section>`;
}

function helpSection(rows) {
  return `<details class="help"><summary>Keyboard</summary><dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl></details>`;
}
/** Enter / u / U only exist on layers with per-sentence review (suggestion, manual). */
function reviewKeys(l) {
  if (!tracksReview(l)) return [];
  const manual = levelOf(l) === "manual";
  return [["<kbd>Enter</kbd>", manual ? "mark sentence done" : "confirm sentence"],
    ["<kbd>u</kbd> / <kbd>U</kbd>", `next / previous ${manual ? "open" : "unreviewed"}`]];
}
const K_TAB = [["<kbd>Tab</kbd> / <kbd>⇧Tab</kbd>", "next / previous annotation (filter limits labels)"]];
const K_NAV = [["<kbd>↑</kbd><kbd>↓</kbd> <kbd>j</kbd><kbd>k</kbd>", "sentence"], ["<kbd>[</kbd> <kbd>]</kbd>", "page"], ["<kbd>⌘Z</kbd>", "undo"]];

// ---------- speech & thought passages
/** The passage(s) covered by the word selection: [{k, label, a, b, why}] */
function selectedPassages() {
  const out = new Map();
  for (const t of selectedTokens()) {
    const p = t.s.speech;
    if (p && !out.has(p[0])) out.set(p[0], { k: p[0], label: p[1] });
  }
  return [...out.values()];
}

/** Token range of a passage on this page (passages may span sentences). */
function passageRange(k) {
  let a = null, b = null, why = "";
  for (const { tok } of S.toks.values()) {
    const p = tok.s.speech;
    if (p && p[0] === k) {
      if (a === null || tok.i < a) a = tok.i;
      if (b === null || tok.i > b) b = tok.i;
      if (p[4]?.why) why = p[4].why;
    }
  }
  return a === null ? null : { a, b, why };
}

function speechTools(l) {
  const toks = selectedTokens();
  const psg = selectedPassages();
  const one = psg.length === 1 ? parseLabel(psg[0].label) : null;
  const range = psg.length === 1 ? passageRange(psg[0].k) : null;
  const exact = range && S.tsel && range.a === S.tsel.a && range.b === S.tsel.b;
  let sel;
  if (!toks.length) sel = `<p class="hint">Click a passage or a word; shift-click or drag to select a stretch of text.</p>`;
  else if (one && exact) {
    sel = `<div class="selinfo"><div class="sel-word">${esc(tselText())}</div>
      <div class="psg-info"><span class="pchip" style="--c:${speakerColor(one.speaker)}">${esc(speakerName(one.speaker))}<b>${esc(one.type)}</b></span>
        ${esc(typeInfo(one.type)?.name || "")}</div>
      ${range.why ? `<div class="muted small">${esc(range.why)}</div>` : ""}</div>`;
  } else {
    sel = `<div class="selinfo"><div class="sel-word">${esc(tselText())}</div>
      <div class="muted small">${psg.length ? "part of a passage – a key creates a new passage for exactly this text" : "narration – press a category or speaker key to make it a passage"}</div></div>`;
  }
  const curType = one && exact ? one.type : null;
  const typeBtn = (t) => `<button class="stype${t.code === curType ? " on" : ""}" data-stype="${t.code}" title="${esc(t.name)}">
      <kbd>${t.key === t.key.toUpperCase() ? "⇧" + t.key : t.key}</kbd><b>${t.code}</b><span>${esc(t.name)}</span></button>`;
  const groups = ["speech", "thought"].map((g) => `<div class="stype-group"><h3>${g}</h3>
      ${speechTypes().filter((t) => t.group === g).map(typeBtn).join("")}</div>`).join("");
  const quoteSrc = layer("clic_quotes") && ready(layer("clic_quotes")) ? "CLiC quotations" : "quotation marks";
  const prev = S.lastPassage;
  return `
  <section class="tool-sec"><h2>Selection</h2>${sel}${browseHtml(l)}
    ${l.locked ? "" : `<div class="btnpair">
      <button class="btn ghost small-btn" data-act="clear" ${psg.length ? "" : "disabled"}>Remove <kbd>⌫</kbd></button>
      <button class="btn ghost small-btn" data-act="repeat" ${toks.length ? "" : "disabled"} title="Category and speaker of the previous passage">Same as previous <kbd>p</kbd></button></div>`}
  </section>
  <section class="tool-sec"><h2>Category (Semino &amp; Short)</h2>${groups}</section>
  <section class="tool-sec">
    <h2 title="Click or press the number to set the speaker of the selection">Speaker</h2>
    <ul class="characters">${S.book.characters.map((c, i) => `
      <li class="char" data-cid="${c.id}" style="--c:${c.color}" title="Click: speaker of the selection · double-click: edit name and aliases">
        <span class="key">${i <= 9 ? i : ""}</span>
        <span class="sw"><input type="color" value="${c.color}" data-color="${c.id}"></span>
        <span class="nm">${esc(c.name)}${c.aliases?.length ? `<small>${esc(c.aliases.join(", "))}</small>` : ""}</span>
        ${c.id !== NARRATOR ? `<button class="x" data-delchar="${c.id}" title="Delete">×</button>` : ""}
      </li>`).join("")}
      <li class="char" data-cid="?" style="--c:#868e96" title="Speaker unknown"><span class="key"></span><span class="sw"></span><span class="nm muted">unknown</span></li></ul>
    <form id="add-char" class="add-char"><input id="new-char" placeholder="Add character…" autocomplete="off"></form>
    <button class="btn ghost small-btn" data-act="find-cands">Suggest characters from text</button>
    ${S.candidates ? `<ul class="candidates">${S.candidates.length
      ? S.candidates.map((c) => `<li data-cand="${esc(c.name)}" title="Add as character"><b>${esc(c.name)}</b><span>${c.count}×</span></li>`).join("")
      : `<li class="muted">No PERSON entities found</li>`}</ul>` : ""}
    <p class="hint">Aliases (double-click a character) such as <i>I</i> or <i>the man</i> help the suggestions find speakers.</p>
  </section>
  ${l.locked ? "" : `<section class="tool-sec"><h2>Suggestions</h2>
    <p class="hint">Pre-fills a direct-speech passage for every quotation (from ${quoteSrc}), with the speaker taken from
      attributions like <i>said Joe</i>. Only sentences you have not confirmed change.</p>
    <div class="btnpair"><button class="btn small-btn" data-act="prefill-page">This page</button>
      <button class="btn small-btn" data-act="prefill-book">Whole book</button></div></section>`}
  ${reviewSection(l)}
  ${helpSection([["click", "select passage / word (shift-click, drag: stretch)"], ["<kbd>←</kbd><kbd>→</kbd>", "word (<kbd>shift</kbd> extends)"],
    ["<kbd>d e i f r v</kbd>", "DS FDS IS FIS NRSA NV"], ["<kbd>⇧</kbd> + same", "DT FDT IT FIT NRTA NI"],
    ["<kbd>0</kbd>–<kbd>9</kbd>", "speaker"], ["<kbd>p</kbd>", "same as previous passage"], ["<kbd>⌫</kbd>", "remove passage"],
    ...reviewKeys(l), ["<kbd>Tab</kbd> / <kbd>⇧Tab</kbd>", "next / previous passage"], ...K_NAV])}`;
}

function highlightCharacters() {
  const psg = selectedPassages();
  const on = new Set(psg.map((p) => parseLabel(p.label).speaker));
  for (const li of document.querySelectorAll(".char")) li.classList.toggle("on", on.has(li.dataset.cid));
}

// ---------- segmentation
function segTools(l) {
  const s = S.sents.get(S.bsel ?? S.cur);
  const boundary = S.segTool === "move" && S.bsel !== null
    ? `<div class="selinfo">Boundary before sentence <b>#${S.bsel}</b>
        <div class="btnrow"><button class="btn small-btn inline" data-act="bmove" data-d="-1">← earlier</button>
        <button class="btn small-btn inline" data-act="bmove" data-d="1">later →</button></div></div>`
    : S.segTool === "move" ? `<p class="hint">Click a word: the nearest sentence boundary moves in front of it. Then fine-tune with <kbd>←</kbd><kbd>→</kbd>.</p>`
      : `<p class="hint">Click a word to <b>start a new sentence</b> there. Click the first word of a sentence to <b>merge</b> it with the previous one.</p>`;
  const issues = S.issues;
  return `
  <section class="tool-sec"><h2>Tool</h2>${browseHtml(l)}
    <div class="seg-tools">
      <button class="tool${S.segTool === "split" ? " on" : ""}" data-act="segtool" data-tool="split"><b>✂ Split / merge</b><small>key s</small></button>
      <button class="tool${S.segTool === "move" ? " on" : ""}" data-act="segtool" data-tool="move"><b>↔ Move boundary</b><small>key m</small></button>
    </div>
    ${l.locked ? "" : boundary}
    ${s ? `<p class="muted small">Sentence #${s.id}: ${s.tokens.length} tokens${s.issue ? ` · <span class="warn">⚠ ${esc(s.issue)}</span>` : ""}</p>` : ""}
  </section>
  ${reviewSection(l)}
  <section class="tool-sec"><h2>Check boundaries</h2>
    <p class="hint">Sentences that look mis-segmented (very long, lowercase start, no final punctuation…). <kbd>i</kbd> jumps to the next one.</p>
    <button class="btn small-btn" data-act="issues">${issues ? "Refresh list" : "Find suspicious sentences"}</button>
    ${issues ? `<ul class="issue-list">${issues.length ? issues.map((x) => `
      <li data-jump="${x.sentence}" data-page="${x.page}" class="${x.reviewed ? "done" : ""}${x.sentence === S.cur ? " here" : ""}">
        <span class="ir">${x.reviewed ? "✓ " : ""}#${x.sentence} · ${esc(x.reason)}</span><span class="it">${esc(x.text)}</span></li>`).join("")
      : `<li class="muted">Nothing suspicious found.</li>`}</ul>` : ""}
  </section>
  ${helpSection([["click", S.segTool === "move" ? "move nearest boundary here" : "split / merge"], ["<kbd>s</kbd> <kbd>m</kbd>", "split / move tool"],
    ["<kbd>←</kbd><kbd>→</kbd>", "move selected boundary"], ...reviewKeys(l), ...K_TAB,
    ["<kbd>i</kbd>", "next suspicious sentence"], ...K_NAV])}`;
}

// ---------- shared: labels for token layers
function labelDesc(l, label) {
  if (l.id === "pos") return UPOS_DESC[label] || "";
  if (l.id === "entities") return ENT_DESC[label] || "";
  if (l.annotator === "usas") return USAS_FIELDS[label?.[0]] || "";
  return "";
}

function pageCounts(l) {
  const cnt = new Map();
  for (const p of S.data.paragraphs) for (const s of p.sentences) for (const t of s.tokens) {
    if (l.kind === "token-attr") { const v = t.a[l.id]; if (v) cnt.set(v, (cnt.get(v) || 0) + 1); }
    else { const x = t.s[l.id]; if (x && x[2]) cnt.set(x[1], (cnt.get(x[1]) || 0) + 1); }
  }
  return cnt;
}

function paletteLabels(l) {
  const labels = [...(l.labels || [])];
  for (const v of pageCounts(l).keys()) if (!labels.includes(v)) labels.push(v);
  return labels;
}

function paletteHtml(l, current) {
  const cnt = pageCounts(l);
  const base = l.labels || [];
  const f = S.filter.toLowerCase();
  const labels = paletteLabels(l).filter((x) => !f || x.toLowerCase().includes(f) || labelDesc(l, x).toLowerCase().includes(f));
  const showFilter = paletteLabels(l).length > 12;
  return `${showFilter ? `<input id="tool-filter" class="filter" placeholder="Filter ${paletteLabels(l).length} labels…" value="${esc(S.filter)}" autocomplete="off">` : ""}
    <ul class="palette">${labels.map((x) => {
      const k = base.indexOf(x);
      return `<li class="pal${x === current ? " on" : ""}" data-label="${esc(x)}" title="${esc(labelDesc(l, x))}">
        <span class="pk">${k >= 0 && k < 9 ? k + 1 : ""}</span>
        <span class="pc" style="background:${l.kind === "token-span" ? spanColor(l, x) : l.color}"></span>
        <span class="pn">${esc(x)}<small>${esc(labelDesc(l, x))}</small></span>
        <span class="pcount">${cnt.get(x) || ""}</span></li>`;
    }).join("")}</ul>`;
}

function selectedTokens() {
  if (!S.tsel) return [];
  const out = [];
  for (let i = S.tsel.a; i <= S.tsel.b; i++) { const x = S.toks.get(i); if (x) out.push(x.tok); }
  return out;
}

function tselText() {
  const s = selectedTokens().map((t) => t.t).join(" ");
  return s.length > 50 ? s.slice(0, 50) + "…" : s;
}

// ---------- token attributes (POS, USAS, own tags)
function attrTools(l) {
  const toks = selectedTokens();
  const t = toks[0];
  const cur = t ? t.a[l.id] || "" : "";
  let sel = `<p class="hint">Click a word (shift-click to extend).</p>`;
  if (t) {
    const alts = (t.d[l.id] || "").split(/\s+/).filter((x) => x && !x.startsWith("[") && x !== cur);
    sel = `<div class="selinfo">
      <div class="sel-word">${esc(tselText())}</div>
      ${toks.length === 1 ? `<div class="muted small">lemma <b>${esc(t.lemma)}</b> · tag ${esc(t.tag)}</div>
        <div>current: <b class="curval">${esc(cur || "—")}</b> <span class="muted small">${esc(labelDesc(l, cur))}</span></div>
        ${alts.length ? `<div class="alts">alternatives: ${alts.map((x) => `<button class="lab" data-label="${esc(x)}" title="${esc(labelDesc(l, x))}">${esc(x)}</button>`).join("")}</div>` : ""}`
        : `<div class="muted small">${toks.length} words</div>`}
    </div>`;
  }
  return `
  <section class="tool-sec"><h2>Selection</h2>${sel}${browseHtml(l)}
    ${l.locked ? "" : `<form id="attr-form" class="inline-form"><input id="attr-val" placeholder="type a value… (/)" autocomplete="off">
      <button class="btn small-btn inline" ${t ? "" : "disabled"}>Set</button></form>
      <button class="btn ghost small-btn" data-act="clear" ${t ? "" : "disabled"}>Clear value <kbd>⌫</kbd></button>
      <button class="btn ghost small-btn" data-act="repeat" ${t && S.lastLabels[l.id] !== undefined ? "" : "disabled"}>Repeat last value${S.lastLabels[l.id] ? ` “${esc(S.lastLabels[l.id])}”` : ""} <kbd>p</kbd></button>`}
  </section>
  <section class="tool-sec"><h2>${l.id === "pos" ? "Tagset (UPOS)" : "Values"}</h2>${paletteHtml(l, cur)}</section>
  ${reviewSection(l)}
  ${helpSection([["<kbd>←</kbd><kbd>→</kbd>", "word (<kbd>shift</kbd> extends)"], ["<kbd>1</kbd>–<kbd>9</kbd>", "set value"],
    ["<kbd>/</kbd>", "type a value"], ["<kbd>⌫</kbd>", "clear value"], ["<kbd>p</kbd>", "repeat last label"], ...reviewKeys(l), ...K_TAB, ...K_NAV])}`;
}

// ---------- token spans (entities, quotes, lexicon, own spans)
function pageSpans(l) {
  const out = [];
  let cur = null;
  for (const p of S.data.paragraphs) for (const s of p.sentences) for (const t of s.tokens) {
    const x = t.s[l.id];
    if (x && x[2]) { cur = { label: x[1], a: t.i, b: t.i, text: t.t }; out.push(cur); }
    else if (x && cur && x[0] === S.toks.get(cur.a).tok.s[l.id]?.[0]) { cur.b = t.i; cur.text += " " + t.t; }
    if (x && x[3]) cur = null;
  }
  return out;
}

function spanTools(l) {
  const toks = selectedTokens();
  const curSpan = toks.map((t) => t.s[l.id]).find(Boolean);
  const current = curSpan?.[1];
  const sel = toks.length
    ? `<div class="selinfo"><div class="sel-word">${esc(tselText())}</div>
        <div>span: <b class="curval">${current ? esc(current) : "—"}</b> <span class="muted small">${esc(labelDesc(l, current))}</span></div></div>`
    : `<p class="hint">Click a word, shift-click to extend the selection.</p>`;
  const spans = pageSpans(l);
  const groups = new Map();
  for (const sp of spans) { if (!groups.has(sp.label)) groups.set(sp.label, []); groups.get(sp.label).push(sp); }
  return `
  <section class="tool-sec"><h2>Selection</h2>${sel}${browseHtml(l)}
    ${l.locked ? "" : `<form id="lab-form" class="inline-form"><input id="lab-new" placeholder="new label… (/)" autocomplete="off">
      <button class="btn small-btn inline" ${toks.length ? "" : "disabled"}>Set</button></form>
      <button class="btn ghost small-btn" data-act="clear" ${curSpan ? "" : "disabled"}>Remove span <kbd>⌫</kbd></button>
      <button class="btn ghost small-btn" data-act="repeat" ${toks.length && S.lastLabels[l.id] ? "" : "disabled"}>Repeat last label${S.lastLabels[l.id] ? ` “${esc(S.lastLabels[l.id])}”` : ""} <kbd>p</kbd></button>`}
  </section>
  <section class="tool-sec"><h2>Labels</h2>${paletteHtml(l, current)}</section>
  ${reviewSection(l)}
  <section class="tool-sec"><h2>On this page (${spans.length})</h2>
    <div class="page-spans">${[...groups].map(([lab, list]) => `
      <div class="ps-group"><span class="ps-lab" style="color:${spanColor(l, lab)}">${esc(lab)}</span>
        ${list.map((sp) => `<button class="ps" data-span="${sp.a}:${sp.b}">${esc(sp.text)}</button>`).join("")}</div>`).join("")
      || `<p class="muted small">No spans on this page.</p>`}</div>
  </section>
  ${helpSection([["<kbd>←</kbd><kbd>→</kbd>", "word (<kbd>shift</kbd> extends)"], ["<kbd>1</kbd>–<kbd>9</kbd>", "label selection"],
    ["<kbd>/</kbd>", "type a new label"], ["<kbd>⌫</kbd>", "remove span"], ["<kbd>p</kbd>", "repeat last label"], ...reviewKeys(l), ...K_TAB, ...K_NAV])}`;
}

// ---------- tool panel events
const tools = $("#tools");
tools.addEventListener("click", async (e) => {
  const act = e.target.closest("[data-act]");
  if (act) {
    const a = act.dataset.act;
    const l = activeLayer();
    if (a === "unlock") return setLocked(l, false);
    if (a === "lock") return setLocked(l, true);
    if (a === "confirm") return confirmSentences();
    if (a === "confirm-page") return confirmPage();
    if (a === "next-item") return nextItem(1);
    if (a === "prev-item") return nextItem(-1);
    if (a === "next-unrev") return nextUnreviewed(1);
    if (a === "prev-unrev") return nextUnreviewed(-1);
    if (a === "repeat") return repeatPrevious();
    if (a === "prefill-page") return prefillSpeech(S.page);
    if (a === "prefill-book") return prefillSpeech(null);
    if (a === "clear") return activeLayer().kind === "speech" ? speechClear() : clearTokens();
    if (a === "segtool") { S.segTool = act.dataset.tool; S.bsel = null; renderReader(); renderTools(); return; }
    if (a === "bmove") return nudgeBoundary(Number(act.dataset.d));
    if (a === "issues") { S.issues = await api(`/api/books/${bid()}/layers/sentences/issues`); renderTools(); return; }
    if (a === "find-cands") { S.candidates = await api(`/api/books/${bid()}/character-candidates`); renderTools(); return; }
  }
  const st = e.target.closest("[data-stype]");
  if (st) return speechApply({ type: st.dataset.stype });
  const lab = e.target.closest("[data-label]");
  if (lab) return applyLabel(lab.dataset.label);
  const ps = e.target.closest("[data-span]");
  if (ps) {
    const [a, b] = ps.dataset.span.split(":").map(Number);
    S.tanchor = a;
    S.tsel = { a, b };
    S.cur = S.toks.get(a).sid;
    S.sel = new Set([S.cur]);
    refreshSelectionClasses();
    scrollToCursor();
    return;
  }
  const jump = e.target.closest("[data-jump]");
  if (jump) return jumpTo(Number(jump.dataset.jump), Number(jump.dataset.page));
  const cand = e.target.closest("[data-cand]");
  if (cand) { S.candidates = S.candidates.filter((c) => c.name !== cand.dataset.cand); return addCharacter(cand.dataset.cand); }
  if (e.target.closest("input")) return;
  const del = e.target.closest("[data-delchar]");
  if (del) {
    const c = charById(del.dataset.delchar);
    if (!confirm(`Delete ${c.name}? Their speaker labels will be removed.`)) return;
    await api(`/api/books/${bid()}/characters/${c.id}`, { method: "DELETE" });
    S.book.characters = S.book.characters.filter((x) => x.id !== c.id);
    await reloadPage();
    return;
  }
  const li = e.target.closest(".char");
  if (li && e.detail === 1) setSpeaker(li.dataset.cid);
});

tools.addEventListener("dblclick", async (e) => {
  const li = e.target.closest(".char");
  if (!li) return;
  const c = charById(li.dataset.cid);
  const name = prompt("Name", c.name);
  if (name === null) return;
  const aliases = prompt("Aliases used in attributions (comma-separated, e.g. “Mr. Pocket, Herbert”)", (c.aliases || []).join(", "));
  if (aliases === null) return;
  const upd = await api(`/api/books/${bid()}/characters/${c.id}`, {
    method: "PATCH", json: { name, aliases: aliases.split(","), color: c.color },
  });
  Object.assign(c, upd);
  await reloadPage();
});

tools.addEventListener("change", async (e) => {
  const id = e.target.dataset.color;
  if (!id) return;
  const c = charById(id);
  c.color = e.target.value;
  await api(`/api/books/${bid()}/characters/${id}`, { method: "PATCH", json: { name: c.name, aliases: c.aliases || [], color: c.color } });
  renderReader();
  renderTools();
});

tools.addEventListener("input", (e) => {
  if (e.target.id === "tool-filter") { S.filter = e.target.value; renderTools(); }
});

tools.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (e.target.id === "add-char") {
    const v = $("#new-char").value.trim();
    if (v) await addCharacter(v);
  } else if (e.target.id === "lab-form") {
    const v = $("#lab-new").value.trim();
    if (v) await applyLabel(v);
  } else if (e.target.id === "attr-form") {
    await applyLabel($("#attr-val").value.trim());
  }
});

async function jumpTo(sid, page) {
  if (page === S.page) { selectSentence(sid); return; }
  gotoPage(page, sid); // gotoPage sets the cursor target
}

// ------------------------------------------------------------------ speech editing
async function addCharacter(name, aliases = []) {
  const c = await api(`/api/books/${bid()}/characters`, { method: "POST", json: { name, aliases } });
  S.book.characters.push(c);
  await reloadPage();
  return c;
}

function speechEditable() {
  const l = layer("speech");
  if (l.locked) { toast("Speech layer is locked – unlock it in the Layers panel"); return false; }
  if (!l.visible) { l.visible = true; renderLayers(); saveLayers(); }
  return true;
}

/** Set category and/or speaker for the selected words or passage(s). */
async function speechApply({ type = null, speaker = null }) {
  if (!speechEditable()) return;
  if (!S.tsel) return toast("Select a passage or some words first");
  const r = await api(`/api/books/${bid()}/speech/passages`, {
    method: "POST", json: { op: "apply", start: S.tsel.a, end: S.tsel.b + 1, type, speaker },
  });
  applyResult(r);
  const after = parseLabel(selectedPassages()[0]?.label || "DS:?");
  S.lastPassage = { type: type || after.type, speaker: speaker || after.speaker };
  await reloadPage();
}

async function speechClear() {
  if (!speechEditable() || !S.tsel) return;
  applyResult(await api(`/api/books/${bid()}/speech/passages`, {
    method: "POST", json: { op: "clear", start: S.tsel.a, end: S.tsel.b + 1 },
  }));
  await reloadPage();
}

function setSpeaker(cid) { return speechApply({ speaker: cid }); }

async function prefillSpeech(page) {
  if (!speechEditable()) return;
  if (page === null && !confirm("Suggest passages for the whole book? Only sentences you have not confirmed are changed (undo with ⌘Z).")) return;
  const r = await api(`/api/books/${bid()}/speech/prefill`, { method: "POST", json: { page } });
  applyResult(r);
  await reloadPage();
  toast(`${r.proposed} passage${r.proposed === 1 ? "" : "s"} suggested from ${r.source === "clic_quotes" ? "CLiC quotations" : "quotation marks"}`, 3000);
}

/** p: apply the previous annotation again – the speakers of the nearest annotated
 *  sentence before the selection, or the last label/value used on a token layer. */
async function repeatPrevious() {
  const m = mode();
  if (m === "speech") {
    if (!S.tsel) return toast("Select a passage or some words first");
    // the nearest passage before the selection on this page
    let prev = null;
    const before = [...S.toks.values()].map(({ tok }) => tok).filter((t) => t.i < S.tsel.a && t.s.speech).sort((x, y) => y.i - x.i);
    const cur = new Set(selectedPassages().map((p) => p.k));
    for (const t of before) if (!cur.has(t.s.speech[0])) { prev = parseLabel(t.s.speech[1]); break; }
    if (!prev) return toast("No passage before this one on the page");
    await speechApply({ type: prev.type, speaker: prev.speaker });
    toast(`${speakerName(prev.speaker)} · ${prev.type}`);
    return;
  }
  if (m === "span" || m === "attr") {
    const last = S.lastLabels[activeLayer().id];
    if (last === undefined) return toast("No previous label on this layer yet");
    return applyLabel(last);
  }
  toast(activeLayer().locked ? "Layer is locked" : "Nothing to repeat on this layer");
}

// ------------------------------------------------------------------ item navigation (Tab)
const ITEM_NOUN = { entities: ["entity", "entities"], quotes: ["quotation", "quotations"], speech: ["passage", "passages"] };
function itemNoun(l, plural = false) {
  const n = ITEM_NOUN[l.id] || ({
    "token-span": ["span", "spans"], "token-attr": ["tagged word", "tagged words"],
    segmentation: ["boundary", "boundaries"],
  })[l.kind] || ["item", "items"];
  return plural ? n[1] : n[0];
}

function applyItemSelection(r) {
  const l = activeLayer();
  S.cur = r.sentence;
  S.sel = new Set([r.sentence]);
  S.anchor = r.sentence;
  if (SPAN_KINDS.has(l.kind) || l.kind === "token-attr") {
    S.tsel = { a: r.start, b: r.end - 1 };
    S.tanchor = r.start;
  } else if (l.kind === "segmentation") {
    S.bsel = r.sentence;
  }
}

/** Tab / Shift+Tab: next / previous annotation of the active layer (book-wide).
 *  The panel's label filter restricts which labels are visited. */
async function nextItem(dir = 1) {
  const l = activeLayer();
  if (!ready(l)) return;
  const s = S.sents.get(S.cur);
  const afterTok = S.tsel ? S.tsel.a : s ? (dir > 0 ? s.start - 1 : s.start) : -1;
  const q = new URLSearchParams({ after_tok: afterTok, after_sent: S.cur ?? -1, direction: dir, label: S.filter || "" });
  const r = await api(`/api/books/${bid()}/layers/${l.id}/next-item?${q}`);
  if (!r.found) {
    return toast(`No ${S.filter ? `“${S.filter}” ` : ""}${itemNoun(l, true)} found${levelOf(l) === "suggestion" ? " in unconfirmed sentences" : ""}`);
  }
  if (r.wrapped) toast(dir > 0 ? "Reached the end – continued from the beginning" : "Reached the beginning – continued from the end");
  if (r.page !== S.page) {
    S.pendingItem = r;
    gotoPage(r.page, r.sentence);
    return;
  }
  applyItemSelection(r);
  refreshSelectionClasses();
  scrollToCursor();
}

function browseHtml(l) {
  const filt = S.filter && (l.kind === "token-span" || l.kind === "token-attr") ? ` “${esc(S.filter)}”` : "";
  return `<div class="btnpair browse">
      <button class="btn small-btn" data-act="prev-item" title="Previous ${itemNoun(l)}${filt} (Shift+Tab)">‹ <kbd>⇧Tab</kbd></button>
      <button class="btn small-btn" data-act="next-item" title="Next ${itemNoun(l)}${filt} (Tab)">Next ${itemNoun(l)}${filt} <kbd>Tab</kbd></button>
    </div>`;
}

// ------------------------------------------------------------------ review
async function review(sids, reviewed = true) {
  const l = activeLayer();
  if (l.locked) return toast("Layer is locked");
  const r = await api(`/api/books/${bid()}/layers/${l.id}/review`, { method: "POST", json: { sentences: sids, reviewed } });
  applyResult(r);
  renderLayers();
}

async function confirmSentences() {
  const l = activeLayer();
  if (!tracksReview(l)) return;
  await review([...S.sel]);
  const last = Math.max(...[...S.sel].map((s) => S.order.indexOf(s)));
  const nxt = S.order[last + 1];
  if (nxt === undefined) { await reloadPage(); return gotoPage(S.page + 1); }
  S.sel = new Set([nxt]);
  S.cur = S.anchor = nxt;
  if (tokenMode()) selectFirstTokenOfCursor();
  await reloadPage();
  scrollToCursor();
}

async function confirmPage() {
  const l = activeLayer();
  const r = await api(`/api/books/${bid()}/layers/${l.id}/review`, { method: "POST", json: { page: S.page } });
  applyResult(r);
  renderLayers();
  await reloadPage();
  toast(`${r.changed} sentence${r.changed === 1 ? "" : "s"} ${levelOf(l) === "manual" ? "marked done" : "confirmed"}`);
}

async function nextUnreviewed(dir = 1) {
  const l = activeLayer();
  const r = await api(`/api/books/${bid()}/layers/${l.id}/next-unreviewed?after=${S.cur ?? -1}&direction=${dir}`);
  if (r.sentence === null) return toast("All sentences are reviewed 🎉");
  jumpTo(r.sentence, r.page);
}

// ------------------------------------------------------------------ token-layer editing
async function applyLabel(label) {
  const a = activeLayer();
  if (mode() !== "span" && mode() !== "attr") return toast(a.locked ? "Layer is locked – enable editing first" : "Not editable");
  if (!S.tsel) return toast("Select words first");
  if (label) S.lastLabels[a.id] = label;
  if (a.kind === "token-span") {
    if (!label) return;
    const r = await api(`/api/books/${bid()}/layers/${a.id}/spans`, {
      method: "POST", json: { op: "set", start: S.tsel.a, end: S.tsel.b + 1, label },
    });
    if (!(a.labels || []).includes(label)) a.labels = [...(a.labels || []), label];
    applyResult(r);
  } else {
    const tokens = [];
    for (let i = S.tsel.a; i <= S.tsel.b; i++) tokens.push(i);
    const r = await api(`/api/books/${bid()}/layers/${a.id}/attrs`, { method: "POST", json: { tokens, value: label } });
    if (label && !(a.labels || []).includes(label)) a.labels = [...(a.labels || []), label];
    applyResult(r);
  }
  markEdited(a);
  await reloadPage();
}

async function clearTokens() {
  const a = activeLayer();
  if (!S.tsel || (mode() !== "span" && mode() !== "attr")) return;
  if (a.kind === "token-span") {
    applyResult(await api(`/api/books/${bid()}/layers/${a.id}/spans`, {
      method: "POST", json: { op: "clear", start: S.tsel.a, end: S.tsel.b + 1 },
    }));
    markEdited(a);
    await reloadPage();
  } else await applyLabel("");
}

function markEdited(a) {
  if (a.source === "auto" && !a.edited) { a.edited = true; renderLayers(); }
}

// ------------------------------------------------------------------ segmentation editing
async function segEdit(body, msg) {
  const r = await api(`/api/books/${bid()}/layers/sentences/edit`, { method: "POST", json: body });
  applyResult(r);
  markEdited(layer("sentences"));
  S.cur = r.sentence;
  S.sel = new Set([r.sentence]);
  if (body.op === "move") S.bsel = r.sentence;
  await reloadPage();
  if (msg) toast(msg);
}

function segmentClick(tokIdx) {
  const { sid } = S.toks.get(tokIdx);
  const s = S.sents.get(sid);
  if (S.segTool === "split") {
    if (tokIdx === s.start) return segEdit({ op: "merge", sentence: sid }, "Sentences merged");
    return segEdit({ op: "split", token: tokIdx }, "Sentence split");
  }
  // move tool: move the nearest boundary of this sentence to the clicked word
  const para = S.paraOf.get(sid);
  const prevSame = S.sents.has(sid - 1) && S.paraOf.get(sid - 1) === para;
  const nextSame = S.sents.has(sid + 1) && S.paraOf.get(sid + 1) === para;
  if (tokIdx === s.start) { S.bsel = prevSame ? sid : null; refreshSelectionClasses(); return; }
  const toStart = tokIdx - s.start, toEnd = s.end - tokIdx;
  if (prevSame && (toStart <= toEnd || !nextSame)) return segEdit({ op: "move", sentence: sid, token: tokIdx });
  if (nextSame) return segEdit({ op: "move", sentence: sid + 1, token: tokIdx });
  toast("This sentence has no movable boundary (paragraph edges are fixed)");
}

function nudgeBoundary(d) {
  if (S.bsel === null) return toast("Select a boundary first: click a sentence's first word");
  const s = S.sents.get(S.bsel);
  segEdit({ op: "move", sentence: S.bsel, token: s.start + d });
}

async function nextIssue() {
  if (!S.issues) S.issues = await api(`/api/books/${bid()}/layers/sentences/issues`);
  const nxt = S.issues.find((x) => x.sentence > (S.cur ?? -1) && !x.reviewed) || S.issues.find((x) => !x.reviewed);
  if (!nxt) return toast("No open suspicious sentences");
  jumpTo(nxt.sentence, nxt.page);
}

async function undo() {
  const r = await api(`/api/books/${bid()}/undo`, { method: "POST" });
  applyResult(r);
  if (r.layer && r.undone?.startsWith("level")) {
    const fresh = await api(`/api/books/${bid()}/layers`);
    for (const f of fresh) { const l = layer(f.id); if (l) Object.assign(l, { level: f.level, locked: f.locked }); }
    syncSelectionToMode();
  }
  renderLayers();
  await reloadPage();
  toast(`Undone: ${r.undone}`);
}

// ------------------------------------------------------------------ selection
function selectSentence(sid, extend = false) {
  if (extend && S.anchor !== null) {
    const a = S.order.indexOf(S.anchor), b = S.order.indexOf(sid);
    S.sel = new Set(S.order.slice(Math.min(a, b), Math.max(a, b) + 1));
  } else {
    S.sel = new Set([sid]);
    S.anchor = sid;
  }
  S.cur = sid;
  if (tokenMode()) selectFirstTokenOfCursor();
  refreshSelectionClasses();
  scrollToCursor();
}

/** Word selection when entering a sentence: on span layers the first span in it
 *  (the first thing to check), otherwise the first word. */
function selectFirstTokenOfCursor() {
  const s = S.sents.get(S.cur);
  if (!s) return;
  const l = activeLayer();
  if (l.kind === "speech") {  // the first passage touching the sentence, as a whole
    const first = s.tokens.find((t) => t.s.speech);
    const r = first && passageRange(first.s.speech[0]);
    if (r) { S.tsel = { a: r.a, b: r.b }; S.tanchor = r.a; return; }
  }
  if (l.kind === "token-span") {
    const first = s.tokens.find((t) => t.s[l.id]);
    if (first) {
      const id = first.s[l.id][0];
      const span = s.tokens.filter((t) => t.s[l.id]?.[0] === id);
      S.tsel = { a: span[0].i, b: span[span.length - 1].i };
      S.tanchor = span[0].i;
      return;
    }
  }
  S.tsel = { a: s.start, b: s.start };
  S.tanchor = s.start;
}

function selectToken(i, extend = false) {
  if (extend && S.tanchor !== null && S.toks.has(S.tanchor)) S.tsel = { a: Math.min(S.tanchor, i), b: Math.max(S.tanchor, i) };
  else { S.tsel = { a: i, b: i }; S.tanchor = i; }
  const sid = S.toks.get(i).sid;
  S.cur = sid;
  S.sel = new Set([sid]);
  refreshSelectionClasses();
  scrollToCursor();
}

function moveToken(d, extend) {
  if (!S.tsel) return selectFirstTokenOfCursor();
  const head = extend ? (S.tsel.a === S.tanchor ? S.tsel.b : S.tsel.a) : d > 0 ? S.tsel.b : S.tsel.a;
  const j = head + d;
  if (!S.toks.has(j)) return;
  if (extend) {
    S.tsel = { a: Math.min(S.tanchor, j), b: Math.max(S.tanchor, j) };
    S.cur = S.toks.get(j).sid;
    refreshSelectionClasses();
    scrollToCursor();
  } else selectToken(j);
}

function moveSentence(d, extend) {
  const i = S.order.indexOf(S.cur);
  const j = i + d;
  if (j < 0) return gotoPage(S.page - 1, "last");
  if (j >= S.order.length) return gotoPage(S.page + 1, "first");
  selectSentence(S.order[j], extend);
}

/** The word under the pointer; for clicks on inter-word spaces, the following word. */
function tokenFromEvent(e) {
  const direct = e.target.closest(".tk");
  if (direct) return direct;
  const r = document.caretRangeFromPoint?.(e.clientX, e.clientY);
  const node = r?.startContainer;
  if (!node) return null;
  const el = node.nodeType === 3 ? node.parentElement : node;
  const tk = el.closest(".tk");
  if (tk) return tk;
  let sib = node.nodeType === 3 ? node.nextSibling : null;
  while (sib && !(sib.classList && sib.classList.contains("tk"))) sib = sib.nextSibling;
  return sib || null;
}

// drag across words to select a stretch (span, tag and speech layers)
let dragFrom = null, dragged = false;
$("#reader").addEventListener("mousedown", (e) => {
  dragged = false;
  dragFrom = tokenMode() && e.button === 0 && !e.shiftKey ? tokenFromEvent(e) : null;
});
$("#reader").addEventListener("mouseup", (e) => {
  if (!dragFrom) return;
  const to = tokenFromEvent(e);
  const a = Number(dragFrom.dataset.i), b = to ? Number(to.dataset.i) : a;
  dragFrom = null;
  if (!to || a === b) return;
  dragged = true;
  S.tanchor = a;
  S.tsel = { a: Math.min(a, b), b: Math.max(a, b) };
  S.cur = S.toks.get(b).sid;
  S.sel = new Set([S.cur]);
  window.getSelection()?.removeAllRanges();
  refreshSelectionClasses();
});

$("#reader").addEventListener("click", (e) => {
  const rv = e.target.closest("[data-rv]");
  if (rv) {
    const sid = Number(rv.dataset.rv);
    return review([sid], !rv.classList.contains("ok")).then(reloadPage);
  }
  if (dragged) { dragged = false; return; } // a drag already selected the words
  const m = mode();
  const tk = m === "view" ? null : tokenFromEvent(e);
  if (m === "seg" && tk) return segmentClick(Number(tk.dataset.i));
  if (m === "speech" && tk) {
    const i = Number(tk.dataset.i);
    const p = S.toks.get(i)?.tok.s.speech;
    if (p && !e.shiftKey) {  // click on a passage selects all of it
      const r = passageRange(p[0]);
      S.tsel = { a: r.a, b: r.b }; S.tanchor = r.a;
      S.cur = S.toks.get(i).sid; S.sel = new Set([S.cur]);
      refreshSelectionClasses();
      return;
    }
    return selectToken(i, e.shiftKey);
  }
  if ((m === "span" || m === "attr") && tk) return selectToken(Number(tk.dataset.i), e.shiftKey);
  const el = e.target.closest(".s");
  if (!el) return;
  const sid = Number(el.dataset.sid);
  if (e.metaKey || e.ctrlKey) {
    S.sel.has(sid) ? S.sel.delete(sid) : S.sel.add(sid);
    S.cur = sid;
    refreshSelectionClasses();
  } else selectSentence(sid, e.shiftKey);
});

document.addEventListener("keydown", (e) => {
  if (!S.book || $("#workspace").hidden) return;
  if (e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey
      && (e.target.id === "tool-filter" || !e.target.closest("input, textarea, select, button, a"))) {
    e.preventDefault();
    if (e.target.id === "tool-filter") e.target.blur();
    return nextItem(e.shiftKey ? -1 : 1);
  }
  if (e.target.closest("input, textarea, select")) {
    if (e.key === "Escape") e.target.blur();
    return;
  }
  const k = e.key;
  const m = mode();
  const l = activeLayer();
  if ((e.metaKey || e.ctrlKey) && k.toLowerCase() === "z") { e.preventDefault(); return undo(); }
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  if (k === "]") return gotoPage(S.page + 1);
  if (k === "[") return gotoPage(S.page - 1);
  if (k === "ArrowDown" || k === "j" || k === "J") { e.preventDefault(); return moveSentence(1, e.shiftKey); }
  if (k === "ArrowUp" || k === "k" || k === "K") { e.preventDefault(); return moveSentence(-1, e.shiftKey); }

  if (m === "speech") {
    if (k === "ArrowRight" || k === "l") { e.preventDefault(); return moveToken(1, e.shiftKey); }
    if (k === "ArrowLeft" || k === "h") { e.preventDefault(); return moveToken(-1, e.shiftKey); }
    if (k === "Backspace" || k === "Delete") { e.preventDefault(); return speechClear(); }
    if (k === "p") return repeatPrevious();
    if (/^[0-9]$/.test(k)) { const c = S.book.characters[Number(k)]; if (c) setSpeaker(c.id); return; }
    // category keys: d e i f r v (speech), with Shift the thought equivalents
    const code = e.code?.startsWith("Key") ? e.code.slice(3).toLowerCase() : k.toLowerCase();
    const st = speechTypes().find((t) => t.key === (e.shiftKey ? code.toUpperCase() : code));
    if (st) { e.preventDefault(); return speechApply({ type: st.code }); }
    if (k === "Escape" && S.tsel) { S.tsel = { a: S.tsel.b, b: S.tsel.b }; S.tanchor = S.tsel.b; refreshSelectionClasses(); return; }
  }
  if (m === "span" || m === "attr") {
    if (k === "ArrowRight" || k === "l") { e.preventDefault(); return moveToken(1, e.shiftKey); }
    if (k === "ArrowLeft" || k === "h") { e.preventDefault(); return moveToken(-1, e.shiftKey); }
    if (k === "Backspace" || k === "Delete") { e.preventDefault(); return clearTokens(); }
    if (k === "/") { e.preventDefault(); ($("#lab-new") || $("#attr-val"))?.focus(); return; }
    if (/^[1-9]$/.test(k)) { const lab = (l.labels || [])[Number(k) - 1]; if (lab !== undefined) applyLabel(lab); return; }
    if (k === "Escape" && S.tsel) { S.tsel = { a: S.tsel.b, b: S.tsel.b }; S.tanchor = S.tsel.b; refreshSelectionClasses(); return; }
  }
  if (m === "seg") {
    if (k === "s" || k === "m") { S.segTool = k === "s" ? "split" : "move"; S.bsel = null; renderReader(); renderTools(); return; }
    if (k === "ArrowLeft" || k === "ArrowRight") { e.preventDefault(); return nudgeBoundary(k === "ArrowLeft" ? -1 : 1); }
  }
  if (l.id === "sentences" && k === "i") return nextIssue(); // also while read-only
  if (m !== "view") {
    if ((k === "Enter" || k === "u" || k === "U") && !tracksReview(l)) {
      if (k === "Enter") e.preventDefault();
      return toast(`${l.name} is at level Fixed: no per-sentence review. Switch it to Suggestion or Manual to use Enter / u.`, 3500);
    }
    if (k === "Enter") { e.preventDefault(); return confirmSentences(); }
    if (k === "u" || k === "U") return nextUnreviewed(e.shiftKey || k === "U" ? -1 : 1);
  }
  if ((m === "span" || m === "attr") && k === "p") return repeatPrevious();
  if (k === "Escape") { S.sel = new Set([S.cur]); refreshSelectionClasses(); }
});

// ------------------------------------------------------------------ inspector
function usasTitle(v) {
  if (!v) return "";
  return v.split(/\s+/).filter((t) => /^[A-Z]/.test(t)).map((t) => `${t}: ${USAS_FIELDS[t[0]] || ""}`).join("\n");
}

function renderInspector() {
  const s = S.sents.get(S.cur);
  $("#insp-id").textContent = s ? `#${s.id}${S.sel.size > 1 ? ` · ${S.sel.size} selected` : ""}` : "";
  if (!s) { $("#inspector").innerHTML = ""; return; }
  const L = S.book.layers.filter(ready);
  const attrs = L.filter((l) => l.kind === "token-attr");
  const spans = L.filter((l) => l.kind === "token-span");
  const revLayers = L.filter((l) => tracksReview(l));
  // speech & thought passages touching this sentence, plus narration
  const seen = new Map();
  let narration = false;
  for (const t of s.tokens) {
    const p = t.s.speech;
    if (p && !seen.has(p[0])) seen.set(p[0], { label: p[1], text: [] });
    if (p) seen.get(p[0]).text.push(t.t);
    else if (/\w/.test(t.t)) narration = true;
  }
  const psgHtml = [...seen.entries()].map(([k, v]) => {
    const { type, speaker } = parseLabel(v.label);
    const why = passageRange(k)?.why;
    return `<div class="psg-row"><span class="pchip" style="--c:${speakerColor(speaker)}">${esc(speakerName(speaker))}<b>${esc(type)}</b></span>
      <span class="muted">${esc(v.text.join(" ").slice(0, 60))}${why ? ` · ${esc(why)}` : ""}</span></div>`;
  }).join("");
  $("#inspector").innerHTML = `
    <div class="sugg">
      <div><b>Speech &amp; thought:</b> ${seen.size ? "" : "narration only"}</div>
      ${psgHtml}${seen.size && narration ? `<div class="muted small">+ narration</div>` : ""}
      ${revLayers.length ? `<div class="revs">${revLayers.map((l) => `<span class="${s.rev.includes(l.id) ? "ok" : ""}">${s.rev.includes(l.id) ? "✓" : "○"} ${esc(l.name)}</span>`).join("")}</div>` : ""}
      ${s.issue ? `<div class="warn">⚠ ${esc(s.issue)}</div>` : ""}
    </div>
    <div class="tbl-wrap"><table><tr><th>token</th><th>lemma</th>${attrs.map((l) => `<th style="color:${l.color}" title="${esc(l.name)}">${esc(l.id)}</th>`).join("")}
      ${spans.map((l) => `<th style="color:${l.color}" title="${esc(l.name)}">${esc(l.id)}</th>`).join("")}</tr>
    ${s.tokens.map((t) => `<tr class="${inTsel(t.i) ? "tsel" : ""}" data-i="${t.i}"><td>${esc(t.t)}</td><td>${esc(t.lemma)}</td>
      ${attrs.map((l) => `<td title="${esc((t.d[l.id] || "") + (l.annotator === "usas" ? "\n" + usasTitle(t.d[l.id] || t.a[l.id]) : ""))}">${esc(t.a[l.id] || "")}</td>`).join("")}
      ${spans.map((l) => { const x = t.s[l.id]; return `<td>${x ? (x[2] ? "B-" : "I-") + esc(x[1]) : ""}</td>`; }).join("")}</tr>`).join("")}
    </table></div>`;
}
$("#inspector").addEventListener("click", (e) => {
  const tr = e.target.closest("tr[data-i]");
  if (tr && tokenMode()) selectToken(Number(tr.dataset.i), e.shiftKey);
});
