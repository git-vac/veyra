CREATE TABLE workspaces (
  workspace_id TEXT PRIMARY KEY
) STRICT;

CREATE TABLE workspace_members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  bearer_token TEXT NOT NULL,
  PRIMARY KEY (workspace_id, bearer_token)
) STRICT;

CREATE TABLE board_items (
  item_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
  status TEXT NOT NULL CHECK (status IN ('open', 'done'))
) STRICT;
