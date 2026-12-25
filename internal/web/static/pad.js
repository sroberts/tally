// The browser pad: one screen, talking protocol v3 to tally over
// the signed-in WebSocket at /ws. The page sends action names and pane
// targets, never keys; DRIVE actions carry the target on screen; actions
// are never retried.

import * as L from "/lighting.js";

// --- Keys --------------------------------------------------------------------

const drive = [
  { id: "esc", legend: "esc", name: "interrupt", action: "interrupt", key: "Escape" },
  { id: "mode", legend: "mode", name: "cycle mode", action: "cycle_mode", key: "m" },
  { id: "rewind", legend: "rewind", name: "rewind", action: "rewind", key: "r" },
  { id: "yes", legend: "yes", name: "approve once", action: "approve_once", key: "y" },
  { id: "always", legend: "always", name: "approve always, hold to confirm", action: "approve_always", key: "a", hold: true },
  { id: "no", legend: "no", name: "deny", action: "deny", key: "n" },
  { id: "tab", legend: "tab", name: "autocomplete", action: "autocomplete", key: "Tab" },
  { id: "log", legend: "log", name: "transcript", action: "transcript", key: "o" },
  { id: "compact", legend: "compact", name: "compact", action: "compact", key: "c" },
  { id: "enter", legend: "enter", name: "submit", action: "submit", key: "Enter" },
  { id: "talk", legend: "talk", name: "talk", action: "insert_text" },
  { id: "bg", legend: "bg", name: "background", action: "background", key: "b" },
];

const tools = [
  { id: "new", legend: "new", name: "new claude", action: "new_claude", key: "N" },
  { id: "resume", legend: "resume", name: "resume claude", action: "resume_claude", key: "R" },
  { id: "zoom", legend: "zoom", name: "zoom", action: "zoom", key: "z" },
  { id: "last", legend: "last", name: "last pane", action: "last_pane", key: "l" },
  { id: "up", legend: "▲", name: "scroll up", action: "scroll_up", key: "ArrowUp", repeat: true },
  { id: "down", legend: "▼", name: "scroll down", action: "scroll_down", key: "ArrowDown", repeat: true },
];

const colors = { amber: "#fab413", blue: "#0071bb", gray: "#a1a7af", green: "#1e8a4c", red: "#b81d13" };
const inkOn = (hue) => (hue === "amber" || hue === "gray" ? "#0f0e12" : "#ffffff");

const pingStale = 8000; // tally sends state every 5 s; this long without a message is stale
const flashFor = 120;
const errorFor = 300;
const noticeFor = 3000;
const confirmFor = 2000;
const holdFor = 400; // always must be held this long; a tap does nothing
const keyboardish = matchMedia("(hover: hover) and (pointer: fine)").matches;

// What the header says after the focused agent was answered.
const answered = { approve_once: "approved once", approve_always: "approved always", deny: "denied" };

// --- State -------------------------------------------------------------------

const s = {
  phase: "connecting", // connecting | live | stale | unreachable
  why: "",
  frame: null,
  frameAt: 0,
  agents: null, // the agents message that goes with frame (same seq)
  agentsAt: 0,
  hello: null,
  ws: null,
  nextID: 1,
  inFlight: new Map(), // id -> key
  findFilter: "all", // the every-agent sheet's state filter; its search is the box's text
  sentFor: new Map(), // id -> {action, name}: what an answer went to, for its confirmation
  announced: "", // the focused agent last read out
  flashes: new Map(), // key -> {ok, at}
  notice: null, // {text, until}
  beats: [],
  alert: new L.Alert(),
  alertAt: -Infinity,
  lastHeard: 0,
  backoff: 0,
  failures: 0,
  retry: null,
  talking: false,
  pressed: new Set(),
};

const $ = (id) => document.getElementById(id);
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const prefersDark = matchMedia("(prefers-color-scheme: dark)");
const darkTheme = () => {
  const t = document.documentElement.dataset.theme;
  return t ? t === "dark" : prefersDark.matches;
};

function lighting() {
  if (!s.frame) return "none";
  return s.phase === "live" ? "live" : "stale";
}
const isLive = () => s.phase === "live";

// --- Connection ----------------------------------------------------------------

function connect() {
  clearTimeout(s.retry);
  if (s.ws || document.hidden) return;
  if (s.phase !== "live" && s.phase !== "stale") s.phase = "connecting";
  const ws = new WebSocket(`wss://${location.host}/ws`);
  s.ws = ws;
  let opened = false;
  ws.onopen = () => {
    opened = true;
    s.lastHeard = Date.now();
    s.nextID = 1;
    s.inFlight.clear();
    s.sentFor.clear();
  };
  ws.onmessage = (ev) => {
    s.lastHeard = Date.now();
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (m && typeof m === "object") handle(m);
  };
  ws.onclose = (ev) => {
    if (s.ws !== ws) return;
    s.ws = null;
    s.inFlight.clear();
    s.sentFor.clear();
    if (ev.code === 1008) return signedOut();
    drop(opened ? (ev.reason || "closed") : "can't reach tally", opened);
  };
}

// The connection ended: discard everything in flight, never retry it.
async function drop(why, wasOpen) {
  s.alert.update(s.frame, "stale", s.talking, Date.now());
  if (!wasOpen) {
    s.failures++;
    // A refused upgrade looks like any network failure; ask whether we're still signed in.
    try {
      const r = await fetch("/session", { cache: "no-store", credentials: "same-origin" });
      if (r.status === 401) return signedOut();
    } catch { /* offline */ }
  } else {
    s.failures = 0;
  }
  s.phase = s.failures >= 2 ? "unreachable" : "stale";
  s.why = why;
  schedule();
}

