# Knowledge Management MCP Server — Design Spec

**Date:** 2026-05-21
**Status:** Approved
**Scope:** Transform foam-notes-mcp from read-only/search-only to a full knowledge management MCP server

## Problems

1. **Tool discoverability**: Agents connected to this MCP server default to generic filesystem tools (grep, find, glob) instead of using the MCP tools. Current tool descriptions are too technical and don't communicate that these tools are the preferred interface to the user's personal knowledge base.

2. **Read-only limitation**: Agents without direct filesystem access cannot create, modify, delete, or move notes. The server needs write capabilities to become a complete knowledge management interface.

## Design Decisions

- **No breaking changes** to existing tool names or schemas
- **Minimal enforcement** on writes: only path safety (inside vault root, `.md` extension). No auto-generated metadata.
- **Auto-update wikilinks** on move/rename (no dry-run, no confirmation step)
- **New `src/write/` layer** parallel to existing feature layers
- **"Personal knowledge base" framing** in all descriptions (not "vault" jargon)

---

## Part 1: Tool Description Rewrite

All 16 existing tools get rewritten descriptions following these principles:

1. Lead with domain context: "Search/Read/Query the user's personal knowledge base..."
2. Explicitly signal preference over filesystem tools: "Use this instead of grep/find/reading .md files directly"
3. Describe unique value over raw filesystem access
4. Use "knowledge base" / "notes" language, not "vault"

### Rewritten Descriptions

#### Keyword Layer

| Tool                   | Description                                                                                                                                                                                                                                                     |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_notes`         | Search the user's personal knowledge base by keyword or text pattern. Use this instead of grep/find when looking for information in the user's notes. Returns file path, line number, and surrounding context for each match.                                   |
| `find_by_frontmatter`  | Find notes in the user's knowledge base by their metadata properties. Filters on YAML frontmatter fields using equals, contains, or exists operators. Use this to locate notes by status, category, type, or any custom metadata field.                         |
| `find_unchecked_tasks` | List all open tasks (unchecked `- [ ]` items) across the user's knowledge base. Optionally scope by folder path or filter by heading context. Use this to find outstanding action items and TODOs in the user's notes.                                          |
| `resolve_wikilink`     | Resolve a wikilink name to its full path in the knowledge base. Converts bare names like 'my-note' or 'folder/my-note' to the canonical file path. Call this first when you have a note name but need the full path for other tools.                            |
| `get_note`             | Retrieve a note from the user's knowledge base with parsed metadata (frontmatter, tags, wikilinks, tasks) and optionally the full body. Use this instead of reading .md files directly — it provides structured access to the note's content and relationships. |
| `get_vault_stats`      | Get aggregate statistics about the user's knowledge base: total notes, tag distribution, open/closed tasks, wikilink health (including broken links), and map-of-content count.                                                                                 |

#### Graph Layer

| Tool             | Description                                                                                                                                                                                                                             |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_backlinks` | List every note that links to a given note in the user's knowledge base. Shows which notes reference the target, with source path, line number, and context. Use this to understand how a note connects to the broader knowledge graph. |
| `neighbors`      | Find notes connected to a given note within 1-3 hops in any direction. Reveals the local neighborhood of a note in the knowledge graph — useful for finding related topics and understanding context clusters.                          |
| `shortest_path`  | Find the shortest link path between two notes in the knowledge base. Shows how two topics connect through intermediate notes. Returns the path and hop count, or null if no connection exists.                                          |
| `orphans`        | List notes in the knowledge base that have no connections — no inbound or outbound wikilinks. These are isolated notes that may need to be linked into the knowledge graph.                                                             |
| `placeholders`   | List broken wikilinks in the knowledge base — references to notes that don't exist yet. Shows which notes contain these broken links. Useful for finding gaps in the knowledge graph.                                                   |
| `central_notes`  | Rank notes by their importance in the knowledge graph using PageRank or connection count. Identifies the most interconnected and referenced notes — the hubs of the user's knowledge base.                                              |

#### Semantic Layer

