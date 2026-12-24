// Lighting and readout for the browser pad: a port of the hardware pad's
// render.py, keyed by action instead of OLED label. Pure functions of the
// frame and the link; lighting_test.mjs holds the same cases as
// vibe-macropad's tests/test_render.py.

export const unfocused = 0.6;
// Opacity of an unlit key's plate. Unlit keys stay tappable.
export const unlit = 0.35;
// The cross-agent alert's amber border, in ms.
export const alertMS = 400;

// Link: "none" (no frame yet), "live" or "stale".
export function isLive(frame, link) {
  return link === "live" && frame != null && frame.herdr !== false;
}

export function stripDimmed(frame, link) {
  return !isLive(frame, link);
}

// A glow: {hue, pattern, level}. Hues: amber green blue red gray.
// Patterns: solid, pulse (1 Hz on/off), breathe (2 s cycle).
const glow = (hue, pattern = "solid", level = 1) => ({ hue, pattern, level });

export function slotGlow(code) {
  switch (code) {
    case "N": return glow("amber", "pulse");
    case "G": return glow("green");
    case "W": return glow("blue", "breathe");
    case "R": return glow("gray", "solid", 0.6);
    case "U": return glow("gray", "solid", 0.3);
    default: return null;
  }
}

// Slot tile n (0-based): {glow, focused, emphasis}.
export function tile(n, frame, link) {
  if (!isLive(frame, link)) return { glow: null, focused: false, emphasis: unfocused };
  const slot = n < frame.slots.length ? frame.slots[n] : null;
  const focused = frame.focus === n + 1;
  return { glow: slotGlow(slot?.s), focused, emphasis: focused ? 1 : unfocused };
}

// Blocked agents, overflow included.
export function waiting(frame) {
  if (!frame) return 0;
  return frame.slots.filter((s) => s?.s === "N").length + (frame.overflow.N ?? 0);
}

export function overflowTotal(frame) {
  if (!frame) return 0;
  let n = 0;
  for (const [k, v] of Object.entries(frame.overflow)) if (k !== "blocked_since" && typeof v === "number") n += v;
  return n;
}

// ATTN pulses while any agent waits, overflow included.
export function attn(frame, link) {
  if (!isLive(frame, link) || waiting(frame) === 0) return null;
  return glow("amber", "pulse");
}

// DRIVE keys light when they matter for the focused agent.
export function drive(action, frame, link) {
  if (!isLive(frame, link)) return null;
  const f = frame.fstate;
  switch (action) {
    case "interrupt": return f === "W" || f === "N" ? glow("red") : null;
    case "approve_once": case "approve_always": case "deny":
      return f === "N" ? glow("amber", "pulse") : null;
    case "submit": return f === "R" || f === "G" ? glow("green") : null;
    case "background": return f === "W" ? glow("blue") : null;
    default: return null;
  }
}

// 1 Hz on/off, on for the first half of each second.
export const blink = (ms) => ms % 1000 < 500;

// 2 s cycle between 15% and 35%, as the pad breathes.
export const breathe = (ms) => 0.25 - 0.10 * Math.cos((2 * Math.PI * (ms % 2000)) / 2000);

// How much of a glow shows at time ms, 0...1. Under reduced motion
// patterns hold steady.
export function intensity(g, ms, reduceMotion = false) {
  let p;
  switch (g.pattern) {
    case "pulse": p = reduceMotion || blink(ms) ? 1 : 0; break;
    case "breathe": p = reduceMotion ? 1 : 0.55 + (0.45 * (breathe(ms) - 0.15)) / 0.2; break;
    default: p = 1;
  }
  return p * g.level;
}

// The cross-agent alert: fires when another agent starts waiting on you —
// a rise in the blocked count, minus one when the focused agent itself
// became blocked; never on the first frame after a (re)connect and never
// while talk is open.
export class Alert {
  constructor() {
    this.waiting = null; // blocked agents in the last live frame; null: no baseline
    this.focused = false;
    this.start = null;
  }