function schedule() {
  if (document.hidden) return;
  const steps = [250, 500, 1000, 2000, 4000, 8000];
  const wait = steps[Math.min(s.backoff, steps.length - 1)];
  s.backoff++;
  s.retry = setTimeout(connect, wait);
}

function signedOut() {
  location.replace("/login");
}

function suspend() {
  clearTimeout(s.retry);
  if (s.ws) {
    const ws = s.ws;
    s.ws = null;
    ws.close(1000, "paused");
  }
  s.inFlight.clear();
  s.sentFor.clear();
  s.phase = "connecting";
  s.alert.update(s.frame, "stale", s.talking, Date.now());
}

function handle(m) {
  if (s.phase !== "live" && (m.t === "hello" || m.t === "state")) {
    s.phase = "live";
    s.failures = 0;
  }
  switch (m.t) {
    case "hello":
      s.hello = m;
      s.backoff = 0;
      // Ask for every agent, not just the six slots.
      s.ws?.send(JSON.stringify({ t: "subscribe", agents: true }));
      break;
    case "state": {
      s.backoff = 0;
      s.frame = L.parseFrame(m);
      s.frameAt = Date.now();
      // Its agents message follows at once; until then the last one stands,
      // so the roster doesn't blank (and lose its scroll) between the two.
      beat();
      if (s.alert.update(s.frame, "live", s.talking, s.frameAt)) {
        s.alertAt = s.frameAt;
        navigator.vibrate?.([30, 60, 30]);
        announce("another agent needs you");
      }
      break;
    }
    case "agents": {
      const a = L.parseAgents(m);
      if (!s.frame || a.seq !== s.frame.seq) break; // only alongside its own state
      s.agents = a;
      s.agentsAt = Date.now();
      if (a.focus != null) {
        const said = [L.agentName(a, a.focus), L.agentLabel(a, a.focus), L.shortWords[a.agents[a.focus].s]].filter(Boolean).join(", ");
        if (a.agents[a.focus].pane !== s.announced) announce(said);
        s.announced = a.agents[a.focus].pane;
      }
      break;
    }
    case "ack": {
      const key = s.inFlight.get(m.id);
      if (key === undefined) return;
      s.inFlight.delete(m.id);
      const sent = s.sentFor.get(m.id);
      s.sentFor.delete(m.id);
      s.flashes.set(key, { ok: m.ok === true, at: Date.now() });
      if (m.ok !== true) show(L.ackReason(m));
      else if (sent && answered[sent.action]) show(`${answered[sent.action]} · ${sent.name}`, { tone: "done", ms: confirmFor });
      break;
    }
  }
}

// Reads text out to screen readers through the polite live region. The
// same text twice in a row is still read: the region is cleared first.
function announce(text) {
  const r = $("live");
  r.textContent = "";
  setTimeout(() => { r.textContent = text; }, 50);
}

function beat() {
  s.beats.push(Date.now());
  if (s.beats.length > 24) s.beats.splice(0, s.beats.length - 24);
}

function show(text, { tone = "notice", ms = noticeFor } = {}) {
  s.notice = { text, tone, until: Date.now() + ms };
  announce(text);
}

// Stale: nothing heard for pingStale. Close and reconnect.
setInterval(() => {
  if (s.ws && s.ws.readyState === WebSocket.OPEN && Date.now() - s.lastHeard > pingStale) {
    const ws = s.ws;
    s.ws = null;
    ws.close();
    drop("no answer", true);
  }
}, 1000);

document.addEventListener("visibilitychange", () => {
  if (document.hidden) suspend();
  else { s.backoff = 0; connect(); }
  wake();
});
addEventListener("pageshow", (e) => { if (e.persisted) { s.backoff = 0; connect(); } });

// --- Actions -------------------------------------------------------------------

// Sends an action for the key the user tapped. It is written now or not at
// all: the page never queues across a reconnect and never resends.
function perform(action, key, opts = {}) {
  const fail = (text) => {
    s.flashes.set(key, { ok: false, at: Date.now() });
    show(text);
  };
  if (!isLive() || !s.ws || s.ws.readyState !== WebSocket.OPEN) return fail("not sent: offline");
  if (s.ws.bufferedAmount > 0) return fail("not sent: too late"); // a wedged socket; the 500 ms rule
  const msg = L.actionMessage(s.nextID, action, s.frame?.fpane, opts);
  if (!msg) return fail("no agent focused");
  s.inFlight.set(s.nextID, key);
  if (answered[action]) s.sentFor.set(s.nextID, { action, name: focusName(s.frame, s.agents) ?? "agent" });
  s.nextID++;
  s.ws.send(JSON.stringify(msg));
  navigator.vibrate?.(8);
}

// Focuses the agent in pane, the one a tile or chip showed. The flash key is
// the pane, so its tile and chip flash together.
function focusPane(pane) {
  if (!pane) return;
  perform("focus_pane", `pane:${pane}`, { pane });
}

// --- Build ---------------------------------------------------------------------

function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

// An element holding text, never markup: for names from herdr and what the
// user typed.
function text(tag, t) {
  const e = document.createElement(tag);
  e.textContent = t;
  return e;
}

function layers(e) {
  e.append(el("div", "g"), el("div", "f"));
  return e;
}

const tiles = []; // the up-next tiles
const keys = new Map(); // id -> {el, spec}
const upNextSize = 4;

// The pane each up-next tile showed when last drawn: a tap focuses that
// agent, even if the queue moved since.
const tilePane = [];

