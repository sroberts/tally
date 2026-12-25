package herdrcore

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/sroberts/tally/internal/slots"
)

// The agents message sends every space's and tab's name; from the scrubbed
// fixture, those are the space-label-N and tab-label-N names and nothing
// private. Without --titles it carries no title.
func TestAgentsMessageCarriesOnlySpaceAndTabNames(t *testing.T) {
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
	for _, tb := range m.Tabs {
		if !strings.HasPrefix(tb, "tab-label-") {
			t.Errorf("tab %q is not a fixture tab name", tb)
		}
	}
	if len(m.Tabs) == 0 || strings.Contains(out, `"title"`) {
		t.Errorf("message = %s", out)
	}
}
