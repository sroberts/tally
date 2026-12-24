package slots

import (
	"encoding/json"
	"time"

	"github.com/sroberts/tally/internal/herdr"
)

// AgentsMaxV3 is the most agents an agents message lists.
const AgentsMaxV3 = 128

// AgentsBytesV3 bounds an encoded agents message, under the protocol's
// 16 KB message cap with room to spare.
const AgentsBytesV3 = 15 * 1024

// AgentsV3 is the protocol v3 agents message: every agent in sidebar order,
// the names of their spaces, and the up-next queue. tally sends it right
// after each state frame, with the same seq.
type AgentsV3 struct {
	T      string    `json:"t"`
	V      int       `json:"v"`
	Seq    uint32    `json:"seq"`
	Spaces []string  `json:"spaces"`
	Agents []AgentV3 `json:"agents"`
	Queue  []int     `json:"queue"` // indexes into Agents, most urgent first
	Focus  *int      `json:"focus"` // index of the focused agent; nil when none is listed
	More   int       `json:"more"`  // agents left out past the limits
}

// AgentV3 is one agent in an agents message.
type AgentV3 struct {
	S     string `json:"s"`
	Pane  string `json:"pane"`
	Sp    int    `json:"sp"`              // index into Spaces
	N     int    `json:"n"`               // 1-based place in its space
	Since *int   `json:"since,omitempty"` // seconds blocked (N) or since it finished (G)
}

// AgentsV3 builds the agents message with sequence number seq, timing
// agents from tr as of now. Agents past AgentsMaxV3, or past what fits in
// AgentsBytesV3, are left out from the end and counted in More.
func (st State) AgentsV3(seq uint32, tr Tracked, now time.Time) AgentsV3 {
	all := st.agents()
	keep := min(len(all), AgentsMaxV3)
	for {
		m := st.agentsV3(all, keep, seq, tr, now)
		if keep == 0 || len(m.JSON()) <= AgentsBytesV3 {
			return m
		}
		// Drop the overshoot's share of agents, at least one.
		n := len(m.JSON())
		keep = max(0, keep-max(1, (n-AgentsBytesV3)*keep/n))
	}
}

func (st State) agentsV3(all []Slot, keep int, seq uint32, tr Tracked, now time.Time) AgentsV3 {
	m := AgentsV3{T: "agents", V: VersionV3, Seq: seq, Spaces: []string{}, Agents: []AgentV3{}, Queue: []int{},
		More: len(all) - keep}
	space := map[string]int{} // workspace id → index into Spaces
	place := map[string]int{} // workspace id → agents seen in it so far
	for i, a := range all[:keep] {
		ws := a.Agent.WorkspaceID
		sp, ok := space[ws]
		if !ok {
			sp = len(m.Spaces)
			space[ws] = sp
			m.Spaces = append(m.Spaces, spaceText(st.Labels[ws]))
		}
		place[ws]++
		ag := AgentV3{S: a.Code, Pane: a.Agent.PaneID, Sp: sp, N: place[ws]}
		switch a.Code {
		case "N":
			ag.Since = seconds(tr.BlockedSince, a.Agent.PaneID, now)
		case "G":
			ag.Since = seconds(tr.DoneSince, a.Agent.PaneID, now)
		}
		m.Agents = append(m.Agents, ag)
		if st.FPane != nil && a.Agent.PaneID == *st.FPane {
			m.Focus = &i
		}
	}
	agents := make([]herdr.Agent, keep)
	for i, a := range all[:keep] {
		agents[i] = a.Agent
	}
	m.Queue = append(m.Queue, queue(agents, tr, now)...)
	return m
}

// agents lists every agent in sidebar order: the slots, then the overflow.
func (st State) agents() []Slot {
	var all []Slot
	for _, s := range st.Slots {
		if s != nil {
			all = append(all, *s)
		}
	}
	return append(all, st.Overflow...)
}

func seconds(times map[string]time.Time, pane string, now time.Time) *int {
	since, ok := times[pane]
	if !ok {
		return nil
	}
	s := max(0, int(now.Sub(since)/time.Second))
	return &s
}

// OfflineAgentsV3 is the agents message sent while herdr is unreachable.
func OfflineAgentsV3(seq uint32) AgentsV3 {
	return AgentsV3{T: "agents", V: VersionV3, Seq: seq, Spaces: []string{}, Agents: []AgentV3{}, Queue: []int{}}
}

// JSON encodes the message on one line.
func (m AgentsV3) JSON() []byte {
	b, _ := json.Marshal(m) // only plain types: cannot fail
	return b
}
