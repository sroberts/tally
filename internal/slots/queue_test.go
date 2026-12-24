package slots

import (
	"reflect"
	"testing"
	"time"
)

func TestQueue(t *testing.T) {
	t0 := time.Unix(1000, 0)
	at := func(sec int) time.Time { return t0.Add(time.Duration(sec) * time.Second) }
	now := at(600)
	tests := []struct {
		name  string
		panes [][]string
		tr    Tracked
		want  []string
	}{
		{"empty", nil, Tracked{}, nil},
		{"working and idle never wait", [][]string{{"p1=working", "p2=idle", "p3=unknown"}}, Tracked{}, nil},
		{"blocked before done, whatever the times",
			[][]string{{"p1=done", "p2=blocked"}},
			Tracked{BlockedSince: map[string]time.Time{"p2": at(500)}, DoneSince: map[string]time.Time{"p1": at(0)}},
			[]string{"p2", "p1"}},
		{"longest blocked first",
			[][]string{{"p1=blocked", "p2=blocked", "p3=blocked"}},
			Tracked{BlockedSince: map[string]time.Time{"p1": at(300), "p2": at(100), "p3": at(200)}},
			[]string{"p2", "p3", "p1"}},
		{"longest done first",
			[][]string{{"p1=done", "p2=done"}},
			Tracked{DoneSince: map[string]time.Time{"p1": at(400), "p2": at(50)}},
			[]string{"p2", "p1"}},
		{"ties keep sidebar order",
			[][]string{{"p3=blocked", "p1=blocked", "p2=blocked"}},
			Tracked{BlockedSince: map[string]time.Time{"p3": at(100), "p1": at(100), "p2": at(100)}},
			[]string{"p3", "p1", "p2"}},
		{"untimed agents count as just now",
			[][]string{{"p1=blocked", "p2=blocked", "p3=done", "p4=done"}},
			Tracked{BlockedSince: map[string]time.Time{"p2": at(100)}, DoneSince: map[string]time.Time{"p4": at(700)}},
			[]string{"p2", "p1", "p3", "p4"}},
		{"many agents across spaces",
			[][]string{{"a1=working", "a2=done", "a3=idle"}, {"b1=blocked", "b2=working"}, {"c1=done", "c2=blocked"}},
			Tracked{
				BlockedSince: map[string]time.Time{"b1": at(200), "c2": at(10)},
				DoneSince:    map[string]time.Time{"a2": at(300), "c1": at(90)},
			},
			[]string{"c2", "b1", "c1", "a2"}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var ws [][][]string
			for _, tab := range tc.panes {
				ws = append(ws, [][]string{tab})
			}
			s := snap("", ws...)
			var got []string
			for _, i := range Queue(s, tc.tr, now) {
				got = append(got, s.Agents[i].PaneID)
			}
			if !reflect.DeepEqual(got, tc.want) {
				t.Errorf("queue = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestQueueFollowsTheTracker(t *testing.T) {
	// Agents enter the queue as they block or finish and leave when they
	// move on, with times from the Tracker across snapshots.
	var tr Tracker
	t0 := time.Unix(1000, 0)
	step := func(sec int, panes ...string) []string {
		s := snap("", [][]string{panes})
		now := t0.Add(time.Duration(sec) * time.Second)
		var got []string
		for _, i := range Queue(s, tr.Observe(s, now), now) {
			got = append(got, s.Agents[i].PaneID)
		}
		return got
	}
	for _, c := range []struct {
		got, want []string
	}{
		{step(0, "p1=working", "p2=working", "p3=working"), nil},
		{step(10, "p1=done", "p2=working", "p3=working"), []string{"p1"}},
		{step(20, "p1=done", "p2=working", "p3=blocked"), []string{"p3", "p1"}},
		{step(30, "p1=done", "p2=blocked", "p3=blocked"), []string{"p3", "p2", "p1"}},
		{step(40, "p1=done", "p2=blocked", "p3=working"), []string{"p2", "p1"}}, // p3 approved
		{step(50, "p1=idle", "p2=blocked", "p3=working"), []string{"p2"}},       // p1 looked at
	} {
		if !reflect.DeepEqual(c.got, c.want) {
			t.Errorf("queue = %v, want %v", c.got, c.want)
		}
	}
}
