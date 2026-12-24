package remote

import (
	"fmt"
	"testing"

	"github.com/sroberts/tally/internal/daemon"
	"github.com/sroberts/tally/internal/herdr"
)

// crowd is world() with eight more agents in a second space, so slots 7
// and on exist only in the agents message.
func crowd(blocked, done int) *herdr.Snapshot {
	s := world()
	s.Workspaces = append(s.Workspaces, herdr.Workspace{ID: "w2", Label: "tally"})
	for i := range 8 {
		st := "working"
		switch i {
		case blocked:
			st = "blocked"
		case done:
			st = "done"
		}
		s.Agents = append(s.Agents, herdr.Agent{Kind: "claude", PaneID: fmt.Sprintf("w2:p%d", i+1), WorkspaceID: "w2", Status: st})
	}
	return s
}

func TestAgentsComeOnlyAfterSubscribe(t *testing.T) {
	h := start(t, nil)
	h.publish(crowd(6, 7))
	c := h.authed()
	first := h.mustNext(c, "state")

	h.send(c, map[string]any{"t": "subscribe", "agents": true})
	st := h.mustNext(c, "state")
	ag := h.mustNext(c, "agents")
	if ag["seq"] != st["seq"] || st["seq"] != first["seq"] {
		t.Errorf("seq: first %v, state %v, agents %v", first["seq"], st["seq"], ag["seq"])
	}
	if fmt.Sprint(ag["spaces"]) != "[vibe-macro tally]" || len(ag["agents"].([]any)) != 10 || ag["focus"] != 1.0 || ag["more"] != 0.0 {
		t.Errorf("agents = %v", ag)
	}
	// w1:p2 and w2:p7 are blocked, w2:p8 done: blocked ones first.
	q := ag["queue"].([]any)
	if len(q) != 3 || q[2] != 9.0 {
		t.Errorf("queue = %v", q)
	}
	a7 := ag["agents"].([]any)[8].(map[string]any)
	if a7["pane"] != "w2:p7" || a7["s"] != "N" || a7["sp"] != 1.0 || a7["n"] != 7.0 {
		t.Errorf("agent 8 = %v", a7)
	}

	// Subscribing twice changes nothing; an action's ack comes next.
	h.send(c, map[string]any{"t": "subscribe", "agents": true})
	h.send(c, map[string]any{"t": "action", "id": 1, "name": "focus_slot", "slot": 1})
	h.mustNext(c, "ack")
}

func TestAgentsAloneChangingSendsBoth(t *testing.T) {
	// Two agents past the slots swap blocked and done: the state frame's
	// overflow counts don't change, but the agents message does.
	h := start(t, nil)
	h.publish(crowd(6, 7))
	c := h.authed()
	h.mustNext(c, "state")
	h.send(c, map[string]any{"t": "subscribe", "agents": true})
	before := h.mustNext(c, "state")
	h.mustNext(c, "agents")

	h.publish(crowd(7, 6))
	st := h.mustNext(c, "state")
	ag := h.mustNext(c, "agents")
	if st["seq"].(float64) <= before["seq"].(float64) || ag["seq"] != st["seq"] {
		t.Errorf("seq: before %v, state %v, agents %v", before["seq"], st["seq"], ag["seq"])
	}
	if a := ag["agents"].([]any)[9].(map[string]any); a["s"] != "N" {
		t.Errorf("w2:p8 = %v, want blocked", a)
	}
}

func TestOfflineAgentsMessage(t *testing.T) {
	h := start(t, nil)
	c := h.authed()
	h.mustNext(c, "state")
	h.send(c, map[string]any{"t": "subscribe", "agents": true})
	h.mustNext(c, "state")
	h.mustNext(c, "agents")
	h.srv.Publish(daemon.Update{})
	if st := h.mustNext(c, "state"); st["herdr"] != false {
		t.Fatalf("state = %v", st)
	}
	ag := h.mustNext(c, "agents")
	if len(ag["agents"].([]any)) != 0 || len(ag["queue"].([]any)) != 0 || ag["focus"] != nil {
		t.Errorf("offline agents = %v", ag)
	}
}