  // Feed every frame and link change; returns true when a new alert starts.
  update(frame, link, talk, now) {
    if (talk) this.start = null;
    if (!frame || link !== "live" || frame.herdr === false) {
      this.waiting = null;
      return false;
    }
    const w = waiting(frame), f = frame.fstate === "N";
    let fired = false;
    if (this.waiting !== null && !talk) {
      let added = w - this.waiting;
      if (f && !this.focused) added -= 1; // the agent in front of you: its keys already pulse
      if (added > 0) { this.start = now; fired = true; }
    }
    this.waiting = w;
    this.focused = f;
    return fired;
  }

  cancel() { this.start = null; }

  showing(now) {
    if (this.start === null) return false;
    const t = now - this.start;
    return t >= 0 && t < alertMS;
  }
}

// --- Readout ---------------------------------------------------------------

const words = { N: "needs approval", G: "done", W: "working", R: "ready", U: "unknown" };
export const shortWords = { N: "needs you", G: "done", W: "working", R: "ready", U: "unknown" };

// "42s", "5m", "1h05".
export function wait(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
}

// "a2", "a+" beyond the slots, null when the focus isn't an agent.
export function slotName(frame) {
  if (frame.focus == null) return null;
  return frame.focus >= 1 ? `a${frame.focus}` : "a+";
}

function focusedSlot(frame) {
  const f = frame.focus;
  if (f == null || f < 1 || f > frame.slots.length) return null;
  return frame.slots[f - 1];
}

// The focused agent's wait, plus the time since the frame arrived.
export function focusedWait(frame, elapsed) {
  const s = focusedSlot(frame);
  if (frame.fstate !== "N" || s?.since == null) return null;
  return s.since + Math.floor(Math.max(0, elapsed));
}

export function slotWait(slot, elapsed) {
  if (slot?.s !== "N" || slot.since == null) return null;
  return slot.since + Math.floor(Math.max(0, elapsed));
}

export function overflowWait(frame, elapsed) {
  const b = frame.overflow.blocked_since;
  if (!Array.isArray(b) || b.length === 0) return null;
  return Math.max(...b) + Math.floor(Math.max(0, elapsed));
}

// Status line: "a2 needs approval 5m", or the reason nothing is live.
export function status(frame, link, elapsed) {
  if (link === "none") return "connecting";
  if (link === "stale") return "tally offline";
  if (!frame) return "waiting for state";
  if (frame.herdr === false) return "herdr offline";
  const slot = slotName(frame);
  if (slot === null || frame.fstate == null) {
    return frame.slots.some((s) => s) || overflowTotal(frame) > 0 ? "no agent focused" : "no agents";
  }
  let out = `${slot} ${words[frame.fstate] ?? "unknown"}`;
  const w = focusedWait(frame, elapsed);
  if (w !== null) out += ` ${wait(w)}`;
  return out;
}

// --- Frames ----------------------------------------------------------------

const codes = new Set(["N", "G", "W", "R", "U"]);

// Normalizes a state message leniently: a field with the wrong type falls
// back to its default rather than failing the frame, as the pad does.
export function parseFrame(m) {
  const int = (v) => (Number.isInteger(v) ? v : null);
  const slots = Array.isArray(m.slots)
    ? m.slots.map((s) => (s && typeof s === "object" && typeof s.s === "string"
      ? { s: codes.has(s.s) ? s.s : "U", pane: typeof s.pane === "string" ? s.pane : "", since: int(s.since) }
      : null))
    : [null, null, null, null, null, null];
  const overflow = {};
  if (m.overflow && typeof m.overflow === "object" && !Array.isArray(m.overflow)) {
    for (const [k, v] of Object.entries(m.overflow)) {
      if (k === "blocked_since") {
        if (Array.isArray(v)) overflow.blocked_since = v.filter(Number.isInteger);
      } else if (codes.has(k) && Number.isInteger(v)) {
        overflow[k] = v;
      }
    }
  }
  return {
    seq: int(m.seq) ?? 0,
    slots,
    focus: int(m.focus),
    fpane: typeof m.fpane === "string" ? m.fpane : null,
    fstate: typeof m.fstate === "string" ? (codes.has(m.fstate) ? m.fstate : "U") : null,
    overflow,
    herdr: typeof m.herdr === "boolean" ? m.herdr : true,
    space: typeof m.space === "string" ? m.space : null,
  };
}