function build() {
  const next = $("next");
  for (let p = 0; p < upNextSize; p++) {
    const b = layers(el("button", "face tile empty"));
    b.innerHTML += `<span class="in"><span class="head"><span class="name"><span class="sp"></span><span class="no"></span></span><span class="tw"></span></span><span class="foot"><span class="word">—</span><span class="at"></span><span class="more"></span></span></span>`;
    b.addEventListener("click", () => focusPane(tilePane[p]));
    tiles[p] = b;
    next.append(b);
  }
  swipe(next);
  $("roster-open").addEventListener("click", openSheet);
  $("agents-close").addEventListener("click", closeSheet);
  findControls();

  const grid = $("drive");
  drive.forEach((spec) => {
    const b = layers(el("button", "face key"));
    b.innerHTML += `${hint(spec)}<span class="led"></span><span class="legend">${spec.legend}</span>${spec.hold ? `<span class="hold"></span>` : ""}`;
    b.setAttribute("aria-label", spec.name);
    if (spec.hold) holdKey(b, spec);
    else {
      if (spec.id === "talk") b.addEventListener("click", () => (s.talking ? closeTalk() : openTalk()));
      else b.addEventListener("click", () => perform(spec.action, spec.id));
      press(b, spec.id);
    }
    grid.append(b);
    keys.set(spec.id, { el: b, spec });
  });

  const row = $("tools");
  for (const spec of tools) {
    const b = layers(el("button", "face key compact"));
    b.innerHTML += `<span class="legend">${spec.legend}</span>`;
    b.setAttribute("aria-label", spec.name);
    if (spec.repeat) repeat(b, spec);
    else {
      b.addEventListener("click", () => perform(spec.action, spec.id));
      press(b, spec.id);
    }
    row.append(b);
    keys.set(spec.id, { el: b, spec });
  }
}

// A key's corner hint: its shortcut letter where there's a keyboard (and
// only when the legend doesn't already say it), "hold" on a hold key.
function hint(spec) {
  if (spec.hold) return `<span class="idx cap">${keyboardish ? `hold ${spec.key}` : "hold"}</span>`;
  if (!spec.key || spec.key.length !== 1) return "";
  return `<span class="idx" aria-hidden="true">${spec.key}</span>`;
}

// always sends only after a 400 ms hold, its bar filling meanwhile. Lifting
// early, or keyboard activation that can't hold, explains instead. The hold
// ends cleanly when the browser takes the pointer or the window blurs. It
// answers the agent focused when it began: if focus moves during the hold,
// nothing is sent, so a lasting approval never lands on an agent unseen.
const holds = new Map(); // id -> {start, early, end}
function holdKey(b, spec) {
  let timer = null;
  const end = () => {
    clearTimeout(timer);
    timer = null;
    b.classList.remove("holding");
    s.pressed.delete(spec.id);
  };
  const start = () => {
    if (timer) return;
    s.pressed.add(spec.id);
    b.classList.add("holding");
    const pane = s.frame?.fpane ?? null;
    timer = setTimeout(() => {
      end();
      if ((s.frame?.fpane ?? null) !== pane) {
        s.flashes.set(spec.id, { ok: false, at: Date.now() });
        show("not sent: focus moved");
        return;
      }
      perform(spec.action, spec.id);
    }, holdFor);
  };
  const early = () => {
    if (!timer) return;
    end();
    show(`hold ${spec.legend} to approve`);
  };
  b.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try { b.setPointerCapture(e.pointerId); } catch { /* a pointer the browser no longer tracks */ }
    start();
  });
  b.addEventListener("pointerup", early);
  for (const t of ["pointercancel", "lostpointercapture"]) b.addEventListener(t, end);
  addEventListener("blur", end);
  b.addEventListener("click", (e) => { if (e.detail === 0) show(`hold ${spec.key} to approve ${spec.legend}`); });
  b.addEventListener("contextmenu", (e) => e.preventDefault());
  holds.set(spec.id, { start, early, end });
}

// Long legends shrink to fit their key, down to 60%.
function fit() {
  for (const { el: b } of keys.values()) {
    const l = b.querySelector(".legend");
    l.style.fontSize = "";
    const full = parseFloat(getComputedStyle(l).fontSize);
    const room = b.clientWidth - 8;
    if (l.scrollWidth > room) l.style.fontSize = `${Math.max(full * 0.6, (full * room) / l.scrollWidth)}px`;
  }
}

// Pressed look while a finger is down.
function press(b, id) {
  const up = () => s.pressed.delete(id);
  b.addEventListener("pointerdown", () => s.pressed.add(id));
  for (const t of ["pointerup", "pointercancel", "pointerleave"]) b.addEventListener(t, up);
}

// ▲ and ▼ send once on touch-down, then repeat at 10 Hz while held.
function repeat(b, spec) {
  let timer = null, interval = null;
  const stop = () => {
    clearTimeout(timer);
    clearInterval(interval);
    timer = interval = null;
    s.pressed.delete(spec.id);
  };
  b.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    b.setPointerCapture?.(e.pointerId);
    s.pressed.add(spec.id);
    perform(spec.action, spec.id);
    timer = setTimeout(() => { interval = setInterval(() => perform(spec.action, spec.id), 100); }, 350);
  });
  for (const t of ["pointerup", "pointercancel", "lostpointercapture"]) b.addEventListener(t, stop);
  b.addEventListener("click", (e) => { if (e.detail === 0) perform(spec.action, spec.id); }); // keyboard activation
  b.addEventListener("contextmenu", (e) => e.preventDefault());
}

// A horizontal swipe across the strip moves to the next or previous agent.
function swipe(strip) {
  let x0 = 0, y0 = 0, on = false;
  strip.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    on = true; x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
  }, { passive: true });
  strip.addEventListener("touchend", (e) => {
    if (!on) return;
    on = false;
    const t = e.changedTouches[0];
    const dx = t.clientX - x0, dy = t.clientY - y0;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) perform(dx < 0 ? "next_agent" : "prev_agent", "swipe");
  }, { passive: true });
}

