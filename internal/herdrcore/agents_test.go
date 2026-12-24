package herdrcore

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/sroberts/tally/internal/slots"
)

// The agents message sends every space's name; from the scrubbed fixture,
// those are the space-label-N names and nothing private.
func TestAgentsMessageCarriesOnlySpaceNames(t *testing.T) {
	var lr struct {
		Result struct {
			Terminals []terminal `json:"terminals"`
		} `json:"result"`
	}
	var dr struct {
		Result struct {
			Value layout `json:"value"`
		} `json:"result"`
	}
	if err := json.Unmarshal([]byte(fixture(t, listFixture)), &lr); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(fixture(t, docFixture)), &dr); err != nil {
		t.Fatal(err)
	}
	snap := build(lr.Result.Terminals, dr.Result.Value, nil)
	var tr slots.Tracker
	now := time.Unix(1000, 0)
	m := slots.Compute(snap, slots.DefaultSlots).AgentsV3(1, tr.Observe(snap, now), now)
	out := string(m.JSON())
	if strings.Contains(out, "SECRET") {
		t.Errorf("a private string reached the agents message:\n%s", out)
	}
	if len(m.Agents) != len(snap.Agents) || len(m.Spaces) == 0 {
		t.Fatalf("message = %s", out)
	}
	for _, sp := range m.Spaces {
		if !strings.HasPrefix(sp, "space-label-") {
			t.Errorf("space %q is not a fixture space name", sp)
		}
	}
}
