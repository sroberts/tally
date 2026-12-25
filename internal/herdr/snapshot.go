package herdr

// Snapshot is the part of herdr's session.snapshot that Tally keeps: ids,
// order, focus, agent status, and the names of spaces and tabs (for the
// pad's OLED and the clients' agent lists). The structs declare no other
// fields, so pane titles, cwds, tokens and agent sessions are dropped while
// decoding and never reach memory or logs. The one exception is an agent's
// Title, which no decoder fills: a reader fills it only when asked to
// (tally serve --titles).
type Snapshot struct {
	FocusedPaneID *string     `json:"focused_pane_id"`
	Workspaces    []Workspace `json:"workspaces"`
	Tabs          []Tab       `json:"tabs"`
	Agents        []Agent     `json:"agents"` // in Agent sidebar order
}

// Workspace is one herdr workspace (a Space in the sidebar).
type Workspace struct {
	ID     string `json:"workspace_id"`
	Number int    `json:"number"`
	Label  string `json:"label"` // the space's name in herdr's sidebar
}

// Tab is one tab within a workspace.
type Tab struct {
	ID          string `json:"tab_id"`
	WorkspaceID string `json:"workspace_id"`
	Number      int    `json:"number"`
	Label       string `json:"label"` // the tab's name in the sidebar; "" when unnamed
}

// Agent is herdr's record for a pane that hosts a coding agent.
type Agent struct {
	Kind        string `json:"agent"` // claude, codex, ...
	PaneID      string `json:"pane_id"`
	TabID       string `json:"tab_id"`
	WorkspaceID string `json:"workspace_id"`
	Status      string `json:"agent_status"` // idle, working, blocked, done, unknown
	// Title is the agent's session title, filled only by a reader asked
	// for titles; never decoded, so it stays "" otherwise.
	Title string `json:"-"`
}