// --- Talk ----------------------------------------------------------------------

function openTalk() {
  if (!isLive()) return show("not sent: offline");
  s.talking = true;
  s.alert.cancel();
  s.alertAt = -Infinity;
  $("talk").hidden = false;
  const t = $("talk-text");
  t.value = "";
  updateCount();
  t.focus();
}

function closeTalk() {
  s.talking = false;
  $("talk").hidden = true;
  $("talk-text").blur();
}

function updateCount() {
  $("talk-count").textContent = `${[...$("talk-text").value].length}/${L.insertTextLimit}`;
}

function sendTalk() {
  const text = $("talk-text").value.trim();
  closeTalk();
  if (!text) return show("nothing to type");
  perform("insert_text", "talk", { text });
}

// --- Render --------------------------------------------------------------------

function flashOf(key, now) {
  const f = s.flashes.get(key);
  if (!f) return null;
  const age = now - f.at;
  if (f.ok) return age < flashFor ? "ok" : null;
  return age < errorFor ? "error" : null;
}

function paintLayers(e, glow, amount, flash) {
  const g = e.children[0], f = e.children[1];
  if (glow) { g.style.background = colors[glow.hue]; g.style.opacity = amount.toFixed(3); }
  else g.style.opacity = "0";
  if (flash) { f.style.background = flash === "ok" ? "#ffffff" : colors.red; f.style.opacity = "1"; }
  else f.style.opacity = "0";
}

function setText(e, text) {
  if (e.textContent !== text) e.textContent = text;
}

function render() {
  const now = Date.now();
  const f = s.frame;
  const link = lighting();
  const live = L.isLive(f, link);
  const rm = reduceMotion.matches;
  const elapsed = (now - s.frameAt) / 1000;
  const connected = isLive();

  // Header
  let [lc, lw] = ["rgb(229 229 229 / .5)", "link"];
  if (s.phase === "live") [lc, lw] = f?.herdr === false ? [colors.amber, "herdr off"] : ["#1e8a4c", "live"];
  else if (s.phase === "stale") [lc, lw] = [colors.amber, "stale"];
  else if (s.phase === "unreachable") [lc, lw] = ["#b81d13", "offline"];
  $("link").style.setProperty("--link-color", lc);
  setText($("link-word"), lw);
  setText($("host"), s.hello?.host ?? location.hostname.split(".")[0]);

  // The focused agent: "infra·1" from the agents message; "a+"/"a2" or
  // "--" without it. Its words are the tiles' words ("needs you").
  const slot = live ? L.slotName(f) : null;
  const fa = live && s.agents?.focus != null ? s.agents.agents[s.agents.focus] : null;
  const hero = $("hero");
  setText(hero.querySelector(".sp"), fa ? L.spaceName(s.agents, fa.sp) : slot ?? "--");
  setText(hero.querySelector(".no"), fa ? `·${fa.n}` : "");
  const fl = fa ? L.agentLabel(s.agents, s.agents.focus) : "";
  setText($("hero-label"), fl);
  $("hero-label").title = fl;
  const hg = live && f.fstate ? L.slotGlow(f.fstate) : null;
  const hc = hg ? (hg.hue === "gray" ? "#e5e5e5" : colors[hg.hue]) : "rgb(229 229 229 / .6)";
  hero.style.setProperty("--hero-color", hc);

  let words = L.status(f, link, elapsed);
  let fw = live ? L.focusedWait(f, elapsed) : null;
  if (fa) {
    words = L.shortWords[fa.s];
    fw = L.agentWait(fa, (now - s.agentsAt) / 1000);
  } else if (slot && words.startsWith(slot + " ")) {
    words = words.slice(slot.length + 1);
    if (fw !== null) words = words.slice(0, -(L.wait(fw).length + 1));
  } else if (s.phase === "unreachable") words = "tally offline";
  setText($("state"), words);
  $("wait").style.setProperty("--wait-color", fa?.s === "G" ? colors.green : colors.amber);

  const detail = $("detail");
  if (s.notice && s.notice.until > now) {
    detail.classList.toggle("notice", s.notice.tone === "notice");
    detail.classList.toggle("done", s.notice.tone === "done");
    setText(detail, s.notice.text);
  } else {
    detail.classList.remove("notice", "done");
    setText(detail, nextText(live ? s.agents : null, now) ?? detailText());
  }
  setText($("wait"), fw !== null ? L.wait(fw) : "");
  trace(now, connected);

  // Up next
  // The last list stays while the link isn't live: queueTile and chip give
  // it no glow and the strip dims, so the agents are still there to read.
  const list = s.agents;
  const aElapsed = (now - s.agentsAt) / 1000;
  const dimmed = L.stripDimmed(f, link) && f !== null;
  $("next").classList.toggle("dimmed", dimmed);
  $("roster").classList.toggle("dimmed", dimmed);
  setText($("next-trailing"), list ? L.upNextSummary(list) : "");
  const queued = L.upNext(list, upNextSize);
  tiles.forEach((t, p) => {
    const i = queued[p];
    const a = i != null ? list.agents[i] : null;
    tilePane[p] = a?.pane ?? null;
    const look = L.queueTile(p, f, list, link);
    const flash = a ? flashOf(`pane:${a.pane}`, now) : null;
    paintFace(t, look, now, rm, flash, !!a);
    t.disabled = !connected || !a;
    // Named by its title or tab when it has one, its place moving to the
    // foot; else by its place, as before.
    const label = a ? L.agentLabel(list, i) : "";
    t.classList.toggle("named", !!label);
    setText(t.querySelector(".sp"), label || (a ? L.spaceName(list, a.sp) : ""));
    setText(t.querySelector(".no"), a && !label ? `·${a.n}` : "");
    setText(t.querySelector(".at"), label ? L.agentName(list, i) : "");
    t.title = label ? `${L.agentName(list, i)} · ${label}` : "";
    const w = L.agentWait(a, aElapsed);
    setText(t.querySelector(".tw"), w !== null ? L.wait(w) : "");
    setText(t.querySelector(".word"), a ? L.shortWords[a.s] : p === 0 && list ? "nothing waiting" : "—");
    const extra = p === upNextSize - 1 && list ? list.queue.length - upNextSize : 0;
    setText(t.querySelector(".more"), extra > 0 ? `+${extra} more` : "");
    t.setAttribute("aria-label", a
      ? [L.agentName(list, i), label, L.shortWords[a.s], w !== null ? L.wait(w) : "", look.focused ? "focused" : ""].filter(Boolean).join(", ")
      : "nothing waiting");
  });

  // Roster
  const n = list ? list.agents.length + list.more : 0;
  setText($("roster-open"), list ? `${n === 1 ? "1 agent" : `${n} agents`} · all ▸` : "all ▸");
  const r = $("roster");
  renderRoster(r, list, f, link, now, rm, connected);
  if (!$("agents-sheet").hidden) {
    renderList($("agent-list"), list, f, link, now, connected);
    setText($("sheet-summary"), list ? `· ${L.upNextSummary(list)}` : "");
    setText($("sheet-more"), list?.more ? `${list.more} more agents than tally lists` : "");
    $("sheet-hint").hidden = !list?.agents.length || list.agents.some((a) => a.title);
  }

  // Drive and tools
  const target = live && f.fpane != null ? focusName(f, list) : null;
  setText($("drive-trailing"), target ? `target ${target}` : "no target");
  for (const { el: b, spec } of keys.values()) {
    const glow = L.drive(spec.action, f, link);
    const amount = glow ? L.intensity(glow, now, rm) : 0;
    const flash = flashOf(spec.id, now);
    const recording = spec.id === "talk" && s.talking;
    const lit = glow && amount > 0.5;
    b.classList.toggle("lit", !!glow);
    b.classList.toggle("recording", recording);
    b.classList.toggle("pressed", s.pressed.has(spec.id));
    b.classList.toggle("disabled", !connected);
    b.setAttribute("aria-disabled", String(!connected));
    let ink = glow ? "var(--ink)" : "var(--legend)";
    if (lit) ink = inkOn(glow.hue);
    if (flash === "error") ink = "#ffffff";
    if (recording) ink = "#0f0e12";
    if (flash === "ok") ink = "#0f0e12";
    b.style.setProperty("--key-ink", ink);
    let led = "rgb(118 118 118 / .35)";
    if (recording) led = "#ffffff";
    else if (glow && amount > 0.05) led = lit ? inkOn(glow.hue) + "cc" : colors[glow.hue];
    b.style.setProperty("--led", led);
    paintLayers(b, recording ? null : glow, amount, flash);
    if (spec.id === "talk") setText(b.querySelector(".legend"), s.talking ? "cancel" : "talk");
  }

  // Alert border
  $("alert").hidden = !(now - s.alertAt < L.alertMS);

  if (!$("settings").hidden) renderSettings();
}