| Tool              | Description                                                                                                                                                                                                                                                          |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `semantic_search` | Search the user's knowledge base by meaning, not just keywords. Finds conceptually similar notes even when they use different words. Use this for open-ended questions or when keyword search returns too few/many results. Requires the semantic index to be built. |
| `build_index`     | Build or refresh the semantic search index for the knowledge base. Incrementally processes only changed notes by default. Run this before using semantic_search if the index is stale or hasn't been built yet.                                                      |
| `index_status`    | Check whether the semantic search index is built and up to date. Reports note/chunk counts, last build time, and whether any notes have changed since the last indexing.                                                                                             |

#### Hybrid Layer

| Tool            | Description                                                                                                                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hybrid_search` | The most powerful search across the user's knowledge base — combines semantic understanding, keyword matching, and knowledge graph signals to find the most relevant notes. Use this as your default search when you want the best results. |

---

## Part 2: Write Tools

### New Tools (6)

#### `create_note`

**Description:** Create a new note in the user's knowledge base. Provide the path (relative to knowledge base root, ending in .md) and markdown content. Creates parent folders if needed. Use this instead of writing files directly — it ensures the note is tracked in the knowledge graph.

**Input schema:**

```
path: string (required) — Vault-relative path ending in .md
content: string (required) — Full markdown content (may include frontmatter)
```

**Behavior:**

- Fails if file already exists (use `edit_note` for updates)
- Creates intermediate directories as needed
- Path must end in `.md` and pass `isInsideVaultAsync` check
- Returns: `{ created: true, path: string }`

---

#### `edit_note`

**Description:** Replace the content of an existing note in the user's knowledge base. Provide the full new content — this overwrites the entire note. Use this instead of editing .md files directly to ensure knowledge graph consistency.

**Input schema:**

```
path: string (required) — Vault-relative path ending in .md
content: string (required) — Complete new markdown content
```

**Behavior:**

- Fails if file does not exist (use `create_note` for new files)
- Overwrites entire file content
- Watcher triggers graph/semantic refresh automatically
- Returns: `{ updated: true, path: string }`

---

#### `delete_note`

**Description:** Remove a note from the user's knowledge base. Returns a list of other notes whose wikilinks now point to a non-existent target (broken links created by the deletion). Use this instead of deleting files directly.

**Input schema:**

```
path: string (required) — Vault-relative path ending in .md
```

**Behavior:**

- Fails if file does not exist
- Removes the file from disk
- Queries graph for inbound links BEFORE deletion
- Returns: `{ deleted: true, path: string, brokenLinks: { source: string, line: number }[] }`
- Does NOT rewrite the broken links — reports them for agent to decide

---

#### `move_note`

**Description:** Move or rename a note in the user's knowledge base. Automatically updates all wikilinks across other notes that reference it, maintaining link integrity. Use this instead of filesystem move — it preserves knowledge graph connections.

**Input schema:**

```
oldPath: string (required) — Current vault-relative path
newPath: string (required) — Desired vault-relative path (ending in .md)
```

**Behavior:**

1. Validate both paths (inside vault, `.md` extension)
2. Fail if `oldPath` doesn't exist or `newPath` already exists
3. Create target directories if needed
4. Move the file
5. Query graph for all inbound wikilinks to old path
6. For each source note: rewrite wikilinks to use minimal path that resolves to new location
7. Update links in the moved note itself if it has relative references affected by the path change
8. Returns: `{ moved: true, oldPath, newPath, linksUpdated: { file: string, count: number }[] }`

**Link rewrite algorithm (in `link-updater.ts`):**

- Determine minimal target form that resolves to `newPath` under the resolution ladder (prefer bare basename if unambiguous, use path-prefix if needed)
- Preserve wikilink aliases: `[[old|alias]]` → `[[new|alias]]`
- Preserve heading anchors: `[[old#heading]]` → `[[new#heading]]`
- Handle self-links in the moved note

---

#### `update_frontmatter`

**Description:** Update the YAML metadata of a note without changing its body content. Deep-merges new fields with existing frontmatter by default, or replaces entirely with merge:false. Use this to update tags, status, dates, or any metadata property.

**Input schema:**

```
path: string (required) — Vault-relative path ending in .md
data: object (required) — Frontmatter fields to set
merge: boolean (optional, default: true) — Deep-merge with existing or replace entirely
```

**Behavior:**

- Parses existing frontmatter via `gray-matter`
- If `merge: true`: deep-merges `data` into existing frontmatter
- If `merge: false`: replaces frontmatter entirely with `data`
- Serializes frontmatter back to YAML and writes file (body unchanged)
- Returns: `{ updated: true, path: string, frontmatter: object }`

---

#### `append_to_note`

**Description:** Append content to the end of an existing note. Useful for adding entries to daily logs, inboxes, or running lists without needing to read and rewrite the full note.

**Input schema:**

```
path: string (required) — Vault-relative path ending in .md
content: string (required) — Content to append (prepended with a newline)
```

**Behavior:**

- Fails if file does not exist
- Appends `\n` + content to end of file
- Returns: `{ appended: true, path: string }`

---

## Part 3: Architecture

### New Files

```
src/write/
├── tools.ts          # Tool handlers, input types, zod schemas
└── link-updater.ts   # Wikilink rewrite logic for move_note
```

### Layer Dependency Rules

```
write/ MAY import from:
  - parse/ (frontmatter parsing, wikilink extraction)
  - resolver (wikilink resolution for link rewrites)
  - path-util (isInsideVaultAsync, isInsideVault)
  - config (vault path)
  - errors (ToolValidationError)
  - graph/ (backlink queries for move_note, delete_note)

write/ MUST NOT import from:
  - keyword/
  - semantic/
  - hybrid/
  - tools/
  - server.ts
```

### Write Boundary Expansion

`scripts/check-write-boundary.sh` allowlist:

```bash
ALLOWED=(
  "src/cache.ts"
  "src/semantic/store.ts"
  "src/write/tools.ts"
  "src/write/link-updater.ts"
)
```

### ToolContext Extension

```typescript
export interface ToolContext {
  readonly keyword: KeywordToolContext;
  readonly graph: GraphToolContext;
  readonly semantic: SemanticToolContext;
  readonly hybrid: HybridToolContext;
  readonly write: WriteToolContext; // NEW
}

export interface WriteToolContext {
  readonly vaultPath: string;
  readonly graph: DirectedGraph; // For backlink lookups
  readonly resolveWikilink: (target: string, allPaths: string[]) => ResolveResult;
}
```

### Graph/Semantic Consistency

No special coordination needed. The existing chokidar watcher already:

- Monitors the vault for add/change/unlink events
- Triggers incremental graph rebuild (node add/remove/update, edge recalculation)
- Triggers incremental semantic re-indexing (content-hash comparison, re-embed changed chunks)
- Has 200ms debounce that absorbs rapid multi-file writes from `move_note`

### Safety Invariants

1. All user-supplied paths validated via `isInsideVaultAsync` (realpath-safe, symlink-escape resistant)
2. Write tools fail loudly on path-escape attempts (throw `ToolValidationError`)
3. `create_note` refuses to overwrite existing files
4. `edit_note` / `delete_note` / `move_note` refuse to operate on non-existent files
5. No recursive delete or wildcard operations — single-file only
6. `move_note` link updates are best-effort: if a source file can't be written (permissions), the move still succeeds and the failure is reported in the response

---

## Part 4: Integration Changes

### `src/tools/index.ts`

- Add `TOOL_METADATA` entries for all 6 write tools
- Add `TOOL_ZOD_SHAPES` entries for all 6 write tools
- Add `TOOL_HANDLERS` entries dispatching to `ctx.write`
- Update all 16 existing `TOOL_METADATA` descriptions

### `src/server.ts`

- Import write tool context builder
- Build `WriteToolContext` at startup (after graph is built)
- Pass write context into the unified `ToolContext`

### `scripts/check-write-boundary.sh`

- Expand `ALLOWED` array to include write layer files

### Dependency cruiser config

- Add `write/` layer rules matching the dependency spec above

### Tests

- Unit tests for each write tool (happy path + error cases)
- Integration test for `move_note` link rewriting (multi-file scenario)
- Write-boundary script continues to pass (new files in allowlist)
- Wire-schema test extended for new tools (no `$ref`/`$defs` invariant)

---

## Versioning

This is a feature addition with no breaking changes to existing tool names or schemas. Description rewrites are non-breaking (descriptions are informational, not contractual). Bump minor version: `0.1.x` → `0.2.0`.

## Out of Scope

- Template-based note creation (future enhancement)
- Batch/bulk operations across multiple notes
- Undo/history for write operations
- Conflict resolution for concurrent edits
- Auto-generated frontmatter on create
- Toggleable read-only mode (env var to disable writes)
