# Many agents: the up-next queue and the roster

Status: built. All six steps are done: the queue, the agents message, `focus_pane`, the browser pad, docs and site, and the phone client.

tally was shaped around the herdr TUI and a MacroPad with six agent keys. Slot n is the sidebar's nth agent, protocol v3 carries six slots, and anything past slot 6 is only a count in `overflow`. With herdr-core and the Herdr app, a working day is often 10 to 30 agents across several spaces and machines. On the browser pad that means:

- Most agents are out of reach. `+N more` is a number. Nothing past slot 6 can be focused except by swiping through `next_agent` one at a time.
- The six tiles are the six *first* agents in sidebar order, which have nothing to do with which agents need you. A blocked agent in slot 14 lights ATTN but has no tile.
- Finished agents (`G`) past slot 6 aren't visible at all: ATTN only counts blocked ones.

This plan changes how a client picks an agent. It puts the agents that need you first, and every agent stays one tap away. The hardware pad and the v2 serial frame stay as they are.

## The idea

Two views of the same agents:

1. **Up next**: a queue of agents waiting on you, most urgent first. Blocked agents (`N`) come first, the one waiting longest at the head. Then finished, unseen agents (`G`), the one that finished longest ago first. Working and idle agents never enter the queue. An agent leaves on its own when its state changes: approving a blocked agent makes it `W`, and looking at a done one makes herdr-core mark it seen, so it becomes `R`.
2. **The roster**: every agent, grouped by space in the app's sidebar order, one small chip each, lit with the slot colors. This is where you go for an agent that doesn't need you but that you want anyway.

The queue answers "what should I look at now?" and the roster answers "where is that one?" Six fixed slots answered neither once there were more than six agents.

### Ordering

The host computes the queue so every client agrees, and so that a later "next" action and the clients use one rule:

1. `N`, by blocked-since, oldest first.
2. `G`, by done-since, oldest first.
3. Ties go to sidebar order.

`slots.Tracker` already keeps blocked-since per pane. It gains done-since the same way: it starts at the first snapshot that shows the agent `done`, ends when the agent leaves that state, and is lost on restart, like blocked-since. Agents tally has no time for count as "just now", as `focusAttention` does today.

### Naming agents without titles

Tiles say `a1`–`a6` today. Once agents are picked out of order or by the dozen, a position number means nothing. Titles and cwds couldn't leave the host when this plan was written, so a chip is named by **its space and its place in that space**: `tally·2` is the second agent in the `tally` space, in sidebar order. Space labels already reach clients (the frame's `space` field, capped at 32 characters and cleaned of control characters), but today only the focused agent's goes out. This plan sends every space's label (decision 1).

## Protocol: a new `agents` message

`state` stays byte-identical: its spec example is pinned by `TestFrameV3MatchesTheSpecExample`, and older phones read it. A client opts in with `{"t":"subscribe","agents":true}`. From then on, every time tally sends `state` it sends an `agents` message with the same `seq` right after it, on the same socket. Opt-in keeps the message order old clients and the existing tests expect (`hello`, `state`, then acks), and spares old phones a message they'd only ignore.

```json
{"t":"agents","v":3,"seq":1042,
 "spaces":["vibe-macro","tally","docs"],
 "agents":[{"s":"W","pane":"w1:p1","sp":0,"n":1},
           {"s":"N","pane":"w1:p2","sp":0,"n":2,"since":312},
           {"s":"G","pane":"w2:p1","sp":1,"n":1,"since":95},
           {"s":"R","pane":"w2:p3","sp":1,"n":2}],
 "queue":[1,2],
 "focus":1,
 "more":0}
```

- `agents` is every agent in sidebar order, the same order as `slots`, so `agents[i]` is slot `i+1` for the first six.
- `sp` indexes `spaces`, the space labels in sidebar order (cleaned and capped like `space`). `n` is the agent's 1-based place in its space.
- `since` is on `N` (seconds blocked) and `G` (seconds since it finished). It's computed when the message is sent, and clients count up between messages, as with `state`.
- `queue` holds indexes into `agents`, most urgent first.
- `focus` is the focused agent's index, or `null`.
- The change check that decides when to send covers both messages: two agents past the slots can swap states without changing `state`.
- `more` counts agents past the cap. The cap is 128 agents, and `spaces` lists only spaces that have an agent in the message. 128 agents in 128 spaces with 32-character ASCII names come to about 13 KB. Non-ASCII names can be four times that, so the builder also drops agents from the end (counting them in `more`) until the encoded message is under 15 KB. Tests pin both worst cases.