// A tile or chip: its glow, flash, focus outline and ink.
function paintFace(e, look, now, rm, flash, filled) {
  const amount = look.glow ? L.intensity(look.glow, now, rm) * look.emphasis : 0;
  // Light ink once the glow covers the face: past 45% over the dark theme's
  // keys, but only past 80% over the light theme's, where a weaker glow is
  // still a pale face.
  const hot = look.glow && amount > (darkTheme() ? 0.45 : 0.8) && look.glow.hue !== "gray";
  const ink = flash === "ok" ? "#0f0e12" : flash === "error" ? "#ffffff" : hot ? inkOn(look.glow.hue) : filled ? "var(--ink)" : "var(--legend)";
  e.classList.toggle("empty", !filled);
  e.classList.toggle("focused", look.focused);
  e.style.setProperty("--tile-ink", ink);
  e.style.opacity = look.focused || !filled ? "1" : String(Math.max(look.emphasis, 0.75));
  paintLayers(e, look.glow, amount, flash);
}

// Draws the roster into box: a row per space, a chip per agent. Rows and
// chips are rebuilt only when the agents or spaces change.
function renderRoster(box, list, f, link, now, rm, connected) {
  const all = L.roster(list);
  // On the pad, as many lines as --rows allows; spaces past them fold into
  // one last line. The sheet shows every space.
  const lines = box.classList.contains("big") ? Infinity : Number(getComputedStyle(box).getPropertyValue("--rows")) || 3;
  const fold = all.length > lines;
  const rows = fold ? all.slice(0, lines - 1) : all;
  const hidden = fold ? all.slice(lines - 1) : [];
  const shape = JSON.stringify([fold, rows.map((r) => [r.name, r.agents.map((i) => list.agents[i].pane)])]);
  if (box.dataset.shape !== shape) {
    box.dataset.shape = shape;
    box.replaceChildren();
    if (!all.length) box.append(el("div", "empty-note", list ? "no agents" : "—"));
    for (const r of rows) {
      const row = el("div", "space-row");
      const name = el("span", "sp-name");
      name.textContent = r.name;
      const chips = el("div", "chips");
      for (const i of r.agents) {
        const pane = list.agents[i].pane;
        const c = layers(el("button", "face chip"));
        c.append(el("span"));
        c.dataset.i = String(i);
        c.addEventListener("click", () => focusPane(pane));
        chips.append(c);
      }
      row.append(name, chips);
      box.append(row);
    }
    if (fold) {
      const more = el("button", "hidden-row");
      more.innerHTML = `<i></i><span class="what"></span><span class="go">all ▸</span>`;
      more.addEventListener("click", openSheet);
      box.append(more);
    }
  }
  if (fold) {
    // What the folded spaces hold, so a waiting agent there isn't invisible.
    let n = 0, g = 0, count = 0;
    for (const r of hidden) for (const i of r.agents) {
      count++;
      if (list.agents[i].s === "N") n++;
      else if (list.agents[i].s === "G") g++;
    }
    const parts = [`${hidden.length}${rows.length ? " more" : ""} space${hidden.length === 1 ? "" : "s"}`];
    if (n) parts.push(`${n} need${n === 1 ? "s" : ""} you`);
    if (g) parts.push(`${g} done`);
    if (!n && !g) parts.push(`${count} agent${count === 1 ? "" : "s"}`);
    const more = box.querySelector(".hidden-row");
    setText(more.querySelector(".what"), parts.join(" · "));
    more.style.setProperty("--dot", n ? colors.amber : g ? colors.green : "transparent");
    more.setAttribute("aria-label", `${parts.join(", ")}. show every agent`);
  }
  for (const c of box.querySelectorAll(".chip")) {
    const i = Number(c.dataset.i);
    const a = list.agents[i];
    const look = L.chip(i, f, list, link);
    paintFace(c, look, now, rm, flashOf(`pane:${a.pane}`, now), true);
    c.disabled = !connected;
    setText(c.querySelector("span"), String(a.n));
    const label = L.agentLabel(list, i);
    c.setAttribute("aria-label", `${L.agentName(list, i)}${label ? `, ${label}` : ""}, ${L.shortWords[a.s]}${look.focused ? ", focused" : ""}`);
    c.title = label ? `${L.agentName(list, i)} · ${label}` : L.agentName(list, i);
  }
}

