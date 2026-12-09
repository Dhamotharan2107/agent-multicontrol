# Managed MCP servers

The manager owns a source file and explicitly recorded generated `MCP-SERVERS-v1.json`. A matching directory name does not establish ownership. Support files, other installations and configured roots are never recursively deleted. Deletion is permanent. There is no trash, backup, snapshot, undo or content history in this service.

## Identity and destinations

`server/src/mcp-servers.js` is the shared lifecycle service for the HTTP routes, startup redistribution and generated manifest files. Its queue serializes these callers within one manager process, including their reads and revision checks. Do not run two managers against the same source/state roots.

The installation ID retains the previous mapping: strip the last extension, lowercase, normalize punctuation/whitespace to `-`, trim edge hyphens, truncate to 40 characters. Invalid/path-like filenames and empty IDs are rejected. Distinct sources that collide after case, extension, normalization or truncation are rejected before either source or installation bytes change. The global `slugify` function is unchanged.

Distribution is still enabled only by `SPACE_ID` or `AM_DISTRIBUTE_MCP_SERVERS=1`. The destinations remain ordinary per-CLI config directories under the user's home. There are no new destinations.

The source, state and target roots are canonicalized; configured root aliases are supported and duplicate destinations are coalesced. Overlapping ownership roots are refused. Managed entries, including dangling symlinks and temporary entries, must not redirect through symlinks. Replacing an already resolved root with a redirect is also refused. These checks prevent accidental redirection; they do not isolate files against arbitrary hostile same-user filesystem races.

## Ownership and existing installations

The version 1 manifest is stored at `DATA_DIR/state/mcp-servers/mcp-servers-v1.json`. It binds the canonical source root and each source filename to its installation ID, a unique creation identity, current source digest, exact target roots/files, and generated-file digests. It records which skill directories the operation creates; adopted directories are never owned. Recorded paths are checked against current configured roots and reconstructed expected filenames before use. A changed source root, unknown manifest version, corrupt/unreadable manifest or invalid path disables mutations. An unwritable manifest cannot authorize a new operation.

On first startup without a manifest, a unique valid source may be adopted. An existing destination is adopted **only** when its config is byte-identical to the rendering of that source. Only that file is adopted, never its directory or support files. Missing destinations can be installed. A modified destination or ambiguous source makes the whole skill conflict before writes. Other skills continue independently, and the server reports degraded distribution without stopping its other functions.

### Generated servers are read-only

The manager may generate MCP server configs from its own inputs. However, MCP servers are not generated from the Space configuration in the same way as skills; they are user-defined. Generated content is always authoritative, and the retry rules for hand-authored saves apply.

## HTTP mutation contract

All calls still require the usual operation origin (`?from=…`, or the existing operator header used by the web client). Origin attribution is not authentication.

| Call | Contract |
| --- | --- |
| `GET /api/mcp-servers` | Lists server names and pending operations, including records whose source is missing. |
| `GET /api/mcp-servers/:name` | Returns content, an opaque `revision`, ownership/pending state, `readOnly` for generated skills (with the explanation in `problem`), and exact managed installation paths with their current presence. |
| `POST /api/mcp-servers/:name` | Create only, with a JSON body. Existing source or installation-ID collisions return 409. A generated name returns 403. |
| `PUT /api/mcp-servers/:name` | Explicit save, with a JSON body and `If-Match` set to the exact returned `revision`. Missing tags return 428; stale tags return 409. A generated skill returns 403 regardless of the tag. |
| `DELETE /api/mcp-servers/:name` | Permanent removal of the recorded files, with the same required `If-Match` revision. No record returns 404 and removes nothing. A generated skill returns 403. |

Revisions include current source content, ownership/operation metadata, observed installation contents and the configured target set. A stale tab or changed confirmation cannot overwrite/delete the new state. A newly created skill has a new identity even when it reuses a deleted filename and identical content. Current revision tags do not override detected external changes to an owned installation. Repeated already-completed deletions return the same documented 404/no-mutation outcome.