A client applies `agents` only when its `seq` matches the last `state`, so it never mixes two snapshots. The `herdr:false` offline frame is followed by `{"t":"agents",…,"agents":[],"queue":[],"spaces":[]}`.

This also adds per-agent space labels to what leaves the host. Pane ids already go out, and they name machines (`mm/w1:p2`). A herdr-core test builds the message from the scrubbed fixture and checks that no `SECRET-` marker reaches it and that every space name is a `space-label-N`.

## Actions: `focus_pane`

`focus_slot` names a position, and positions now move: the queue reorders as agents change state. A tap that lands just after a reorder would focus the wrong agent. So clients that read `agents` select by pane:

```json
{"t":"action","id":421,"name":"focus_pane","target":"w2:p1"}
```

- A FLEET action that takes a `target`. Like a DRIVE action, the target is checked against a fresh snapshot and must be an agent pane, else `target_gone`. Then it calls `W.Focus(target)`, so it works on both backends and on connected machines, which already route focus through the window.
- It is not retried. If the agent closed between frame and tap, the ack says `target_gone` and the tile flashes red as usual.
- `focus_slot`, `focus_attention`, `next_agent` and `prev_agent` stay unchanged for older clients and `tally act`.
- `tally act focus_pane --target … --dry-run` prints the call, as the other actions do.

## The browser pad

The fleet section becomes two sections. The DRIVE and tools sections keep their keys, and the page still fits one screen.

```
 01 up next ───────────────────── 2 waiting · 3 done
 ┌──────────────┐ ┌──────────────┐
 │ tally·2   N  │ │ vibe·1    N  │   amber pulse, wait timer
 │ waiting 5:12 │ │ waiting 0:40 │
 ├──────────────┤ ├──────────────┤
 │ docs·4    G  │ │ tally·5   G  │   green, time since done
 │ done 12m     │ │ done 3m   +1 │
 └──────────────┘ └──────────────┘
 02 agents ─────────────────────────────── 14 · all ▸
  vibe   ■ □ □
  tally  ■ ▣ □ ■ ◧
  docs   □ □ ■ ◧ □ □
 03 drive …
```