// The every-agent sheet: a search box, a state filter, and one row per
// matching agent, grouped by space. Rows are rebuilt only when what they
// show changes, so the list keeps its scroll while times count up.
function findControls() {
  const box = $("filters");
  for (const x of L.filters) {
    const b = el("button");
    b.dataset.id = x.id;
    b.innerHTML = `${x.id === "all" ? "" : "<i></i>"}<span class="w"></span><span class="c"></span>`;
    setText(b.querySelector(".w"), x.word);
    if (x.id !== "all") b.style.setProperty("--dot", stateColor(x.id === "idle" ? "R" : x.id));
    b.addEventListener("click", () => {
      s.findFilter = s.findFilter === x.id ? "all" : x.id;
    });
    box.append(b);
  }
  const input = $("find");
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      // Go: pick the first match. Picking closes the sheet, so this key
      // must stop here: past it, Enter is the drive key that presses
      // Enter in the agent.
      e.preventDefault();
      e.stopPropagation();
      // Matched now, not from the drawn rows, which may be a frame behind.
      const i = L.findAgents(s.agents, input.value, s.findFilter)[0]?.agents[0];
      if (i == null || !isLive()) return;
      focusPane(s.agents.agents[i].pane);
      closeSheet();
    } else if (e.key === "Escape" && input.value) {
      e.stopPropagation(); // clear first; a second Escape closes
      input.value = "";
    }
  });
}

// A state's swatch color: the tiles' hues, gray for idle, none for unknown.
function stateColor(code) {
  const g = L.slotGlow(code);
  if (!g) return "transparent";
  return g.hue === "gray" ? "rgb(var(--key))" : colors[g.hue];
}

function renderList(box, list, f, link, now, connected) {
  // The search is read from the box each frame, not from its events:
  // dictation and composed input don't always fire them in step.
  const query = $("find").value;
  const counts = L.filterCounts(list);
  for (const b of $("filters").children) {
    const id = b.dataset.id;
    b.setAttribute("aria-pressed", String(s.findFilter === id));
    setText(b.querySelector(".c"), String(counts[id]));
    b.disabled = id !== "all" && counts[id] === 0 && s.findFilter !== id;
  }
  const rows = L.findAgents(list, query, s.findFilter);
  const live = L.isLive(f, link);
  const shape = JSON.stringify([query, s.findFilter, live, rows.map((r) => [r.name,
    r.agents.map((i) => { const a = list.agents[i]; return [a.pane, a.s, L.agentName(list, i), L.agentLabel(list, i), L.tabName(list, i), list.focus === i]; })])]);
  if (box.dataset.shape !== shape) {
    box.dataset.shape = shape;
    box.replaceChildren();
    if (!rows.length) {
      const note = el("div", "none-found");
      const filter = L.filters.find((x) => x.id === s.findFilter);
      note.append(text("span", !list ? "—"
        : query ? `no agent matches “${query.trim()}”${filter.id !== "all" ? ` among ${filter.word}` : ""}`
        : filter.id !== "all" ? `no agent is ${filter.word === "needs you" ? "waiting on you" : filter.word}` : "no agents"));
      if (query || s.findFilter !== "all") {
        const clear = text("button", "show all");
        clear.addEventListener("click", () => { $("find").value = ""; s.findFilter = "all"; });
        note.append(clear);
      }
      box.append(note);
    }
    for (const r of rows) {
      const head = el("div", "grp");
      head.append(text("span", r.name), text("span", `${r.agents.length}`));
      box.append(head);
      for (const i of r.agents) {
        const a = list.agents[i];
        const label = L.agentLabel(list, i);
        const tab = L.tabName(list, i);
        const b = el("button", "arow");
        b.dataset.i = String(i);
        b.innerHTML = `<span class="sw"></span><span class="lb"></span><span class="meta"></span><span class="st"><span class="w"></span><span class="tw"></span></span>`;
        b.querySelector(".sw").style.setProperty("--sw", live ? stateColor(a.s) : "transparent");
        const lb = b.querySelector(".lb");
        setText(lb, label || L.agentName(list, i));
        lb.classList.toggle("none", !label);
        b.classList.toggle("bare", !label);
        if (label) b.title = label; // the whole title, where it's cut short
        // Under a title, where it is: tally·2 and its tab, when the tab has a name.
        setText(b.querySelector(".meta"), label ? [L.agentName(list, i), a.title && tab ? tab : ""].filter(Boolean).join(" · ") : "");
        setText(b.querySelector(".st .w"), L.shortWords[a.s]);
        if (list.focus === i) b.setAttribute("aria-current", "true");
        const pane = a.pane;
        b.addEventListener("click", () => {
          focusPane(pane);
          closeSheet(); // picked: back to the drive keys
        });
        box.append(b);
      }
    }
  }
  const elapsed = (now - s.agentsAt) / 1000;
  for (const b of box.querySelectorAll(".arow")) {
    const i = Number(b.dataset.i);
    const a = list.agents[i];
    const w = L.agentWait(a, elapsed);
    setText(b.querySelector(".tw"), w !== null ? L.wait(w) : "");
    b.disabled = !connected;
    const label = L.agentLabel(list, i);
    b.setAttribute("aria-label", [L.agentName(list, i), label, L.shortWords[a.s], w !== null ? L.wait(w) : "", list.focus === i ? "focused" : ""]
      .filter(Boolean).join(", "));
  }
}

