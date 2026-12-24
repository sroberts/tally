package slots

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/sroberts/tally/internal/herdr"
)

func TestAgentsV3MatchesTheSpecExample(t *testing.T) {
	s := snap("w1:p2",
		[][]string{{"w1:p1=working", "w1:p2=blocked"}},
		[][]string{{"w2:p1=done", "w2:p3=idle"}})
	s.Workspaces[0].Label = "vibe-macro"
	s.Workspaces[1].Label = "tally"
	s.Tabs[0].Label = "firmware"
	s.Agents[1].Title = "✳ Fix the hold timer" // as with tally serve --titles; the mark is trimmed
	t0 := time.Unix(1000, 0)
	var tr Tracker
	tr.Observe(snap("", [][]string{{"w1:p2=blocked"}}), t0)
	tr.Observe(snap("", [][]string{{"w1:p2=blocked", "w2:p1=done"}}), t0.Add(217*time.Second))
	now := t0.Add(312 * time.Second)
	got := string(Compute(s, DefaultSlots).AgentsV3(1042, tr.Observe(s, now), now).JSON())
	want := `{"t":"agents","v":3,"seq":1042,"spaces":["vibe-macro","tally"],"tabs":["firmware",""],` +
		`"agents":[{"s":"W","pane":"w1:p1","sp":0,"tb":0,"n":1},` +
		`{"s":"N","pane":"w1:p2","sp":0,"tb":0,"n":2,"since":312,"title":"Fix the hold timer"},` +
		`{"s":"G","pane":"w2:p1","sp":1,"tb":1,"n":1,"since":95},{"s":"R","pane":"w2:p3","sp":1,"tb":1,"n":2}],` +
		`"queue":[1,2],"focus":1,"more":0}`
	if got != want {
		t.Errorf("agents\n got %s\nwant %s", got, want)
	}
}

func TestAgentsV3ListsAgentsBeyondTheSlots(t *testing.T) {
	// Nine agents over three spaces, six slots: the message has all nine,
	// focus past the slots still has an index, and the queue reaches them.
	s := snap("c2",
		[][]string{{"a1=working", "a2=idle", "a3=working"}},
		[][]string{{"b1=working", "b2=idle"}},
		[][]string{{"c1=blocked", "c2=done", "c3=working", "c4=blocked"}})
	now := time.Unix(1000, 0)
	tr := Tracked{BlockedSince: map[string]time.Time{"c1": now.Add(-time.Minute), "c4": now.Add(-time.Hour)},
		DoneSince: map[string]time.Time{"c2": now.Add(-time.Second)}}
	m := Compute(s, DefaultSlots).AgentsV3(1, tr, now)
	if len(m.Agents) != 9 || m.More != 0 || len(m.Spaces) != 3 {
		t.Fatalf("message = %s", m.JSON())
	}
	if m.Focus == nil || *m.Focus != 6 {
		t.Errorf("focus = %s, want 6", m.JSON())
	}
	var queue []string
	for _, i := range m.Queue {
		queue = append(queue, m.Agents[i].Pane)
	}
	if fmt.Sprint(queue) != "[c4 c1 c2]" {
		t.Errorf("queue = %v", queue)
	}
	if a := m.Agents[8]; a.Sp != 2 || a.N != 4 || a.Since == nil || *a.Since != 3600 {
		t.Errorf("c4 = %+v", a)
	}
}

func TestAgentsV3WithoutFocusOrAgents(t *testing.T) {
	m := Compute(snap("sh", [][]string{{"p1=idle", "sh"}}), DefaultSlots).AgentsV3(3, Tracked{}, time.Now())
	if m.Focus != nil {
		t.Errorf("focus = %d on a shell", *m.Focus)
	}
	if got := string(Compute(snap(""), DefaultSlots).AgentsV3(4, Tracked{}, time.Now()).JSON()); got !=
		`{"t":"agents","v":3,"seq":4,"spaces":[],"tabs":[],"agents":[],"queue":[],"focus":null,"more":0}` {
		t.Errorf("no agents = %s", got)
	}
	if got := string(OfflineAgentsV3(7).JSON()); got !=
		`{"t":"agents","v":3,"seq":7,"spaces":[],"tabs":[],"agents":[],"queue":[],"focus":null,"more":0}` {
		t.Errorf("offline = %s", got)
	}
}

func TestAgentsV3UntimedAgentsHaveNoSince(t *testing.T) {
	m := Compute(snap("", [][]string{{"p1=blocked", "p2=done"}}), DefaultSlots).AgentsV3(1, Tracked{}, time.Now())
	if m.Agents[0].Since != nil || m.Agents[1].Since != nil || strings.Contains(string(m.JSON()), "since") {
		t.Errorf("message = %s", m.JSON())
	}
}

