package slots

import (
	"slices"
	"time"

	"github.com/sroberts/tally/internal/herdr"
)

// Queue lists the agents waiting on a person, most urgent first, as indexes
// into s.Agents. Blocked agents come first, the one blocked longest at the
// head; then done, unseen agents, the one that finished longest ago first.
// Working and idle agents are not in it. An agent tr has no time for counts
// as having entered its state at now, and ties keep sidebar order.
func Queue(s *herdr.Snapshot, tr Tracked, now time.Time) []int {
	return queue(s.Agents, tr, now)
}

func queue(agents []herdr.Agent, tr Tracked, now time.Time) []int {
	type entry struct {
		i    int
		rank int
		at   time.Time
	}
	var q []entry
	for i, a := range agents {
		var times map[string]time.Time
		var rank int
		switch a.Status {
		case "blocked":
			times, rank = tr.BlockedSince, 0
		case "done":
			times, rank = tr.DoneSince, 1
		default:
			continue
		}
		at, ok := times[a.PaneID]
		if !ok {
			at = now
		}
		q = append(q, entry{i, rank, at})
	}
	slices.SortStableFunc(q, func(a, b entry) int {
		if a.rank != b.rank {
			return a.rank - b.rank
		}
		return a.at.Compare(b.at)
	})
	out := make([]int, len(q))
	for k, e := range q {
		out[k] = e.i
	}
	return out
}