// The focused agent's name: "tally·2" when the agents message lists it.
function focusName(f, list) {
  if (list?.focus != null) return L.agentName(list, list.focus);
  return L.slotName(f);
}

// "next: tally·2 5m": who to look at after the focused agent.
function nextText(list, now) {
  const i = L.nextUp(list);
  if (i === null) return null;
  const a = list.agents[i];
  const w = L.agentWait(a, (now - s.agentsAt) / 1000);
  // The queue holds only blocked and done agents: name done ones, and keep
  // the wait, which a narrow screen must not cut off.
  return `next: ${L.agentName(list, i)}${a.s === "G" ? " done" : ""}${w !== null ? ` ${L.wait(w)}` : ""}`;
}

// Sheets are modal dialogs: focus moves in, Tab stays inside, and closing
// puts focus back where it was.
let returnFocus = null;
function openDialog(sheet, first) {
  returnFocus = document.activeElement;
  sheet.hidden = false;
  first.focus();
}
function closeDialog(sheet) {
  sheet.hidden = true;
  returnFocus?.focus?.();
  returnFocus = null;
}
function trapTab(e, sheet) {
  if (e.key !== "Tab") return;
  const f = [...sheet.querySelectorAll("button, input, [href]")].filter((x) => !x.disabled && x.offsetParent !== null);
  if (!f.length) return;
  const [a, z] = [f[0], f[f.length - 1]];
  if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
  else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
}

function openSheet() {
  $("agent-list").dataset.shape = ""; // draw fresh
  $("find").value = ""; // the filter stays; a search starts over
  // With a keyboard, start typing to search; on a phone, don't raise the
  // keyboard over the list.
  openDialog($("agents-sheet"), keyboardish ? $("find") : $("agents-close"));
}

function closeSheet() {
  closeDialog($("agents-sheet"));
}

function via() {
  return location.hostname.endsWith(".ts.net") ? "tailscale" : location.hostname;
}

function detailText() {
  switch (s.phase) {
    case "live": return `via ${via()}` + (s.hello ? ` · tally ${s.hello.tally}` : "");
    case "connecting": return `connecting to ${location.hostname}`;
    case "stale": return s.why;
    default: return `can't reach ${location.hostname}`;
  }
}

// Every frame as a tick, scrolling left over ten seconds. Flat when nothing
// arrives, which is exactly what a stale link looks like.
function trace(now, live) {
  const c = $("trace");
  const dpr = devicePixelRatio || 1;
  const w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
  }
  const ctx = c.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const window = 10000;
  const t = reduceMotion.matches ? (s.beats.at(-1) ?? now) : now;
  ctx.fillStyle = "rgba(229,229,229,.18)";
  ctx.fillRect(0, h - 1, w, 1);
  for (const at of s.beats) {
    const age = t - at;
    if (age < 0 || age >= window) continue;
    const x = Math.round(w * (1 - age / window) * dpr) / dpr;
    ctx.globalAlpha = 1 - (age / window) * 0.7;
    ctx.fillStyle = live ? "#1e8a4c" : colors.amber;
    ctx.fillRect(x - 0.75, 0, 1.5, h);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = live ? "rgba(229,229,229,.6)" : "rgba(229,229,229,.2)";
  ctx.fillRect(w - 2, 0, 2, h);
}

// --- Settings ------------------------------------------------------------------

function renderSettings() {
  setText($("s-host"), s.hello?.host ?? "-");
  setText($("s-version"), s.hello?.tally ?? "-");
  setText($("s-via"), via());
  setText($("s-link"), s.phase);
}

function store(key, fallback) {
  try { const v = localStorage.getItem(key); return v === null ? fallback : v === "1"; } catch { return fallback; }
}
function save(key, on) {
  try { localStorage.setItem(key, on ? "1" : "0"); } catch { /* private mode */ }
}

let lock = null;
async function wake() {
  const want = store("keepAwake", true) && !document.hidden && isLive();
  if (want && !lock && "wakeLock" in navigator) {
    try {
      lock = await navigator.wakeLock.request("screen");
      lock.addEventListener("release", () => { lock = null; });
    } catch { lock = null; }
  } else if (!want && lock) {
    lock.release();
    lock = null;
  }
}
setInterval(wake, 2000);

