# Tools

This document is the per-tool contract reference for foam-notes-mcp.
The server exposes **25 tools** and **1 resource** over MCP stdio:
six keyword tools, six graph tools, three semantic tools, one hybrid
tool, and nine write tools.

- User intro: see [README.md](../README.md).
- Architecture: see [ARCHITECTURE.md](./ARCHITECTURE.md).
- Configuration: see [CONFIG.md](./CONFIG.md).

All examples use the default fixture vault shipped at
`tests/fixtures/vault/` for reproducibility. Adapt paths to your own
vault. Throughout this document, `<vault>` stands for the absolute path
configured via the `$FOAM_VAULT_PATH` environment variable (or the
default vault path passed at boot). The server always returns **absolute**
paths, never vault-relative ones.

JSON-RPC framing follows MCP:

- `tools/call` dispatches with `{ "name": <tool>, "arguments": <object> }`.
- `resources/read` dispatches with `{ "uri": <string> }`.
- Every successful tool response has the shape
  `result.content = [{ "type": "text", "text": <stringified JSON> }]`.
  The `text` field is produced by `JSON.stringify(result, null, 2)` in
  `src/server.ts`.

**Error responses** follow MCP SDK conventions: any handler throw is
flattened into `{ isError: true, content: [{ type: "text", text: <message> }] }`
(per amended PLAN Decision #22). Handlers signal caller-correctable
invalid input by throwing `ToolValidationError` (see
[ARCHITECTURE.md#error-handling](./ARCHITECTURE.md#error-handling)); the
`foam://graph` resource additionally throws `GraphResourceTooLargeError`,
which the server maps to `McpError(InvalidRequest, …)`.

## Table of contents

- [Keyword tools](#keyword-tools)
  - [search_notes](#search_notes)
  - [find_by_frontmatter](#find_by_frontmatter)
  - [find_unchecked_tasks](#find_unchecked_tasks)
  - [resolve_wikilink](#resolve_wikilink)
  - [get_note](#get_note)
  - [get_vault_stats](#get_vault_stats)
- [Graph tools](#graph-tools)
  - [list_backlinks](#list_backlinks)
  - [neighbors](#neighbors)
  - [shortest_path](#shortest_path)
  - [orphans](#orphans)
  - [placeholders](#placeholders)
  - [central_notes](#central_notes)
- [Semantic tools](#semantic-tools)
  - [semantic_search](#semantic_search)
  - [build_index](#build_index)
  - [index_status](#index_status)
- [Hybrid tool](#hybrid-tool)
  - [hybrid_search](#hybrid_search)
- [Write tools](#write-tools)
  - [create_note](#create_note)
  - [edit_note](#edit_note)
  - [edit_note_section](#edit_note_section)
  - [delete_note](#delete_note)
  - [move_note](#move_note)
  - [move_folder](#move_folder)
  - [delete_folder](#delete_folder)
  - [update_frontmatter](#update_frontmatter)
  - [append_to_note](#append_to_note)
- [Resources](#resources)
  - [foam://graph](#foamgraph)
- [Error responses](#error-responses)

---

## Keyword tools

### search_notes

> Full-text search across the vault using ripgrep. Returns path, line, column, matched line, and optional surrounding context.

**Input:**

| Field          | Type        | Required | Default | Notes                              |
| -------------- | ----------- | -------- | ------- | ---------------------------------- |
| `query`        | string      | yes      | —       | non-empty                          |
| `limit`        | integer ≥ 0 | no       | `0`     | `0` = no limit                     |
| `contextLines` | integer ≥ 0 | no       | `0`     | lines of context around each match |

**Output:** `Array<SearchResult>` where

```ts
interface SearchResult {
  path: string; // absolute path
  line: number; // 1-indexed
  column: number; // 1-indexed
  match: string; // full matching line
  context?: { before: string[]; after: string[] };
}
```

**Request (fully-framed):**

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "search_notes",
    "arguments": { "query": "Project X", "limit": 5 }
  }
}
```

**Response (fully-framed — canonical wrapping):**

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "[\n  {\n    \"path\": \"<vault>/01-Projects/project-x.md\",\n    \"line\": 4,\n    \"column\": 1,\n    \"match\": \"# Project X\"\n  }\n]"
      }
    ]
  }
}
```

Subsequent examples in this document show the **decoded JSON** under an
"unwrapped" subheading to save reader time. The MCP wrapping shown above
applies to every tool response.

---

### find_by_frontmatter

> Find notes whose YAML frontmatter matches a key/value criterion. Supports `equals`, `contains`, and `exists` operators.

**Input:**

| Field      | Type                                 | Required | Default                                 | Notes                             |
| ---------- | ------------------------------------ | -------- | --------------------------------------- | --------------------------------- |
| `key`      | string                               | yes      | —                                       | non-empty                         |
| `value`    | string \| number \| boolean          | no       | —                                       | required unless `operator=exists` |
| `operator` | `"equals" \| "contains" \| "exists"` | no       | `"exists"` if no value; else `"equals"` |                                   |

**Output:** `Array<NoteRef>` where `NoteRef = { path: string }` (absolute path).

Operator semantics:

- `exists` — key is present in the frontmatter (any value).
- `equals` — scalar `==`; for array-valued keys, any array element `==` value.
- `contains` — substring match for string values; array membership for array-valued keys.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "find_by_frontmatter",
    "arguments": { "key": "tags", "value": "project", "operator": "contains" }
  }
}
```

**Response (unwrapped):**

```json
[{ "path": "<vault>/01-Projects/project-x.md" }, { "path": "<vault>/01-Projects/project-y.md" }]
```

---

### find_unchecked_tasks

> List all unchecked `- [ ]` tasks in the vault, optionally scoped by a path glob and filtered by heading substring.

**Input:**

| Field           | Type   | Required | Default     | Notes                                                     |
| --------------- | ------ | -------- | ----------- | --------------------------------------------------------- |
| `pathGlob`      | string | no       | `"**/*.md"` | vault-relative; absolute paths and `..` segments rejected |
| `headingFilter` | string | no       | —           | substring match against the task's enclosing heading      |

**Output:**

```ts
interface TaskResult {
  path: string; // absolute
  text: string; // task text without the "- [ ]" marker
  line: number; // 1-indexed
  heading?: string; // only present when the task has an enclosing heading
}
```

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "find_unchecked_tasks",
    "arguments": { "pathGlob": "01-Projects/**/*.md" }
  }
}
```

**Response (unwrapped):**

```json
[
  {
    "path": "<vault>/01-Projects/project-x.md",
    "text": "nested task under goals",
    "line": 7,
    "heading": "Goals"
  },
  {
    "path": "<vault>/01-Projects/project-x.md",
    "text": "nested task under tasks",
    "line": 11,
    "heading": "Tasks"
  }
]
```

Security note: `pathGlob` starting with `/` or containing a `..` segment
throws `ToolValidationError` before any filesystem scan — this blocks
enumeration attacks via absolute or climbing globs. See
[ARCHITECTURE.md](./ARCHITECTURE.md) for the full threat model.

---

### resolve_wikilink

> Resolve a wikilink target (e.g. `note-a`, `02-Areas/note-b`) against the vault. Returns `unique`, `ambiguous`, or `not_found` with the matching candidate path(s).

**Input:**

| Field    | Type   | Required | Default | Notes     |
| -------- | ------ | -------- | ------- | --------- |
| `target` | string | yes      | —       | non-empty |

**Output:**

```ts
interface ResolveResponse {
  status: "unique" | "ambiguous" | "not_found";
  candidates: string[]; // absolute paths
  confidence: "exact" | "suffix" | "ambiguous" | "none";
}
```

Resolution falls back to a directory-link (`[[folder]]` → `folder/index.md`)
when no note matches; the fallback is reported as `status: "unique"` with
`confidence: "suffix"`.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "method": "tools/call",
  "params": {
    "name": "resolve_wikilink",
    "arguments": { "target": "note-a" }
  }
}
```

**Response (unwrapped):**

```json
{
  "status": "unique",
  "candidates": ["<vault>/02-Areas/note-a.md"],
  "confidence": "exact"
}
```

**Ambiguous example (`target: "ambiguous"`):**

```json
{
  "status": "ambiguous",
  "candidates": [
    "<vault>/01-Projects/202604170001-ambiguous.md",
    "<vault>/202604170000-ambiguous.md"
  ],
  "confidence": "ambiguous"
}
```

See also: [`get_note`](#get_note) to read the resolved candidate's contents.

---

### get_note

> Read a single note by path (inside the vault) and return its frontmatter, tags, wikilinks, and tasks. Optionally include the body with the frontmatter stripped.

**Input:**

| Field         | Type    | Required | Default | Notes                                           |
| ------------- | ------- | -------- | ------- | ----------------------------------------------- |
| `path`        | string  | yes      | —       | absolute or vault-relative; must stay in vault  |
| `includeBody` | boolean | no       | `false` | when `true`, `body` is included in the response |

**Output:**

```ts
interface NoteContent {
  path: string; // absolute, normalized
  frontmatter: Record<string, unknown>;
  tags: string[];
  wikilinks: Wikilink[];
  tasks: Task[];
  body?: string; // only if includeBody=true
}

interface Wikilink {
  target: string;
  heading?: string;
  alias?: string;
  line: number;
  column: number;
}
interface Task {
  text: string;
  checked: boolean;
  heading?: string;
  line: number;
}
```

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 5,
  "method": "tools/call",
  "params": {
    "name": "get_note",
    "arguments": { "path": "02-Areas/note-a.md", "includeBody": false }
  }
}
```

**Response (unwrapped):**

```json
{
  "path": "<vault>/02-Areas/note-a.md",
  "frontmatter": { "title": "Note A", "tags": ["area", "alpha"] },
  "tags": ["area", "alpha"],
  "wikilinks": [{ "target": "note-b", "line": 7, "column": 15 }],
  "tasks": [
    { "text": "unchecked task in note a", "checked": false, "heading": "Section One", "line": 6 }
  ]
}
```

Paths that escape the vault, or non-`.md` extensions, throw
`ToolValidationError`.

---

### get_vault_stats

> Return aggregate statistics about the vault: note count, tag counts, task counts, wikilink counts (including broken), and MOC count.

**Input:** none (accepts an empty object).

**Output:**

```ts
interface VaultStats {
  noteCount: number;
  totalTags: number; // sum of tag occurrences
  uniqueTags: number; // cardinality of the tag set
  taskCount: number;
  uncheckedTaskCount: number;
  wikilinkCount: number;
  brokenWikilinkCount: number; // unresolvable after directory-link fallback
  mocCount: number; // notes matching mocPattern (default *-MOC.md)
}
```

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 6,
  "method": "tools/call",
  "params": { "name": "get_vault_stats", "arguments": {} }
}
```

**Response (unwrapped):**

```json
{
  "noteCount": 12,
  "totalTags": 9,
  "uniqueTags": 6,
  "taskCount": 6,
  "uncheckedTaskCount": 5,
  "wikilinkCount": 11,
  "brokenWikilinkCount": 1,
  "mocCount": 1
}
```

---

## Graph tools

All graph tools operate over the prebuilt in-memory graphology graph.
Note paths supplied by the caller are resolved to their absolute form and
validated to be inside the vault; a missing node throws
`ToolValidationError("<tool>: note '<raw>' not found in graph")`.

### list_backlinks

> List every inbound note→note link to the given note, with source path, line, and a one-line context snippet.

**Input:**

| Field  | Type   | Required | Default | Notes                      |
| ------ | ------ | -------- | ------- | -------------------------- |
| `note` | string | yes      | —       | absolute or vault-relative |

**Output:**

```ts
interface ListBacklinksOutput {
  locations: Array<{
    sourcePath: string;
    line: number;
    context: string; // the source line, empty string on read failure
    alias?: string;
  }>;
}
```

Ordering: locations are sorted by `sourcePath` then `line` for stability.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "method": "tools/call",
  "params": {
    "name": "list_backlinks",
    "arguments": { "note": "02-Areas/note-a.md" }
  }
}
```

**Response (unwrapped):**

```json
{
  "locations": [
    {
      "sourcePath": "<vault>/00-Index-MOC.md",
      "line": 6,
      "context": "- [[note-a]]"
    },
    {
      "sourcePath": "<vault>/01-Projects/project-y.md",
      "line": 6,
      "context": "Links: [[project-x]] and [[02-Areas/note-a]]."
    },
    {
      "sourcePath": "<vault>/02-Areas/note-b.md",
      "line": 6,
      "context": "See [[note-a|alias for A]] and the missing [[placeholder-target]].",
      "alias": "alias for A"
    },
    {
      "sourcePath": "<vault>/03-Resources/202604160900-timestamped.md",
      "line": 5,
      "context": "Real link: [[note-a]]"
    }
  ]
}
```

---

### neighbors

> Return notes within `depth` hops of the given note along the chosen direction (`out`, `in`, or `both`). Distance is reported per neighbor.

**Input:**

| Field       | Type                      | Required | Default  | Notes                      |
| ----------- | ------------------------- | -------- | -------- | -------------------------- |
| `note`      | string                    | yes      | —        | absolute or vault-relative |
| `depth`     | integer, `1..3`           | no       | `1`      | max BFS radius             |
| `direction` | `"out" \| "in" \| "both"` | no       | `"both"` |                            |

**Output:**

```ts
interface NeighborsOutput {
  neighbors: Array<{ path: string; distance: number; direction: "out" | "in" }>;
}
```

On ties between directions at equal distance, the `out` direction wins
(the authorial direction). Placeholders are traversed but never appear in
the output.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 8,
  "method": "tools/call",
  "params": {
    "name": "neighbors",
    "arguments": { "note": "02-Areas/note-a.md", "depth": 1, "direction": "both" }
  }
}
```

**Response (unwrapped):**

```json
{
  "neighbors": [
    { "path": "<vault>/02-Areas/note-b.md", "distance": 1, "direction": "out" },
    { "path": "<vault>/00-Index-MOC.md", "distance": 1, "direction": "in" },
    { "path": "<vault>/01-Projects/project-y.md", "distance": 1, "direction": "in" },
    { "path": "<vault>/03-Resources/202604160900-timestamped.md", "distance": 1, "direction": "in" }
  ]
}
```

---

### shortest_path

> Find the shortest directed path (note→note) between two notes. Returns the path and hop count, or nulls when no path exists within `max_hops`.

**Input:**

| Field      | Type        | Required | Default | Notes                      |
| ---------- | ----------- | -------- | ------- | -------------------------- |
| `from`     | string      | yes      | —       | absolute or vault-relative |
| `to`       | string      | yes      | —       | absolute or vault-relative |
| `max_hops` | integer ≥ 1 | no       | `6`     |                            |

**Output:**

```ts
interface ShortestPathOutput {
  path: string[] | null; // list of absolute note paths, inclusive endpoints
  hops: number | null; // path.length - 1
}
```

When `from === to`, returns `{ path: [from], hops: 0 }`. When no path
exists or the shortest path exceeds `max_hops`, returns
`{ path: null, hops: null }`.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 9,
  "method": "tools/call",
  "params": {
    "name": "shortest_path",
    "arguments": {
      "from": "01-Projects/project-y.md",
      "to": "02-Areas/note-b.md",
      "max_hops": 4
    }
  }
}
```

**Response (unwrapped):**

```json
{
  "path": [
    "<vault>/01-Projects/project-y.md",
    "<vault>/02-Areas/note-a.md",
    "<vault>/02-Areas/note-b.md"
  ],
  "hops": 2
}
```

---

### orphans

> List notes with no note→note edges (inbound or outbound). Placeholder links do not rescue a note from orphan status.

**Input:** none (accepts an empty object).

**Output:** `{ notes: string[] }` (absolute paths, sorted alphabetically).

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 10,
  "method": "tools/call",
  "params": { "name": "orphans", "arguments": {} }
}
```

**Response (unwrapped):**

```json
{
  "notes": ["<vault>/03-Resources/no-frontmatter.md", "<vault>/04-Archives/archived.md"]
}
```

---

### placeholders

> List unresolved wikilink targets (broken links) together with the notes that reference them.

**Input:** none (accepts an empty object).

**Output:**

```ts
interface PlaceholdersOutput {
  placeholders: Array<{ target: string; referenced_by: string[] }>;
}
```

Both the top-level array and each `referenced_by` list are sorted
alphabetically for stability.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 11,
  "method": "tools/call",
  "params": { "name": "placeholders", "arguments": {} }
}
```

**Response (unwrapped):**

```json
{
  "placeholders": [
    {
      "target": "placeholder-target",
      "referenced_by": ["<vault>/02-Areas/note-b.md"]
    }
  ]
}
```

---

### central_notes

> Rank notes by centrality using PageRank or total degree. Optionally restrict to notes under a given folder prefix.

**Input:**

| Field       | Type                     | Required | Default | Notes                                        |
| ----------- | ------------------------ | -------- | ------- | -------------------------------------------- |
| `algorithm` | `"pagerank" \| "degree"` | yes      | —       |                                              |
| `limit`     | integer ≥ 1              | no       | `10`    |                                              |
| `folder`    | string                   | no       | —       | vault-relative prefix; boundary match on `/` |

**Output:**

```ts
interface CentralNotesOutput {
  notes: Array<{ path: string; score: number }>;
}
```

For `algorithm: "degree"`, `score = inDegree + outDegree`. For
`algorithm: "pagerank"`, `score` is the raw PageRank over note nodes
(placeholders are excluded).

Folder filtering uses a boundary match: `folder: "01-Projects"` matches
`01-Projects` itself and any `01-Projects/<sub>/…`, but not
`01-Projects-Archive/`.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 12,
  "method": "tools/call",
  "params": {
    "name": "central_notes",
    "arguments": { "algorithm": "pagerank", "limit": 3 }
  }
}
```

**Response (unwrapped):**

```json
{
  "notes": [
    { "path": "<vault>/02-Areas/note-a.md", "score": 0.21 },
    { "path": "<vault>/02-Areas/note-b.md", "score": 0.14 },
    { "path": "<vault>/01-Projects/project-x.md", "score": 0.09 }
  ]
}
```

---

## Semantic tools

All semantic tools require a running semantic store. The store is opened
at server boot, but the embedder only materializes on first `embed()`
call. See [`build_index`](#build_index) for bootstrap details.

### semantic_search

> Semantic similarity search over the vault. Embeds the query, runs KNN over chunk vectors, and returns top hits with optional folder/tag/min-score filters. Requires `build_index` to have been run at least once.

**Input:**

| Field       | Type              | Required | Default | Notes                                                  |
| ----------- | ----------------- | -------- | ------- | ------------------------------------------------------ |
| `query`     | string            | yes      | —       | non-empty after trim                                   |
| `limit`     | integer ≥ 1       | no       | `10`    |                                                        |
| `folder`    | string            | no       | —       | exact folder match (SQL-side)                          |
| `tags`      | string[]          | no       | —       | all-of AND filter; chunk must contain every listed tag |
| `min_score` | number, `[-1, 1]` | no       | —       | cosine similarity; hits below this are dropped         |

**Output:**

```ts
interface SemanticSearchOutput {
  hits: Array<{
    notePath: string;
    chunkIndex: number; // 0-indexed position within note
    heading: string | null; // null for pre-heading body
    text: string; // raw chunk text
    startLine: number; // 1-indexed inclusive
    endLine: number; // 1-indexed inclusive
    folder: string; // "" for notes at the vault root
    tags: string[];
    score: number; // cosine similarity
  }>;
  total: number; // equals hits.length
}
```

Empty-store behavior: when the store reports zero chunks,
`semantic_search` throws
`ToolValidationError("Index not built. Run 'build_index' first.")`.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 13,
  "method": "tools/call",
  "params": {
    "name": "semantic_search",
    "arguments": { "query": "project goals", "limit": 3, "min_score": 0.1 }
  }
}
```

**Response (unwrapped):**

```json
{
  "hits": [
    {
      "notePath": "<vault>/01-Projects/project-x.md",
      "chunkIndex": 1,
      "heading": "Goals",
      "text": "- nested task under goals\n",
      "startLine": 6,
      "endLine": 8,
      "folder": "01-Projects",
      "tags": ["project"],
      "score": 0.37
    }
  ],
  "total": 1
}
```

See also: [`hybrid_search`](#hybrid_search), which combines this tool with
[`search_notes`](#search_notes) and a PageRank rerank.

---

### build_index

> Build or refresh the semantic index. Incremental by default (only changed notes are re-embedded); pass `force: true` to wipe and rebuild from scratch. Emits MCP progress notifications when the caller supplies a progress token.

**Input:**

| Field   | Type    | Required | Default | Notes                                        |
| ------- | ------- | -------- | ------- | -------------------------------------------- |
| `force` | boolean | no       | `false` | when `true`, wipes and rebuilds from scratch |

**Output:**

```ts
interface BuildIndexOutput {
  added: number;
  updated: number;
  removed: number;
  skipped: number;
  errors: Array<{ notePath: string; message: string }>;
  durationMs: number;
  embedder: string; // e.g. "transformers-js:Xenova/all-MiniLM-L6-v2"
  dims: number; // vector dimension
  noteCount: number; // distinct notes currently indexed
  chunkCount: number; // total chunks currently indexed
}
```

**Progress notifications:** when the client supplies
`params._meta.progressToken`, the server emits
`notifications/progress` messages during the build, populated from the
orchestrator's `IndexProgress` callbacks (see
[ARCHITECTURE.md](./ARCHITECTURE.md)).

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 14,
  "method": "tools/call",
  "params": {
    "name": "build_index",
    "arguments": { "force": false },
    "_meta": { "progressToken": "build-1" }
  }
}
```

**Response (unwrapped):**

```json
{
  "added": 12,
  "updated": 0,
  "removed": 0,
  "skipped": 0,
  "errors": [],
  "durationMs": 1837,
  "embedder": "transformers-js:Xenova/all-MiniLM-L6-v2",
  "dims": 384,
  "noteCount": 12,
  "chunkCount": 27
}
```

---

### index_status

> Report semantic-index status: note/chunk counts, embedder identity, last-built timestamp, and a best-effort up-to-date signal (walks the vault to compare fingerprints).

**Input:** none (accepts an empty object).

**Output:**

```ts
interface IndexStatusOutput {
  notes: number;
  chunks: number;
  lastBuiltAt: string | null; // ISO-8601; null if never built
  embedder: string; // "provider:model"
  dims: number;
  upToDate: boolean; // false when notes=0, or when fs/store drift detected
}
```

An empty store always reports `upToDate: false` — "up to date with
nothing indexed" is not a useful affirmative signal. For a non-empty
store, the field is `true` only when every on-disk `.md` file has a
matching fingerprint in the store **and** no stored note has been
deleted from disk.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 15,
  "method": "tools/call",
  "params": { "name": "index_status", "arguments": {} }
}
```

**Response (unwrapped):**

```json
{
  "notes": 12,
  "chunks": 27,
  "lastBuiltAt": "2026-05-07T17:42:11.000Z",
  "embedder": "transformers-js:Xenova/all-MiniLM-L6-v2",
  "dims": 384,
  "upToDate": true
}
```

---

## Hybrid tool

### hybrid_search

> Hybrid search fusing semantic, keyword, and PageRank signals via reciprocal-rank fusion. Returns per-hit score breakdown with semantic/keyword ranks and PageRank contribution. `weights` default `{ sem: 0.6, kw: 0.2, graph: 0.2 }` (graph is the PageRank rerank coefficient, not a separate fusion list).

**Input:**

| Field              | Type                                                  | Required | Default                             | Notes                             |
| ------------------ | ----------------------------------------------------- | -------- | ----------------------------------- | --------------------------------- |
| `query`            | string                                                | yes      | —                                   | non-empty after trim              |
| `limit`            | integer ≥ 1                                           | no       | `10`                                |                                   |
| `weights`          | `{ sem?: number≥0; kw?: number≥0; graph?: number≥0 }` | no       | `{ sem: 0.6, kw: 0.2, graph: 0.2 }` | finite numbers; need not sum to 1 |
| `min_score`        | number (finite)                                       | no       | `0`                                 | dropped BEFORE `limit` truncation |
| `sources.semantic` | boolean                                               | no       | `true`                              |                                   |
| `sources.keyword`  | boolean                                               | no       | `true`                              |                                   |

Algorithm: two source lists (semantic + keyword) are aggregated per note
(top chunk / first match wins), then fused with RRF (k=60, weighted),
then reranked multiplicatively by `(1 + weights.graph × pr_norm)` where
`pr_norm` is min-max normalized PageRank restricted to note nodes. Ties
in final score break on alphabetical `notePath`.

**Output:**

```ts
interface HybridSearchOutput {
  hits: Array<{
    notePath: string;
    bestMatch: {
      heading: string | null;
      text: string;
      startLine: number;
      endLine: number;
    };
    score: number; // final blended score
    scoreBreakdown: {
      rrf: number; // before PageRank rerank
      pagerank: number; // normalized to [0, 1]
      semRank: number | null; // 1-indexed, null if absent
      kwRank: number | null; // 1-indexed, null if absent
    };
  }>;
  total: number; // BEFORE limit, AFTER min_score
}
```

When the semantic index is empty, `hybrid_search` silently degrades to
keyword + PageRank rerank (no error). When the graph has no note
PageRank signal (empty or all-equal), the rerank is a no-op and the
final score equals the RRF score.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 16,
  "method": "tools/call",
  "params": {
    "name": "hybrid_search",
    "arguments": {
      "query": "Project X",
      "limit": 3,
      "weights": { "sem": 0.6, "kw": 0.2, "graph": 0.2 }
    }
  }
}
```

**Response (unwrapped):**

```json
{
  "hits": [
    {
      "notePath": "<vault>/01-Projects/project-x.md",
      "bestMatch": {
        "heading": null,
        "text": "# Project X\n",
        "startLine": 4,
        "endLine": 4
      },
      "score": 0.01167,
      "scoreBreakdown": {
        "rrf": 0.00984,
        "pagerank": 0.31,
        "semRank": 1,
        "kwRank": 1
      }
    },
    {
      "notePath": "<vault>/01-Projects/project-y.md",
      "bestMatch": {
        "heading": null,
        "text": "Links: [[project-x]] and [[02-Areas/note-a]].",
        "startLine": 6,
        "endLine": 6
      },
      "score": 0.00495,
      "scoreBreakdown": {
        "rrf": 0.00488,
        "pagerank": 0.07,
        "semRank": 2,
        "kwRank": 2
      }
    }
  ],
  "total": 2
}
```

See also: [`semantic_search`](#semantic_search) and
[`search_notes`](#search_notes) for the individual source layers.

---

## Write tools

The six write tools mutate `.md` files in the vault. Every write goes
through a single guard (`resolveAndValidatePath` in `src/write/tools.ts`)
that rejects:

- non-`.md` paths,
- paths whose realpath escapes `FOAM_VAULT_PATH`,
- empty or non-string `path` values.

All write tools return absolute paths. Inputs are accepted as either
absolute paths inside the vault or vault-relative paths; both are
canonicalized before use.

The CI write-boundary audit
([`scripts/check-write-boundary.sh`](../scripts/check-write-boundary.sh))
allow-lists `src/write/tools.ts` and `src/write/link-updater.ts` (in
addition to `src/cache.ts` and `src/semantic/store.ts`); any other
module performing filesystem writes still fails the gate.

### create_note

> Create a new note at a vault-relative path. Parent directories are created automatically. Fails if the file already exists.

**Input:**

| Field     | Type   | Required | Default | Notes                                                |
| --------- | ------ | -------- | ------- | ---------------------------------------------------- |
| `path`    | string | yes      | —       | absolute or vault-relative; must end in `.md`        |
| `content` | string | yes      | —       | full markdown content (may include YAML frontmatter) |

**Output:**

```ts
interface CreateNoteOutput {
  created: true;
  path: string; // absolute, normalized
}
```

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 17,
  "method": "tools/call",
  "params": {
    "name": "create_note",
    "arguments": {
      "path": "01-Projects/new-project.md",
      "content": "---\ntitle: New Project\ntags: [project]\n---\n\n# New Project\n"
    }
  }
}
```

**Response (unwrapped):**

```json
{
  "created": true,
  "path": "<vault>/01-Projects/new-project.md"
}
```

Errors:

- `create_note: path must end in .md: <input>` — non-`.md` extension.
- `create_note: path escapes the vault: <input>` — realpath outside the vault.
- `create_note: file already exists: <input>` — destination is not free.

The freshly created file is picked up by the watcher (200 ms debounce)
and added to the in-memory graph + the semantic index queue. No graph
rebuild is forced.

---

### edit_note

> Replace the entire content of an existing note. Fails if the note does not exist.

**Input:**

| Field     | Type   | Required | Default | Notes                                         |
| --------- | ------ | -------- | ------- | --------------------------------------------- |
| `path`    | string | yes      | —       | absolute or vault-relative; must end in `.md` |
| `content` | string | yes      | —       | complete new markdown content                 |

**Output:**

```ts
interface EditNoteOutput {
  updated: true;
  path: string;
}
```

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 18,
  "method": "tools/call",
  "params": {
    "name": "edit_note",
    "arguments": {
      "path": "02-Areas/note-a.md",
      "content": "---\ntitle: Note A\n---\n\n# Note A\n\nUpdated body."
    }
  }
}
```

**Response (unwrapped):**

```json
{
  "updated": true,
  "path": "<vault>/02-Areas/note-a.md"
}
```

`edit_note` is a full overwrite — there is no partial-edit, patch, or
diff mode. Callers that want to add to a note without rewriting it
should prefer [`append_to_note`](#append_to_note) for body content or
[`update_frontmatter`](#update_frontmatter) for metadata.

Errors:

- `edit_note: path must end in .md: <input>`
- `edit_note: path escapes the vault: <input>`
- `edit_note: file does not exist: <input>`

---

### edit_note_section

> Patch an existing note by exact-string find-and-replace. By default the search string must appear exactly once; pass `replaceAll: true` to replace every occurrence.

**Input:**

| Field        | Type    | Required | Default | Notes                                                               |
| ------------ | ------- | -------- | ------- | ------------------------------------------------------------------- |
| `path`       | string  | yes      | —       | absolute or vault-relative; must end in `.md`                       |
| `oldText`    | string  | yes      | —       | non-empty; must appear in the note exactly once unless `replaceAll` |
| `newText`    | string  | yes      | —       | replacement content; empty string is allowed (effectively delete)   |
| `replaceAll` | boolean | no       | `false` | when `true`, every occurrence of `oldText` is replaced              |

**Output:**

```ts
interface EditNoteSectionOutput {
  updated: true;
  path: string; // absolute, normalized
  replacements: number; // count of edits applied (>=1)
}
```

**Behavior:**

- Exact-byte string match. No regex, no whitespace normalization, no
  fuzzy matching — the caller must read the note before patching.
- `newText === ""` is the supported way to delete content.
- File contents outside the matched range are preserved byte-for-byte.
- The watcher (200 ms debounce) picks up the change and runs incremental
  graph + semantic updates.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 17,
  "method": "tools/call",
  "params": {
    "name": "edit_note_section",
    "arguments": {
      "path": "01-Projects/project-x.md",
      "oldText": "## Status\n\nIn progress\n",
      "newText": "## Status\n\nDone — 2026-05-22\n"
    }
  }
}
```

**Response (unwrapped):**

```json
{
  "updated": true,
  "path": "<vault>/01-Projects/project-x.md",
  "replacements": 1
}
```

Errors:

- `edit_note_section: path must end in .md: <input>`
- `edit_note_section: path escapes the vault: <input>`
- `edit_note_section: file does not exist: <input>`
- `edit_note_section: 'oldText' must be a non-empty string`
- `edit_note_section: 'oldText' not found in note`
- `edit_note_section: 'oldText' appears <n> times; pass replaceAll: true or include more surrounding context to make it unique`

---

### delete_note

> Remove a note from the vault and report any inbound wikilinks that became broken as a result.

**Input:**

| Field  | Type   | Required | Default | Notes                                         |
| ------ | ------ | -------- | ------- | --------------------------------------------- |
| `path` | string | yes      | —       | absolute or vault-relative; must end in `.md` |

**Output:**

```ts
interface DeleteNoteOutput {
  deleted: true;
  path: string; // absolute path of the deleted file
  brokenLinks: Array<{
    source: string; // absolute path of the referencing note
    line: number; // 1-indexed line of the wikilink
  }>;
}
```

`brokenLinks` lists every note→note inbound edge that pointed at the
deleted note immediately before deletion. It is computed from the
in-memory graph; placeholder edges are excluded. Callers can use this
list to fix or remove the now-broken references in source notes.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 19,
  "method": "tools/call",
  "params": {
    "name": "delete_note",
    "arguments": { "path": "02-Areas/note-a.md" }
  }
}
```

**Response (unwrapped):**

```json
{
  "deleted": true,
  "path": "<vault>/02-Areas/note-a.md",
  "brokenLinks": [
    { "source": "<vault>/00-Index-MOC.md", "line": 6 },
    { "source": "<vault>/01-Projects/project-y.md", "line": 6 },
    { "source": "<vault>/02-Areas/note-b.md", "line": 6 }
  ]
}
```

Errors:

- `delete_note: path must end in .md: <input>`
- `delete_note: path escapes the vault: <input>`
- `delete_note: file does not exist: <input>`

`delete_note` does not rewrite the source notes — the wikilinks are
left in place, and the now-broken targets will appear in the next
[`placeholders`](#placeholders) listing once the watcher refreshes the
graph.

---

### move_note

> Rename or relocate a note inside the vault and rewrite wikilinks in every note that referenced it. Parent directories of the destination are created automatically.

**Input:**

| Field     | Type   | Required | Default | Notes                                          |
| --------- | ------ | -------- | ------- | ---------------------------------------------- |
| `oldPath` | string | yes      | —       | current vault-relative path; must end in `.md` |
| `newPath` | string | yes      | —       | desired vault-relative path; must end in `.md` |

**Output:**

```ts
interface MoveNoteOutput {
  moved: true;
  oldPath: string; // absolute, normalized
  newPath: string; // absolute, normalized
  linksUpdated: Array<{
    file: string; // absolute path of the rewritten source note
    count: number; // how many wikilinks were rewritten in that file
  }>;
}
```

**Behavior:**

- Source notes are discovered via the in-memory graph (inbound edges to
  the old path). Only `note → note` edges are considered;
  placeholder-source edges are skipped.
- Wikilinks are rewritten by basename: `[[old-name]]`,
  `[[old-name|alias]]`, and `[[folder/old-name]]` all become the new
  basename, preserving aliases and headings. See
  [`src/write/link-updater.ts`](../src/write/link-updater.ts) for the
  exact rewrite semantics.
- A source note that fails to read or write is silently skipped (best-
  effort) and omitted from `linksUpdated`. Callers that need stricter
  guarantees can check for missing entries against the graph's
  `list_backlinks` snapshot before calling `move_note`.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 20,
  "method": "tools/call",
  "params": {
    "name": "move_note",
    "arguments": {
      "oldPath": "02-Areas/note-a.md",
      "newPath": "02-Areas/renamed-note.md"
    }
  }
}
```

**Response (unwrapped):**

```json
{
  "moved": true,
  "oldPath": "<vault>/02-Areas/note-a.md",
  "newPath": "<vault>/02-Areas/renamed-note.md",
  "linksUpdated": [
    { "file": "<vault>/00-Index-MOC.md", "count": 1 },
    { "file": "<vault>/02-Areas/note-b.md", "count": 1 }
  ]
}
```

Errors:

- `move_note: path must end in .md: <input>` (either side).
- `move_note: path escapes the vault: <input>` (either side).
- `move_note: source does not exist: <oldPath>`
- `move_note: destination already exists: <newPath>` — `move_note`
  refuses to clobber an existing file.

---

### move_folder

> Rename or relocate a directory inside the vault. Rewrites path-prefixed wikilinks (e.g. `[[01-Projects/foo]]`) in notes outside the moved subtree; bare-basename wikilinks (`[[foo]]`) are left alone because the resolver still finds them.

**Input:**

| Field     | Type   | Required | Default | Notes                                           |
| --------- | ------ | -------- | ------- | ----------------------------------------------- |
| `oldPath` | string | yes      | —       | vault-relative directory; must NOT end in `.md` |
| `newPath` | string | yes      | —       | vault-relative directory; must NOT end in `.md` |

**Output:**

```ts
interface MoveFolderOutput {
  moved: true;
  oldPath: string; // absolute
  newPath: string; // absolute
  notesMoved: number; // total .md files relocated
  linksUpdated: Array<{
    file: string; // absolute path of the rewritten source note
    count: number; // path-prefixed wikilinks rewritten in that file
  }>;
}
```

**Behavior:**

- Both paths must resolve inside the vault and must NOT end in `.md`.
  Either side ending in `.md` is rejected up front.
- Refuses to clobber an existing destination.
- Refuses to move the vault root itself or a folder that contains
  `FOAM_CACHE_DIR`.
- Refuses if the destination is inside the source folder.
- Same-filesystem moves use `rename`; cross-filesystem moves fall back
  to recursive copy + delete (`EXDEV` recovery).
- After the move, scans the in-memory graph for inbound edges from notes
  **outside** the moved subtree. Path-prefixed wikilinks whose target
  begins with the old folder prefix are rewritten with the new prefix;
  aliases and headings are preserved. Bare-basename wikilinks
  (`[[foo]]`) are deliberately left alone — the resolver still finds
  them after the move.
- Source notes that fail to read or write are silently skipped (best-
  effort, same policy as `move_note`) and omitted from `linksUpdated`.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 18,
  "method": "tools/call",
  "params": {
    "name": "move_folder",
    "arguments": {
      "oldPath": "01-Projects",
      "newPath": "04-Archives/01-Projects"
    }
  }
}
```

**Response (unwrapped):**

```json
{
  "moved": true,
  "oldPath": "<vault>/01-Projects",
  "newPath": "<vault>/04-Archives/01-Projects",
  "notesMoved": 12,
  "linksUpdated": [
    { "file": "<vault>/00-Index-MOC.md", "count": 3 },
    { "file": "<vault>/02-Areas/note-a.md", "count": 1 }
  ]
}
```

Errors:

- `move_folder: path must not end in .md: <input>` (either side).
- `move_folder: path escapes the vault: <input>` (either side).
- `move_folder: source does not exist: <oldPath>`
- `move_folder: source is not a directory: <oldPath>`
- `move_folder: destination already exists: <newPath>`
- `move_folder: cannot move the vault root`
- `move_folder: cannot move a folder that contains FOAM_CACHE_DIR (<cacheDir>)`
- `move_folder: destination must not be inside the source folder`

---

### delete_folder

> Recursively delete a folder. Reports inbound wikilinks from notes outside the subtree that became broken — the agent decides how to repair each one (typically via `edit_note_section`).

**Input:**

| Field       | Type    | Required | Default | Notes                                                                    |
| ----------- | ------- | -------- | ------- | ------------------------------------------------------------------------ |
| `path`      | string  | yes      | —       | vault-relative directory; must NOT end in `.md`                          |
| `recursive` | boolean | yes      | —       | required; must be `true` to delete a non-empty folder (explicit confirm) |

**Output:**

```ts
interface DeleteFolderOutput {
  deleted: true;
  path: string; // absolute
  notesDeleted: number; // count of .md files removed
  brokenLinks: Array<{
    source: string; // absolute path of the surviving referencing note
    line: number; // 1-indexed
    target: string; // absolute path of the deleted note that was referenced
  }>;
}
```

**Behavior:**

- Same vault-bounding + non-`.md` checks as `move_folder`. Refuses to
  delete the vault root or a folder that contains `FOAM_CACHE_DIR`.
- `recursive` must be set explicitly. Passing `recursive: false` against
  a non-empty folder errors out; passing it against an empty folder
  succeeds and removes the empty directory.
- Computes `brokenLinks` from the in-memory graph BEFORE deletion: for
  every note in the folder, every inbound edge from a note **outside**
  the subtree becomes one entry with `source`, `line`, and `target`.
  Placeholder edges and intra-subtree edges are excluded.
- Subtree is removed via `fs.rm({ recursive: true })` after the broken-
  link snapshot is captured.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 19,
  "method": "tools/call",
  "params": {
    "name": "delete_folder",
    "arguments": { "path": "04-Archives/old-stuff", "recursive": true }
  }
}
```

**Response (unwrapped):**

```json
{
  "deleted": true,
  "path": "<vault>/04-Archives/old-stuff",
  "notesDeleted": 8,
  "brokenLinks": [
    {
      "source": "<vault>/00-Index-MOC.md",
      "line": 12,
      "target": "<vault>/04-Archives/old-stuff/legacy-note.md"
    }
  ]
}
```

Errors:

- `delete_folder: path must not end in .md: <input>`
- `delete_folder: path escapes the vault: <input>`
- `delete_folder: folder does not exist: <input>`
- `delete_folder: not a directory: <input>`
- `delete_folder: folder is not empty; pass recursive: true to delete <n> notes`
- `delete_folder: cannot delete the vault root`
- `delete_folder: cannot delete a folder that contains FOAM_CACHE_DIR (<cacheDir>)`

`delete_folder` does not rewrite the surviving source notes. The agent
should iterate over `brokenLinks` and call `edit_note_section` on each
entry to fix or remove the dangling reference.

---

### update_frontmatter

> Update YAML frontmatter on an existing note without touching the body. Defaults to a shallow merge with existing frontmatter.

**Input:**

| Field   | Type                    | Required | Default | Notes                                          |
| ------- | ----------------------- | -------- | ------- | ---------------------------------------------- |
| `path`  | string                  | yes      | —       | absolute or vault-relative; must end in `.md`  |
| `data`  | object (string→unknown) | yes      | —       | frontmatter fields to set                      |
| `merge` | boolean                 | no       | `true`  | `false` replaces existing frontmatter entirely |

**Output:**

```ts
interface UpdateFrontmatterOutput {
  updated: true;
  path: string;
  frontmatter: Record<string, unknown>; // the resulting frontmatter
}
```

**Behavior:**

- The note is parsed with `gray-matter`, so notes without an existing
  frontmatter block are supported (a fresh `---` block is added at the
  top, ahead of the body).
- With `merge: true` (default), the existing frontmatter object is
  spread first and then overwritten by `data`. This is a **shallow**
  merge — array values are replaced, not concatenated.
- With `merge: false`, the resulting frontmatter is exactly `data`;
  every previously stored field is dropped.
- The body content is preserved byte-for-byte by `matter.stringify`.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 21,
  "method": "tools/call",
  "params": {
    "name": "update_frontmatter",
    "arguments": {
      "path": "01-Projects/project-x.md",
      "data": { "status": "done", "completedAt": "2026-05-22" }
    }
  }
}
```

**Response (unwrapped):**

```json
{
  "updated": true,
  "path": "<vault>/01-Projects/project-x.md",
  "frontmatter": {
    "title": "Project X",
    "tags": ["project"],
    "status": "done",
    "completedAt": "2026-05-22"
  }
}
```

Errors:

- `update_frontmatter: path must end in .md: <input>`
- `update_frontmatter: path escapes the vault: <input>`
- `update_frontmatter: file does not exist: <input>`

---

### append_to_note

> Append text to an existing note. A single newline is inserted between the existing content and the appended chunk.

**Input:**

| Field     | Type   | Required | Default | Notes                                          |
| --------- | ------ | -------- | ------- | ---------------------------------------------- |
| `path`    | string | yes      | —       | absolute or vault-relative; must end in `.md`  |
| `content` | string | yes      | —       | text to append (no automatic trailing newline) |

**Output:**

```ts
interface AppendToNoteOutput {
  appended: true;
  path: string;
}
```

The on-disk result is `existing + "\n" + content`. There is no leading
or trailing newline padding beyond that single separator, so callers
that want a blank line between entries should prepend `"\n"` to
`content`.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 22,
  "method": "tools/call",
  "params": {
    "name": "append_to_note",
    "arguments": {
      "path": "00-Inbox.md",
      "content": "- 2026-05-22 quick note from MCP client"
    }
  }
}
```

**Response (unwrapped):**

```json
{
  "appended": true,
  "path": "<vault>/00-Inbox.md"
}
```

Errors:

- `append_to_note: path must end in .md: <input>`
- `append_to_note: path escapes the vault: <input>`
- `append_to_note: file does not exist: <input>`

---

## Resources

### foam://graph

> Full graph export as JSON (nodes, edges, attributes). Produced via graphology's `graph.export()` and wrapped with node/edge counts for external visualization tools.

**URI:** `foam://graph`
**MIME type:** `application/json`
**Dispatch:** MCP `resources/read`

**Payload envelope:**

```ts
interface GraphResourcePayload {
  version: 1;
  nodeCount: number;
  edgeCount: number;
  graph: ReturnType<DirectedGraph["export"]>; // full graphology export
}
```

**Size caps:** configurable via `FOAM_GRAPH_MAX_NODES` (default 5000) and
`FOAM_GRAPH_MAX_BYTES` (default 5 MiB). Exceeding either cap throws
`GraphResourceTooLargeError`, which the server maps to
`McpError(InvalidRequest, …)`. The error message names the specific env
var and recommends the targeted graph tools
([`list_backlinks`](#list_backlinks), [`neighbors`](#neighbors),
[`shortest_path`](#shortest_path), [`central_notes`](#central_notes),
[`orphans`](#orphans), [`placeholders`](#placeholders)) as alternatives.

**Request:**

```json
{
  "jsonrpc": "2.0",
  "id": 17,
  "method": "resources/read",
  "params": { "uri": "foam://graph" }
}
```

**Response (fully-framed):**

```json
{
  "jsonrpc": "2.0",
  "id": 17,
  "result": {
    "contents": [
      {
        "uri": "foam://graph",
        "mimeType": "application/json",
        "text": "{\"version\":1,\"nodeCount\":13,\"edgeCount\":12,\"graph\":{\"options\":{\"type\":\"directed\",\"multi\":false,\"allowSelfLoops\":true},\"attributes\":{},\"nodes\":[{\"key\":\"<vault>/02-Areas/note-a.md\",\"attributes\":{\"type\":\"note\",\"folder\":\"02-Areas\",\"title\":\"Note A\",\"basename\":\"note-a.md\",\"tags\":[\"area\",\"alpha\"],\"frontmatter\":{\"title\":\"Note A\",\"tags\":[\"area\",\"alpha\"]},\"isMoc\":false}}],\"edges\":[{\"source\":\"<vault>/02-Areas/note-a.md\",\"target\":\"<vault>/02-Areas/note-b.md\",\"attributes\":{\"line\":7,\"column\":15}}]}}"
      }
    ]
  }
}
```

The `text` payload is compact JSON (no pretty-printing). Consumers should
parse it with `JSON.parse` before consuming `graph`. The `nodes`/`edges`
arrays in the example above are abbreviated for readability; a real
response contains every node and edge in the built graph.

**Size-cap error:**

```json
{
  "jsonrpc": "2.0",
  "id": 17,
  "error": {
    "code": -32600,
    "message": "Graph has 6200 nodes, exceeds FOAM_GRAPH_MAX_NODES=5000. Use the graph tools (list_backlinks, neighbors, shortest_path, central_notes, orphans, placeholders) for targeted queries."
  }
}
```

---

## Error responses

All tool errors (including `ToolValidationError`) are **flattened by the
MCP SDK into an `isError` content envelope** rather than surfaced as
JSON-RPC errors. The client must inspect `result.isError` on every tool
response.

**Example — empty query to `semantic_search`:**

Request:

```json
{
  "jsonrpc": "2.0",
  "id": 99,
  "method": "tools/call",
  "params": {
    "name": "semantic_search",
    "arguments": { "query": "   " }
  }
}
```

Response (flattened):

```json
{
  "jsonrpc": "2.0",
  "id": 99,
  "result": {
    "isError": true,
    "content": [
      {
        "type": "text",
        "text": "semantic_search: `query` must be a non-empty string"
      }
    ]
  }
}
```

**Example — zod pre-validation failure** (e.g. `limit: -1` to
`search_notes`): `McpServer` rejects the call before the handler runs,
and the response contains a zod-formatted error under `isError: true` /
`content[0].text`. Pre-validation messages mention the offending path
(e.g. `"limit"`) and the failing constraint (e.g. `"Number must be
greater than or equal to 0"`).

**Example — path escapes vault (`get_note`):**

```json
{
  "jsonrpc": "2.0",
  "id": 98,
  "result": {
    "isError": true,
    "content": [{ "type": "text", "text": "get_note: path escapes the vault: ../outside.md" }]
  }
}
```

**Example — `foam://graph` size-cap breach:** unlike tool errors, the
resource maps `GraphResourceTooLargeError` to a JSON-RPC error
(`McpError(InvalidRequest, …)`) rather than to a content envelope (see
the example at the end of [`foam://graph`](#foamgraph)).
