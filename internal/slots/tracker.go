package slots

import (
	"time"

	"github.com/sroberts/tally/internal/herdr"
)

// Tracker remembers what one snapshot can't say: when each agent became
// blocked or done, and which pane had focus before the current one. Only
// the daemon's actor calls Observe.
type Tracker struct {
	blocked map[string]time.Time
	done    map[string]time.Time
	focus   string
	last    string
}

// Tracked is an immutable view of a Tracker after one snapshot.
type Tracked struct {
	BlockedSince map[string]time.Time // pane id → when tally first saw it blocked
	DoneSince    map[string]time.Time // pane id → when tally first saw it done and unseen
	LastPane     string               // the previously focused pane; "" when none
}

// Observe folds in one snapshot taken at now. An agent's blocked (or done)
// time starts on the first snapshot that shows it in that state and ends
// when it leaves that state or closes.
func (t *Tracker) Observe(s *herdr.Snapshot, now time.Time) Tracked {
	t.blocked = since(t.blocked, s, "blocked", now)
	t.done = since(t.done, s, "done", now)

	if s.FocusedPaneID != nil && *s.FocusedPaneID != t.focus {
		if t.focus != "" {
			t.last = t.focus
		}
		t.focus = *s.FocusedPaneID
	}

	return Tracked{BlockedSince: clone(t.blocked), DoneSince: clone(t.done), LastPane: t.last}
}

// since carries forward the start time of every agent still in status and
// starts the clock for those that just entered it.
func since(prev map[string]time.Time, s *herdr.Snapshot, status string, now time.Time) map[string]time.Time {
	next := make(map[string]time.Time)
	for _, a := range s.Agents {
		if a.Status != status {
			continue
		}
		if at, ok := prev[a.PaneID]; ok {
			next[a.PaneID] = at
		} else {
			next[a.PaneID] = now
		}
	}
	return next
}

func clone(m map[string]time.Time) map[string]time.Time {
	out := make(map[string]time.Time, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}