function settings() {
  const awake = $("s-awake");
  awake.checked = store("keepAwake", true);
  awake.addEventListener("change", () => { save("keepAwake", awake.checked); wake(); });
  if (!("wakeLock" in navigator)) $("s-awake-note").textContent = "this browser can't keep the screen on.";
  $("settings-open").addEventListener("click", () => { openDialog($("settings"), $("settings-close")); renderSettings(); });
  $("settings-close").addEventListener("click", () => closeDialog($("settings")));
}

// --- Home screen ---------------------------------------------------------------

const standalone = () => navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
let deferredInstall = null; // Chrome on Android offers its own install prompt
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredInstall = e; });

// The home screen copy opens the address it was saved from and, on iOS,
// has its own cookies. So while the install card is open, put a fresh
// single-use sign-in code in this page's address; its first launch signs
// itself in. The code leaves the address when the card closes, so it
// doesn't linger in the tab or its history.
async function armInstallLink() {
  try {
    const r = await fetch("/install-code", { method: "POST", credentials: "same-origin" });
    if (!r.ok) return;
    const { code } = await r.json();
    history.replaceState(null, "", `/?code=${encodeURIComponent(code)}`);
  } catch { /* offline: the home screen copy will ask for the password */ }
}

async function showInstall() {
  if (deferredInstall) {
    await armInstallLink();
    const prompt = deferredInstall;
    deferredInstall = null;
    prompt.prompt();
    try { await prompt.userChoice; } finally { disarmInstallLink(); }
    return;
  }
  if (!/iphone|ipad|ipod/i.test(navigator.userAgent)) {
    $("install-steps").children[0].lastElementChild.innerHTML = "open your browser's menu";
    $("install-steps").children[1].lastElementChild.innerHTML = "choose <b>install</b> or <b>add to home screen</b>";
  }
  await armInstallLink();
  $("install").hidden = false;
}

function disarmInstallLink() {
  if (location.search) history.replaceState(null, "", "/");
}

function hideInstall() {
  $("install").hidden = true;
  disarmInstallLink();
  save("installSeen", true);
}

function install() {
  if (standalone()) {
    $("s-home").hidden = true;
    return;
  }
  $("install-later").addEventListener("click", hideInstall);
  $("install-ok").addEventListener("click", hideInstall);
  $("s-install").addEventListener("click", () => { closeDialog($("settings")); showInstall(); });
  // First run in a browser tab: recommend the home screen once.
  if (!store("installSeen", false)) setTimeout(showInstall, 800);
}

// --- Keyboard ------------------------------------------------------------------

// Whether the focused element got focus from a pointer press.
let focusByPointer = false, pointerAt = 0;
addEventListener("pointerdown", () => { pointerAt = Date.now(); }, true);
addEventListener("focusin", () => { focusByPointer = Date.now() - pointerAt < 1000; }, true);

function keyboard() {
  addEventListener("keydown", (e) => {
    if (!$("install").hidden) {
      if (e.key === "Escape") hideInstall();
      return;
    }
    if (!$("settings").hidden) {
      if (e.key === "Escape") closeDialog($("settings"));
      trapTab(e, $("settings"));
      return;
    }
    if (!$("agents-sheet").hidden) {
      if (e.key === "Escape") closeSheet();
      else if (e.key === "/" && document.activeElement !== $("find")) { e.preventDefault(); $("find").focus(); }
      trapTab(e, $("agents-sheet"));
      return;
    }
    if (s.talking) {
      if (e.key === "Escape") { e.preventDefault(); closeTalk(); }
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat && !e.key.startsWith("Arrow")) return;
    // 1-4 the up-next tiles, 0 or space the queue's head, [ and ] the
    // previous and next agent in sidebar order.
    if (/^[1-4]$/.test(e.key)) { e.preventDefault(); focusPane(tilePane[Number(e.key) - 1]); return; }
    // Space on a control reached without a pointer (a screen reader's
    // cursor, say) presses that control, as it should. A button that holds
    // focus only because it was clicked doesn't count, or Space would press
    // yes again; :focus-visible can't tell, since a key press sets it.
    if (e.key === " " && !focusByPointer && document.activeElement?.matches?.("button, input")) return;
    if (e.key === "0" || e.key === " ") { e.preventDefault(); focusPane(tilePane[0]); return; }
    if (e.key === "[" || e.key === "]") { e.preventDefault(); perform(e.key === "]" ? "next_agent" : "prev_agent", "swipe"); return; }
    if (e.key === "t") { e.preventDefault(); openTalk(); return; }
    for (const { spec } of keys.values()) {
      if (spec.key && spec.key === e.key) {
        e.preventDefault();
        if (spec.hold) holds.get(spec.id).start();
        else perform(spec.action, spec.id);
        return;
      }
    }
  });
  // A held key confirms on its timer; let go early and it explains.
  addEventListener("keyup", (e) => {
    for (const [id, h] of holds) if (keys.get(id).spec.key === e.key) h.early();
  });
}

// --- Start ---------------------------------------------------------------------

function loop() {
  let last = 0;
  const tick = (t) => {
    if (t - last >= 33) { last = t; render(); }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

build();
fit();
addEventListener("resize", fit);
document.fonts?.ready.then(fit);
settings();
install();
keyboard();
$("talk-text").addEventListener("input", updateCount);
$("talk-text").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendTalk(); }
});
$("talk").addEventListener("submit", (e) => { e.preventDefault(); sendTalk(); });
$("talk-cancel").addEventListener("click", closeTalk);
document.addEventListener("touchstart", () => {}, { passive: true }); // :active on iOS
// iOS Safari pinches even with user-scalable=no; its gesture events are the only way to stop it.
for (const t of ["gesturestart", "gesturechange", "gestureend"]) {
  document.addEventListener(t, (e) => e.preventDefault(), { passive: false });
}
connect();
loop();