- **Up next** shows the first four queue entries as tiles in two rows, the same size as today's tiles, so the top two rows cost no more room than now. The head tile is the largest target and carries the strongest light. More than four shows `+N` on the last tile, and tapping it opens the full roster sheet. An empty queue shows one quiet line ("nothing waiting"), and the roster gets that row.
- **Agents** shows one row per space, a chip per agent lit by `slotGlow`, the focused chip outlined. A row scrolls sideways when a space has more chips than fit. The section shows as many rows as it has room for. `all ▸` opens a full-height sheet (the settings sheet's pattern) with every space and larger chips, for 30+ agents or a short screen. Machine spaces carry their machine name, as the app shows them.
- **Taps** send `focus_pane` with the chip's or tile's pane. Swipes across either section still send `next_agent`/`prev_agent`.
- **The header** keeps showing the focused agent. When the queue isn't empty and the focused agent isn't in it, the detail line reads `next: tally·2 waiting 5:12`, so after approving one agent you can see who's next without looking down.
- **ATTN** is gone from the browser pad: the queue's head tile does its job and also covers done agents. The `focus_attention` action stays for the phones and `tally act`.
- **Subscribe:** the page sends `subscribe` after `hello`.
- **Keyboard:** `0` or Space focuses the queue's head, and `1`–`4` the up-next tiles (decision 2). `[`/`]` are previous/next agent. The `N`/`R`/`t` and DRIVE letters don't change.
- **Lighting:** the queue and roster use `slotGlow` per code, unchanged. New pure functions in `lighting.js` (`queueTile(i, frame, agents, link)`, `chip(i, …)`, `upNextSummary`) get cases in `lighting_test.mjs`. Nothing changes in `render.py`'s rules, since the hardware pad's keys and ATTN don't change (decision 3).
- **An old frame:** a tally without `agents` messages gets a page that falls back to today's six tiles.

## What stays

- **The hardware pad.** Its six keys send herdr's `focus_agent 1..6` over USB HID, so they must follow sidebar order. The v2 frame stays byte-identical. A later firmware change could map its keys to the queue through a host-sent mapping, but that is a separate plan in vibe-macropad.
- **`state` and `slots`.** Kept for the pad's numbering and for older phones. `--slots` keeps its meaning (the v2/v3 slot count).
- **The privacy rule,** apart from the per-agent space labels in decision 1.

## Decisions

1. **Every space's label is sent** (decided). It's the only readable handle tally has without titles, and the focused agent's space name already went out.
2. **`1`–`4` pick the up-next tiles** (decided), replacing `1`–`6` for slots.
3. **ATTN stays blocked-only** (decided), matching `render.py` in every client. The browser pad's queue covers done agents.
4. **The phone client follows the host** (decided). It lives in its own repo and shipped after steps 1 to 5, matching the browser pad's layout and rules.

## Steps

Each step is a PR that leaves everything green.

1. **Host: queue and done-since** (built). `Tracker` keeps done-since. `slots.Queue(snapshot, tracked, now) []int` is a pure function, with table tests for order, ties, unknown times, and agents entering and leaving. `focus_attention` stays as is.
2. **Host: the `agents` message** (built). `slots.AgentsV3` builds it from `State` (which now carries every space's label) and `Tracked`. `remote` sends it after every `state` to subscribed sessions, `seq` included, and after the offline frame. Tests: the spec example as a golden, agents past the slots, the 128-agent cap and `more`, both worst-case sizes, labels cleaned and capped, subscribe and the change check over a real session, and the fixture privacy check. `docs/protocol-v3.md` documents it. The existing herdr-core fixture (eight agents over several spaces) covers the decoder path; a bigger one with a connected machine still needs a live capture to scrub.
3. **Host: `focus_pane`** (built). It's in the FLEET table with target validation, tested against `Recorder`, `CoreRecorder` and a live session, and `tally act focus_pane --target` runs it. The protocol doc's action table lists it.
4. **Browser pad** (built). The up-next and agents sections, the roster sheet, the header's `next:` line and the keyboard changes, with lighting functions and their tests. Checked by eye against a fake socket with 15 agents in four spaces, from 568 to 932 px tall, in light and dark, with `prefers-reduced-motion`. As built, it differs from the sketch above in four ways. The up-next grid stays 2×2 when the queue is short, so nothing moves under a finger. `+N` sits on the fourth tile, which still focuses its own agent, and `all ▸` opens the sheet. There's no old-host fallback, since the page is embedded in the binary that serves it. Below 700 px the roster shows one line. A design critique afterwards (26/40) led to a refinement pass: the roster folds hidden spaces into a line that says what they hold instead of fading them, the header names the agent as `space·n`, ALWAYS needs a 400 ms hold, answers are confirmed in the header, corner hints show real shortcut letters, sheets are proper dialogs, and a live region speaks for screen readers.
5. **Docs and site** (built). `browser-pad.md` (keyboard, layout), the README's browser pad section, keyboard line, agent-states table and screenshot, `site/index.html`'s screenshot and "see" copy, and `tally-macropad.md`'s note that clients beyond the pad aren't limited to six. The screenshot comes from the fake-socket harness at 390×844 @3x, so it shows no real agents or hosts.
6. **The phone client** (built). It sends `subscribe` after auth and draws the browser pad's layout from the `agents` message: up next as a fixed 2×2 grid (with ⌘1–⌘4 on a keyboard, and swipes for next and previous agent), the roster as a row of chips per space with the same fold line, and a full-screen list of every agent with search and state filters with counts. Tiles, chips and rows send `focus_pane` with the pane they showed, and the header names the focused agent with the `next:` line. Its lighting functions port `queueTile` and `chip`, with tests. Unlike the browser pad it keeps an old-host fallback: when a frame comes 4 s or more after its subscribe with no `agents` message, or a list misses more than three frames in a row, it shows the six slots and ATTN as before. The header and drive target name an agent only while it is the frame's `fpane`, so they never name an agent the DRIVE keys wouldn't reach. ALWAYS still sends on a tap; the browser pad's 400 ms hold isn't ported yet. Its tests run in its own CI; the screens haven't been checked by eye on a device yet.

Later, not in this plan: an optional "next" that focuses the queue's new head after an approve or deny resolves the focused agent, and a hardware-pad queue mode.

## Testing notes

- Every write test uses the fake writer or a recorder. Never send keys or focus to live panes.
- Many-agent layouts can't be made safely with scratch `hc` terminals: they report no OSC 7501 status and carry no `herdr.space`, so they aren't agents. Use synthetic snapshots in Go tests, and the new fixture for the decoder path.