// --- Actions ---------------------------------------------------------------

const driveActions = new Set(["interrupt", "cycle_mode", "rewind", "approve_once", "approve_always", "deny",
  "autocomplete", "transcript", "compact", "submit", "insert_text", "background", "scroll_up", "scroll_down"]);

export const insertTextLimit = 4000;

// The wire message, or null when a DRIVE action has no agent to target.
// focus_pane names the pane that was tapped (pane), never the focused one.
export function actionMessage(id, action, target, { slot, text, pane } = {}) {
  if (action === "focus_pane") return pane ? { t: "action", id, name: action, target: pane } : null;
  if (driveActions.has(action)) {
    if (!target) return null;
    const m = { t: "action", id, name: action, target };
    if (text != null) m.text = [...text].slice(0, insertTextLimit).join("");
    return m;
  }
  const m = { t: "action", id, name: action };
  if (slot != null) m.slot = slot;
  return m;
}

const ackReasons = { target_gone: "target gone", herdr_offline: "herdr offline", bad_action: "bad action",
  expired: "expired", herdr_error: "herdr error" };

// Lowercase header text for a failed ack.
export function ackReason(a) {
  if (a.err === "herdr_error") return a.msg ? `herdr: ${a.msg}` : "herdr error";
  return ackReasons[a.err] ?? "failed";
}

// --- Agents ----------------------------------------------------------------
// The agents message lists every agent, where the state frame stops at six
// slots. The browser pad picks agents from it: the up-next tiles follow its
// queue, and the roster shows every agent by space.

// Normalizes an agents message as leniently as parseFrame. Queue entries
// and focus that don't name a listed agent are dropped.
export function parseAgents(m) {
  const int = (v) => (Number.isInteger(v) ? v : null);
  const names = (v) => (Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : "")) : []);
  const spaces = names(m.spaces);
  const tabs = names(m.tabs);
  const agents = Array.isArray(m.agents)
    ? m.agents.filter((a) => a && typeof a === "object" && typeof a.pane === "string" && a.pane !== "").map((a) => ({
      s: codes.has(a.s) ? a.s : "U",
      pane: a.pane,
      sp: int(a.sp) ?? -1,
      n: int(a.n) ?? 0,
      since: int(a.since),
      // Sent by a tally that names tabs, and with --titles: absent before.
      ...(int(a.tb) !== null ? { tb: a.tb } : {}),
      ...(typeof a.title === "string" && a.title.trim() ? { title: a.title.trim() } : {}),
    }))
    : [];
  const listed = (i) => Number.isInteger(i) && i >= 0 && i < agents.length;
  const queue = Array.isArray(m.queue) ? [...new Set(m.queue.filter(listed))] : [];
  return {
    seq: int(m.seq) ?? 0,
    spaces,
    tabs,
    agents,
    queue,
    focus: listed(m.focus) ? m.focus : null,
    more: Math.max(0, int(m.more) ?? 0),
  };
}

// An agent's space name, or "s3" for an unnamed or unknown space.
export function spaceName(list, sp) {
  const name = sp >= 0 && sp < list.spaces.length ? list.spaces[sp].trim() : "";
  return name || `s${sp >= 0 ? sp + 1 : "?"}`;
}

// "tally·2": the agent's space and its place in that space.
export function agentName(list, i) {
  const a = list.agents[i];
  return `${spaceName(list, a.sp)}·${a.n}`;
}

// An agent's tab name, or "" when its tab has none or is unknown.
export function tabName(list, i) {
  const tb = list.agents[i].tb ?? -1;
  return tb >= 0 && tb < list.tabs.length ? list.tabs[tb].trim() : "";
}

// What to call an agent where there's room: its session title (sent only
// when tally serve runs with --titles), else its tab's name, else "".
export function agentLabel(list, i) {
  return list.agents[i].title ?? tabName(list, i);
}