## Atomic publication, partial outcomes and retries

Before changing content, the service atomically publishes an operation record containing the intended source/target hashes and the exact target set. No historical content is stored. Source and replacements are written to exclusive operation-owned temporary files, flushed, checked, and renamed into place. A failed replacement preserves the preceding file. New files are checked for absence immediately before rename; the manager queue prevents concurrent create calls from passing that check for the same name. Publication does not require hard-link support on bucket-backed roots.

Cleanup never removes a pre-existing or substituted temporary path.

Multi-target distribution is not a filesystem transaction. HTTP 207 results carry `ok: false`, separate `source` and `manifest` outcomes, per-target `installed`/`removed`/`absent`/`failed`/`not-attempted` outcomes, and the current skill snapshot where available. A failed manifest commit is distinguished from successful content publication. A persisted intent lets the service recognize either the previous or intended hashes after interruption, without claiming ownership of differently modified files.

Retry an incomplete create/save by GET followed by PUT with the same intended content and current revision. A create whose source write failed may have a pending ownership record and no source yet. POST remains create-only; it cannot silently turn that pending create into an overwrite. Startup can resume a pending save only when its intended source content is available. It leaves a missing source or different content alone. Incomplete operations never add destinations on retry; newly configured destinations wait for a subsequent ordinary save or startup redistribution after the operation finishes.

Deletion persists its intent **before** unlinking targets and removes the source **last**, only after every recorded target file is absent. Empty directories may be removed only if the manager created them; a failed optional directory cleanup is returned as `directoryError`, and the directory is retained. Extra files always remain. A target-file failure retains the source and pending record.

Startup never republishes a pending deletion and does not automatically finish it. GET followed by DELETE retries only the originally recorded targets, checking their contents again; an external replacement is a conflict. Even if source removal succeeded but the final manifest commit failed, the pending record is sufficient to finish that same deletion after restart.

## CLI config files written on save

When an MCP server is saved, its configuration is written to each installed CLI's MCP config file. The following CLIs are supported:

| CLI | Config file | Format |
| --- | --- | --- |
| **Claude Code** | `~/.claude/mcp.json` | `{"mcpServers": {"server-name": {"type": "streamable-http", "url": "..."}}}` |
| **opencode** | `~/.opencode/mcp-config.json` | `{"mcpServers": {"server-name": {"type": "command", "command": "...", "args": ["..."]}}}` |
| **Gemini CLI** | `~/.gemini/config.json` | `{"mcpServers": {"server-name": {"type": "streamable-http", "url": "..."}}}` |
| **Codex** | `~/.codex/mcp-config.json` | `{"mcpServers": {"server-name": {"type": "command", "command": "...", "args": ["..."]}}}` |
| **Kilo CLI** | `~/.config/kilo/kilo.jsonc` (or `$XDG_CONFIG_HOME/kilo/kilo.jsonc`) | `{"mcp": {"server-name": {"type": "remote", "url": "..."}}}` (local servers use `{"type": "local", "command": ["..."]}`) |

API keys and other sensitive values **must be stored in environment variables**, never in the MCP config files. The config files contain only the server connection details (URL or command+args). Environment variables such as `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` are expected to be set by the user's environment or CLI.

## Verification

The discovered suites are `server/test/mcp-servers.test.mjs`, `server/test/mcp-servers-api.test.mjs` and `web/test/mcp-servers.browser.test.mjs`.

Run focused discovery with `npm test --prefix server -- mcp-servers` and `npm test --prefix web -- mcp-servers`, and the full suites with `npm test` in each package. `npm run build --prefix web` includes the production typecheck.

`node scripts/mutation-check-skills.mjs` and `node scripts/mutation-check-skills-ui.mjs` deliberately remove the important guards in disposable code copies and require regression failures. Set `AM_MCP_SERVERS_SCREENSHOTS` to a disposable output folder when running the browser suite to capture its conflict, confirmation and partial-deletion states.