func TestAgentsV3SpaceNamesAreCappedAndClean(t *testing.T) {
	s := snap("", [][]string{{"p1=idle"}}, [][]string{{"p2=idle"}})
	s.Workspaces[0].Label = "tab\there ünïcode and a very long name that goes on"
	m := Compute(s, DefaultSlots).AgentsV3(1, Tracked{}, time.Now())
	if m.Spaces[0] != "tab here ünïcode and a very long" || m.Spaces[1] != "" {
		t.Errorf("spaces = %q", m.Spaces)
	}
}

// many builds a snapshot of n blocked agents, each in its own space with a
// 32-character label made of label's runes, and every agent timed.
func many(n int, label string) (*herdr.Snapshot, Tracked) {
	var ws [][][]string
	for i := range n {
		ws = append(ws, [][]string{{fmt.Sprintf("mm/w%d:p%d=blocked", 1000+i, 1000+i)}})
	}
	s := snap(fmt.Sprintf("mm/w%d:p%d", 1000+n-1, 1000+n-1), ws...)
	tr := Tracked{BlockedSince: map[string]time.Time{}}
	for i := range s.Workspaces {
		s.Workspaces[i].Label = strings.Repeat(label, 32)
	}
	for _, a := range s.Agents {
		tr.BlockedSince[a.PaneID] = time.Unix(0, 0)
	}
	return s, tr
}

func TestAgentsV3StopsAtTheAgentLimit(t *testing.T) {
	s, tr := many(AgentsMaxV3+12, "a")
	m := Compute(s, DefaultSlots).AgentsV3(4294967295, tr, time.Unix(999999, 0))
	if len(m.Agents) != AgentsMaxV3 || m.More != 12 || len(m.Queue) != AgentsMaxV3 {
		t.Errorf("agents = %d, more = %d, queue = %d", len(m.Agents), m.More, len(m.Queue))
	}
	if m.Focus != nil {
		t.Errorf("focus = %d; the focused agent was left out", *m.Focus)
	}
	if n := len(m.JSON()); n > AgentsBytesV3 {
		t.Errorf("ASCII worst case is %d bytes", n)
	}
}

func TestAgentsV3FitsWithWideSpaceNames(t *testing.T) {
	// 128 spaces of 32 four-byte runes would be over 16 KB of names alone.
	s, tr := many(AgentsMaxV3, "𝄞")
	m := Compute(s, DefaultSlots).AgentsV3(4294967295, tr, time.Unix(999999, 0))
	if n := len(m.JSON()); n > AgentsBytesV3 {
		t.Fatalf("message is %d bytes", n)
	}
	if m.More == 0 || len(m.Agents)+m.More != AgentsMaxV3 {
		t.Errorf("agents = %d, more = %d", len(m.Agents), m.More)
	}
	for _, i := range m.Queue {
		if i >= len(m.Agents) {
			t.Fatalf("queue names agent %d of %d", i, len(m.Agents))
		}
	}
	if len(m.Spaces) != len(m.Agents) {
		t.Errorf("spaces = %d for %d agents, one space each", len(m.Spaces), len(m.Agents))
	}
	var back map[string]any
	if err := json.Unmarshal(m.JSON(), &back); err != nil {
		t.Error(err)
	}
}

func TestAgentsV3NamesTabsAndTitles(t *testing.T) {
	// Two agents share a tab and point at one name; a tab the herdr TUI
	// labels with its own number has none; titles lose control characters
	// and the program's leading mark, and are cut to TitleMaxV3.
	s := snap("", [][]string{{"a1=working", "a2=blocked"}}, [][]string{{"b1=idle"}})
	s.Agents[1].TabID = s.Agents[0].TabID
	s.Tabs[0].Label = "refactor\x1b"
	s.Tabs[1].Label = "1" // the TUI's default label for tab 1
	s.Agents[0].Title = "⠂ queue\ttests"
	s.Agents[2].Title = strings.Repeat("é", 70)
	m := Compute(s, DefaultSlots).AgentsV3(1, Tracked{}, time.Now())
	if fmt.Sprintf("%q", m.Tabs) != `["refactor " ""]` { // control characters become spaces, as in space names
		t.Errorf("tabs = %q", m.Tabs)
	}
	if m.Agents[0].Tb != m.Agents[1].Tb || m.Agents[2].Tb == m.Agents[0].Tb {
		t.Errorf("tb = %d %d %d", m.Agents[0].Tb, m.Agents[1].Tb, m.Agents[2].Tb)
	}
	if got := m.Tabs[m.Agents[2].Tb]; got != "" {
		t.Errorf("numbered TUI tab named %q", got)
	}
	if got := m.Agents[0].Title; got != "queuetests" {
		t.Errorf("title = %q", got)
	}
	if got := []rune(m.Agents[2].Title); len(got) != TitleMaxV3 || got[len(got)-1] != '…' {
		t.Errorf("long title = %q (%d)", string(got), len(got))
	}
	if m.Agents[1].Title != "" || strings.Count(string(m.JSON()), `"title"`) != 2 {
		t.Errorf("untitled agent sends a title: %s", m.JSON())
	}
}