// The state filters of the every-agent list, in order. idle covers ready and
// unknown alike.
export const filters = [
  { id: "all", word: "all", has: () => true },
  { id: "N", word: "needs you", has: (s) => s === "N" },
  { id: "G", word: "done", has: (s) => s === "G" },
  { id: "W", word: "working", has: (s) => s === "W" },
  { id: "idle", word: "idle", has: (s) => s === "R" || s === "U" },
];

// The every-agent list: spaces in sidebar order, each with the indexes of
// its agents that pass the state filter and whose title, tab, space or
// space·n name holds every word of query (case ignored). Spaces with none
// left are dropped.
export function findAgents(list, query = "", filter = "all") {
  if (!list) return [];
  const has = (filters.find((x) => x.id === filter) ?? filters[0]).has;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return roster(list)
    .map((r) => ({
      ...r,
      agents: r.agents.filter((i) => {
        if (!has(list.agents[i].s)) return false;
        const text = [list.agents[i].title ?? "", tabName(list, i), r.name, agentName(list, i)].join(" ").toLowerCase();
        return words.every((w) => text.includes(w));
      }),
    }))
    .filter((r) => r.agents.length);
}

// How many agents each filter holds: {all: 15, N: 3, ...}.
export function filterCounts(list) {
  const counts = Object.fromEntries(filters.map((x) => [x.id, 0]));
  for (const a of list?.agents ?? []) for (const x of filters) if (x.has(a.s)) counts[x.id]++;
  return counts;
}

// How long a blocked agent has waited or a done one has sat unread, plus the
// time since the message arrived; null for other states or without a time.
export function agentWait(a, elapsed) {
  if (!a || (a.s !== "N" && a.s !== "G") || a.since == null) return null;
  return a.since + Math.floor(Math.max(0, elapsed));
}

// The up-next tiles: k entries, each an agent index or null when the queue
// is shorter.
export function upNext(list, k = 4) {
  const out = [];
  for (let p = 0; p < k; p++) out.push(list && p < list.queue.length ? list.queue[p] : null);
  return out;
}

// Up-next tile p (0-based): {glow, focused, emphasis}. The queue's head
// carries the full light; the rest show at the unfocused level, brighter
// when focused.
export function queueTile(p, frame, list, link) {
  const i = isLive(frame, link) && list ? upNext(list, p + 1)[p] : null;
  if (i == null) return { glow: null, focused: false, emphasis: unfocused };
  const focused = list.focus === i;
  return { glow: slotGlow(list.agents[i].s), focused, emphasis: p === 0 || focused ? 1 : unfocused };
}

// Roster chip i: {glow, focused, emphasis}, lit like a slot tile.
export function chip(i, frame, list, link) {
  if (!isLive(frame, link) || !list || i >= list.agents.length) return { glow: null, focused: false, emphasis: unfocused };
  const focused = list.focus === i;
  return { glow: slotGlow(list.agents[i].s), focused, emphasis: focused ? 1 : unfocused };
}

// "2 waiting · 3 done", "nothing waiting".
export function upNextSummary(list) {
  if (!list) return "";
  let n = 0, g = 0;
  for (const i of list.queue) {
    if (list.agents[i].s === "N") n++;
    else if (list.agents[i].s === "G") g++;
  }
  const parts = [];
  if (n) parts.push(`${n} waiting`);
  if (g) parts.push(`${g} done`);
  return parts.length ? parts.join(" · ") : "nothing waiting";
}

// The first agent in the queue that isn't the focused one, or null.
export function nextUp(list) {
  if (!list) return null;
  for (const i of list.queue) if (i !== list.focus) return i;
  return null;
}

// The roster: one row per space in sidebar order, each listing its agents'
// indexes in sidebar order.
export function roster(list) {
  if (!list) return [];
  const rows = new Map();
  list.agents.forEach((a, i) => {
    if (!rows.has(a.sp)) rows.set(a.sp, { sp: a.sp, name: spaceName(list, a.sp), agents: [] });
    rows.get(a.sp).agents.push(i);
  });
  return [...rows.values()];
}
