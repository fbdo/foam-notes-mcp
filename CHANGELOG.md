# Changelog

All notable changes to `foam-notes-mcp` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Pre-1.0 API note: the MCP tool surface, env-var names, and on-wire schemas
may change between `0.x` versions. v0.1 is an initial release aimed at
producing feedback; see `docs/PLAN.md` for the roadmap to v0.2 and v0.3.

## [Unreleased]

## [0.3.0] - 2026-05-29

### Added

- MCP tool annotation hints on every advertised tool (per the
  [tool annotations spec](https://blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/)).
  All vault operations are local, so every tool sets
  `openWorldHint: false`. Read tools (15) advertise `readOnlyHint: true`;
  write tools (10) advertise `readOnlyHint: false` plus
  `destructiveHint` / `idempotentHint` per tool semantics. Hints are
  advisory — clients SHOULD NOT rely on them for security decisions
  against untrusted servers.
- Three new write tools, raising the tool count from 22 to **25**:
  - `edit_note_section` — patch a note via exact-string find-and-replace.
    Default contract requires the search string to appear exactly once;
    `replaceAll: true` is the explicit escape hatch for multi-replace.
    Replaces the prior "read-then-edit_note" pattern for partial edits.
  - `move_folder` — relocate a directory subtree. Rewrites
    path-prefixed wikilinks (`[[01-Projects/foo]]`) in notes outside
    the moved subtree; bare-basename wikilinks (`[[foo]]`) are left
    alone because the resolver still finds them. Cross-filesystem
    moves fall back to copy + delete on `EXDEV`.
  - `delete_folder` — recursively delete a folder. Requires explicit
    `recursive: true`. Reports inbound wikilinks from notes outside
    the subtree as `{ source, line, target }` triples; the agent
    repairs each one (typically via `edit_note_section`). Same
    "report, don't auto-fix" contract as `delete_note`.
- `WriteToolContext.cacheDir` field exposed at boot, used by
  `move_folder` and `delete_folder` to refuse operating on any folder
  that contains `FOAM_CACHE_DIR`.

### Changed

- Schema and inspector smoke-test counts updated from 22 to 25 tools.

## [0.2.1] - 2026-05-21

### Fixed

- Security: bumped transitive dependencies to clear known
  vulnerabilities surfaced by `npm run quality:security`. No runtime
  behavior or tool-surface changes.

## [0.2.0] - 2026-05-21

### Added

- Six write tools, raising the tool count from 16 to **22**:
  - `create_note` — create a new `.md` note (parent dirs auto-created;
    fails if the file exists).
  - `edit_note` — replace the entire content of an existing note.
  - `delete_note` — remove a note and report inbound wikilinks that
    became broken as a result.
  - `move_note` — rename or relocate a note and rewrite wikilinks in
    every note that referenced it (basename-based rewrite via
    `src/write/link-updater.ts`).
  - `update_frontmatter` — shallow-merge (default) or replace the YAML
    frontmatter on an existing note without touching the body.
  - `append_to_note` — append text to an existing note with a single
    newline separator.
- Single vault-write guard (`resolveAndValidatePath`): every write tool
  rejects non-`.md` paths and paths whose realpath escapes
  `FOAM_VAULT_PATH`.

### Changed

- **Trust boundary loosened from "read-only against the vault" to
  "explicit, named write surface."** The keyword, graph, semantic, and
  hybrid layers remain pure readers; only the new `src/write/` modules
  are permitted to mutate `.md` files.
- Write-boundary CI audit
  ([`scripts/check-write-boundary.sh`](./scripts/check-write-boundary.sh))
  now allow-lists `src/write/tools.ts` and `src/write/link-updater.ts`
  in addition to `src/cache.ts` and `src/semantic/store.ts`. Any other
  module performing a filesystem write still fails the gate.
- Layer rules in `.dependency-cruiser.cjs` extended with a `write/`
  layer: `write/` may import from `parse/`, `graph/` (read-only graph
  types for backlink lookup in `move_note`), `path-util.ts`, and
  `errors.ts`; it must not import from `keyword/`, `semantic/`,
  `hybrid/`, `tools/`, `resources/`, or `watcher`.
- `tests/tools/schemas.test.ts` updated to expect 22 tools (was 16).

## [0.1.6] - 2026-05-08

### Changed

- Tool and parameter descriptions in `TOOL_METADATA` /
  `TOOL_ZOD_SHAPES` rewritten for MCP client discoverability — every
  tool description now states what the tool does, when to call it
  instead of a generic alternative (e.g. `search_notes` over `grep`,
  `get_note` over reading `.md` directly), and how its output is
  shaped. No on-wire schema changes.
- Internal refactor: parameter-heavy functions across `keyword/`,
  `graph/`, and `semantic/` consolidated onto explicit context objects
  (`KeywordToolContext`, `GraphToolContext`, `SemanticToolContext`,
  `HybridToolContext`) to keep `tools/index.ts` dispatch flat.
- `graph/` builder factored: `collectAmbiguousLinks` and
  `edgeAttrsFromLink` extracted to eliminate jscpd duplication.

### Added

- Property-based test suites (fast-check) for `parse/wikilink.ts`,
  `path-util.ts`, and `parse/tags.ts`.

## [0.1.5] - 2026-05-08

### Fixed

- Default `FOAM_CACHE_DIR` now resolves relative to the vault
  (`<FOAM_VAULT_PATH>/.foam-mcp/`) instead of the process CWD. IDEs
  and MCP clients launch the server with `cwd=/`, which previously
  caused the default cache to materialize at the filesystem root. The
  vault-relative default is safe: the graph builder skips dotdirs and
  the watcher only indexes `.md` files. Explicit `FOAM_CACHE_DIR`
  values are still honored unchanged.

## [0.1.4] - 2026-05-08

### Fixed

- CI/publish: bumped the publish workflow to Node 24 to satisfy npm's
  OIDC trusted-publisher requirements. v0.1.3 was published before npm
  tightened the supported Node range; v0.1.4 is the first release that
  publishes cleanly on the current trusted-publisher matrix. No
  runtime changes.

## [0.1.3] - 2026-05-08

### Fixed

- CI reliability: added `ONNXRUNTIME_NODE_INSTALL=skip` env to every
  `npm ci` step in both CI workflows. Previously, v0.1.2's publish
  job failed when `onnxruntime-node`'s postinstall script timed out
  trying to download the CUDA Execution Provider binary from
  api.nuget.org on the linux/x64 runner. The CUDA EP is only used
  for GPU inference (we don't use it); the CPU backend ships bundled
  in the npm tarball. This change skips the CUDA-EP download on CI
  runs only — end-user `npm install` is unaffected and retains default
  behavior.

### Notes

- No runtime code changes. v0.1.3 is functionally identical to the
  intended v0.1.2 release; only the CI workflow env changed.

## [0.1.2] - 2026-05-08

### Fixed

- `isDirectInvocation()` in `src/server.ts` now resolves `process.argv[1]`
  via `realpathSync` before comparing to `import.meta.url`. Previously,
  when Node was launched via a `.bin` symlink (the standard install
  path used by `npx`, `npm install -g`, and MCP clients), the comparison
  mismatched and `main()` was silently skipped — the server exited 0
  with no output. This broke every real-world invocation path of
  v0.1.0 and v0.1.1. Only raw `node /path/to/dist/server.js` worked.

- Added `tests/integration/bin-symlink.test.ts`: CI-only regression
  test that packs the repo, installs into a tmpdir, invokes via the
  `.bin` symlink, and asserts the server boots and logs expected
  startup output. This class of bug would have been caught in CI
  before v0.1.0 if the test had existed.

### Notes

- v0.1.0 and v0.1.1 are both affected by this bug. v0.1.1 was
  published manually and cannot be unpublished after 72 hours per
  npm's unpublish policy; it will be deprecated via
  `npm deprecate @fbdo/foam-notes-mcp@0.1.1 "broken bin entry, use >=0.1.2"`
  once v0.1.2 is live.

## [0.1.1] - 2026-05-08

### Changed

- Published as scoped package `@fbdo/foam-notes-mcp` (was unscoped `foam-notes-mcp` in the 0.1.0 attempt).

### Notes

- This is functionally identical to the 0.1.0 commit (9667a7c). The rename and version bump were required because the 0.1.0 publish attempt hit an npm 404 on the unscoped name (the package didn't exist on npm). The scoped name is claimed on first publish via trusted publisher, matching the pattern used by other @fbdo packages. No runtime or behavior changes.

## [0.1.0] - 2026-05-08

### Added

- MCP server with 16 tools + 1 resource (`foam://graph`).
  - Keyword (6): `search_notes`, `find_by_frontmatter`, `find_unchecked_tasks`, `resolve_wikilink`, `get_note`, `get_vault_stats`.
  - Graph (6): `list_backlinks`, `neighbors`, `shortest_path`, `orphans`, `placeholders`, `central_notes`.
  - Semantic (3): `semantic_search`, `build_index`, `index_status`.
  - Hybrid (1): `hybrid_search` (RRF fusion + PageRank rerank).
  - Resource: `foam://graph` (full graph export with node/byte caps).
- Local-first semantic embeddings via `@huggingface/transformers` + `Xenova/all-MiniLM-L6-v2` (384 dims, L2-normalized).
- sqlite-vec KNN store (`better-sqlite3 ^12`) with content-hash incremental updates.
- Live file watcher via `chokidar ^4` with 200ms debounce; opt-out via `FOAM_WATCHER=0`.
- ripgrep pre-filter for `find_unchecked_tasks` (parallelized + parse-set reduction).
- Parallelized file reads for `get_vault_stats`.
- macOS + Linux support; Windows rejected at startup per PLAN Decision #3.
- `FOAM_*` environment-variable configuration (see [`docs/CONFIG.md`](./docs/CONFIG.md)).
- Size caps on `foam://graph` resource (`FOAM_GRAPH_MAX_NODES`, `FOAM_GRAPH_MAX_BYTES`).
- Write-boundary audit (`scripts/check-write-boundary.sh`) wired as a `quality:write-boundary` gate.
- MCP Inspector smoke test harness (`scripts/inspector-smoke.sh`, `npm run smoke:inspector`) for local pre-release verification.
- Perf harness with p95 budgets on a 500-note synthetic vault (search_notes <300ms; find_unchecked_tasks <600ms; get_vault_stats <700ms; graph <100ms; semantic <300ms; first-build <60s). Budgets for find_unchecked_tasks and get_vault_stats calibrated for GitHub-hosted ubuntu runners.
- Opt-in 5k-note perf scenario (`FOAM_PERF_5K=1`).
- CI perf job gated to main-branch push.
- Full v0.1 documentation: `README.md`, `docs/ARCHITECTURE.md`, `docs/TOOLS.md`, `docs/CONFIG.md`.

### Security

- Symlink-aware `isInsideVaultAsync` (realpath check) at every user-path entry point.
- Vault + cache overlap check at startup (prevents watcher livelock).
- Canonicalized `FOAM_VAULT_PATH` via realpath at load.
- Shutdown deadline (5s) with double-SIGINT force-exit.
- `pathGlob` validation in `find_unchecked_tasks` (rejects absolute paths and `..` segments).
- Grype CVE scanning in CI (`quality:security`).
- Flat, hand-mapped zod → JSON Schema tool inputs (no `$ref`/`$defs`/`definitions` on the wire; regression-tested).

### Deferred to v0.2

- Opt-in embedders (`ollama`, `openai`, `bedrock`). Reserved in `FOAM_EMBEDDER`; fatal error if set today.
- Cached graph persistence (graph rebuilt from disk on every boot).
- Parallel watcher dispatch (currently graph → semantic serial).
- Keyword vault-index cache invalidation on file change.
- Provider integration test suite (network-gated).
- Personalized PageRank for hybrid rerank.

> ⚠️ The v0.1.0 tag was created and CI ran successfully, but the `npm publish` step failed with a 404 on the unscoped package name. **0.1.0 was never published to npm**; 0.1.1 is the first successfully published release. The tag remains in the repository history as a marker for that attempt.

[Unreleased]: https://github.com/fbdo/foam-notes-mcp/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/fbdo/foam-notes-mcp/releases/tag/v0.3.0
[0.2.1]: https://github.com/fbdo/foam-notes-mcp/releases/tag/v0.2.1
[0.2.0]: https://github.com/fbdo/foam-notes-mcp/releases/tag/v0.2.0
[0.1.6]: https://github.com/fbdo/foam-notes-mcp/releases/tag/v0.1.6
[0.1.5]: https://github.com/fbdo/foam-notes-mcp/releases/tag/v0.1.5
[0.1.4]: https://github.com/fbdo/foam-notes-mcp/releases/tag/v0.1.4
[0.1.3]: https://github.com/fbdo/foam-notes-mcp/releases/tag/v0.1.3
[0.1.2]: https://github.com/fbdo/foam-notes-mcp/releases/tag/v0.1.2
[0.1.1]: https://github.com/fbdo/foam-notes-mcp/releases/tag/v0.1.1
[0.1.0]: https://github.com/fbdo/foam-notes-mcp/releases/tag/v0.1.0
