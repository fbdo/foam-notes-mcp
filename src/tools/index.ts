/**
 * MCP tool registry.
 *
 * `TOOL_ZOD_SHAPES` is the single source of truth for each tool's input
 * contract. `McpServer.registerTool` consumes the raw shape directly and
 * derives a flat JSON Schema for `tools/list`; the shape is also used to
 * validate `tools/call` input before the handler runs.
 *
 * `TOOL_METADATA` holds out-of-band, non-schema information (currently
 * just the human-readable description). It is kept separate from the
 * zod shapes so that schema invariants can be asserted without coupling
 * to prose.
 *
 * The on-wire "no $ref / $defs / definitions" invariant that originally
 * motivated PLAN decision #20 is guarded by
 * `tests/tools/wire-schemas.test.ts`, which exercises the same
 * `tools/list` code path an MCP client would see.
 *
 * This module MAY import from `keyword/` and `graph/`. It MUST NOT import
 * from `server.ts` or from any future feature layer.
 */

import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import {
  findByFrontmatter,
  findUncheckedTasks,
  getNote,
  getVaultStats,
  resolveWikilinkTool,
  searchNotes,
  type FindByFrontmatterInput,
  type FindUncheckedTasksInput,
  type GetNoteInput,
  type GetVaultStatsInput,
  type KeywordToolContext,
  type NoteContent,
  type NoteRef,
  type ResolveResponse,
  type ResolveWikilinkInput,
  type SearchNotesInput,
  type SearchResult,
  type TaskResult,
  type VaultStats,
} from "../keyword/tools.js";
import {
  centralNotes,
  listBacklinks,
  neighbors,
  orphans,
  placeholders,
  shortestPath,
  type CentralNotesInput,
  type CentralNotesOutput,
  type GraphToolContext,
  type ListBacklinksInput,
  type ListBacklinksOutput,
  type NeighborsInput,
  type NeighborsOutput,
  type OrphansInput,
  type OrphansOutput,
  type PlaceholdersInput,
  type PlaceholdersOutput,
  type ShortestPathInput,
  type ShortestPathOutput,
} from "../graph/tools.js";
import {
  indexStatus,
  runBuildIndex,
  semanticSearch,
  type BuildIndexInput,
  type BuildIndexOutput,
  type IndexStatusInput,
  type IndexStatusOutput,
  type SemanticSearchInput,
  type SemanticSearchOutput,
  type SemanticToolContext,
} from "../semantic/tools.js";
import {
  hybridSearch,
  type HybridSearchInput,
  type HybridSearchOutput,
  type HybridToolContext,
} from "../hybrid/tools.js";
import {
  appendToNote,
  createNote,
  deleteFolder,
  deleteNote,
  editNote,
  editNoteSection,
  moveFolder,
  moveNote,
  updateFrontmatter,
  type AppendToNoteInput,
  type AppendToNoteOutput,
  type CreateNoteInput,
  type CreateNoteOutput,
  type DeleteFolderInput,
  type DeleteFolderOutput,
  type DeleteNoteInput,
  type DeleteNoteOutput,
  type EditNoteInput,
  type EditNoteOutput,
  type EditNoteSectionInput,
  type EditNoteSectionOutput,
  type MoveFolderInput,
  type MoveFolderOutput,
  type MoveNoteInput,
  type MoveNoteOutput,
  type UpdateFrontmatterInput,
  type UpdateFrontmatterOutput,
  type WriteToolContext,
} from "../write/tools.js";

export type { SemanticToolContext } from "../semantic/tools.js";
export type { HybridToolContext } from "../hybrid/tools.js";
export type { WriteToolContext } from "../write/tools.js";

/**
 * Combined context for tool handlers. The server builds all sub-contexts
 * once at startup and passes this widened shape into every dispatch.
 * Keyword tools consume `ctx.keyword`; graph tools consume `ctx.graph`;
 * semantic tools consume `ctx.semantic`; hybrid tools consume `ctx.hybrid`.
 */
export interface ToolContext {
  readonly keyword: KeywordToolContext;
  readonly graph: GraphToolContext;
  readonly semantic: SemanticToolContext;
  readonly hybrid: HybridToolContext;
  readonly write: WriteToolContext;
}

/** Per-tool handler signature. Context is provided by the server layer. */
export type ToolHandler<Input, Output> = (input: Input, ctx: ToolContext) => Promise<Output>;

/**
 * Annotation hints surfaced to MCP clients. All vault operations are local —
 * the on-disk vault is a closed world from the protocol's perspective — so
 * `openWorldHint: false` applies to every tool. Read tools set
 * `readOnlyHint: true`; the SDK ignores destructive/idempotent hints when
 * `readOnlyHint` is true, so they are omitted there for clarity.
 *
 * For write tools, `idempotentHint: true` is reserved for operations whose
 * second invocation with the same input produces the same vault state as
 * the first (full-content rewrite, deterministic merge, deterministic index
 * rebuild). Operations that fail or change behavior on a repeat call
 * (find-and-replace, delete, move, append) are NOT idempotent.
 */
const READ_HINTS: ToolAnnotations = {
  readOnlyHint: true,
  openWorldHint: false,
};

const WRITE_HINTS = (destructiveHint: boolean, idempotentHint: boolean): ToolAnnotations => ({
  readOnlyHint: false,
  destructiveHint,
  idempotentHint,
  openWorldHint: false,
});

/**
 * Human-readable metadata for each tool. The description is surfaced to
 * MCP clients verbatim. `annotations` are tool-behavior hints (per the MCP
 * tool annotations spec) — clients SHOULD treat them as advisory, not
 * authoritative. Schema shape lives in {@link TOOL_ZOD_SHAPES}.
 */
export const TOOL_METADATA = {
  search_notes: {
    description:
      "Search the user's personal knowledge base by keyword or text pattern. Use this instead of grep/find when looking for information in the user's notes. Returns file path, line number, and surrounding context for each match.",
    annotations: READ_HINTS,
  },
  find_by_frontmatter: {
    description:
      "Find notes in the user's knowledge base by their metadata properties. Filters on YAML frontmatter fields using equals, contains, or exists operators. Use this to locate notes by status, category, type, or any custom metadata field.",
    annotations: READ_HINTS,
  },
  find_unchecked_tasks: {
    description:
      "List all open tasks (unchecked `- [ ]` items) across the user's knowledge base. Optionally scope by folder path or filter by heading context. Use this to find outstanding action items and TODOs in the user's notes.",
    annotations: READ_HINTS,
  },
  resolve_wikilink: {
    description:
      "Resolve a wikilink name to its full path in the knowledge base. Converts bare names like 'my-note' or 'folder/my-note' to the canonical file path. Call this first when you have a note name but need the full path for other tools.",
    annotations: READ_HINTS,
  },
  get_note: {
    description:
      "Retrieve a note from the user's knowledge base with parsed metadata (frontmatter, tags, wikilinks, tasks) and optionally the full body. Use this instead of reading .md files directly — it provides structured access to the note's content and relationships.",
    annotations: READ_HINTS,
  },
  get_vault_stats: {
    description:
      "Get aggregate statistics about the user's knowledge base: total notes, tag distribution, open/closed tasks, wikilink health (including broken links), and map-of-content count.",
    annotations: READ_HINTS,
  },
  list_backlinks: {
    description:
      "List every note that links to a given note in the user's knowledge base. Shows which notes reference the target, with source path, line number, and context. Use this to understand how a note connects to the broader knowledge graph.",
    annotations: READ_HINTS,
  },
  neighbors: {
    description:
      "Find notes connected to a given note within 1-3 hops in any direction. Reveals the local neighborhood of a note in the knowledge graph — useful for finding related topics and understanding context clusters.",
    annotations: READ_HINTS,
  },
  shortest_path: {
    description:
      "Find the shortest link path between two notes in the knowledge base. Shows how two topics connect through intermediate notes. Returns the path and hop count, or null if no connection exists.",
    annotations: READ_HINTS,
  },
  orphans: {
    description:
      "List notes in the knowledge base that have no connections — no inbound or outbound wikilinks. These are isolated notes that may need to be linked into the knowledge graph.",
    annotations: READ_HINTS,
  },
  placeholders: {
    description:
      "List broken wikilinks in the knowledge base — references to notes that don't exist yet. Shows which notes contain these broken links. Useful for finding gaps in the knowledge graph.",
    annotations: READ_HINTS,
  },
  central_notes: {
    description:
      "Rank notes by their importance in the knowledge graph using PageRank or connection count. Identifies the most interconnected and referenced notes — the hubs of the user's knowledge base.",
    annotations: READ_HINTS,
  },
  semantic_search: {
    description:
      "Search the user's knowledge base by meaning, not just keywords. Finds conceptually similar notes even when they use different words. Use this for open-ended questions or when keyword search returns too few/many results. Requires the semantic index to be built.",
    annotations: READ_HINTS,
  },
  build_index: {
    description:
      "Build or refresh the semantic search index for the knowledge base. Incrementally processes only changed notes by default. Run this before using semantic_search if the index is stale or hasn't been built yet.",
    // Writes the semantic sqlite index, not the vault. Re-running with the
    // same vault state is safe (incremental, idempotent), and the index can
    // always be rebuilt from scratch — no destructive vault impact.
    annotations: WRITE_HINTS(false, true),
  },
  index_status: {
    description:
      "Check whether the semantic search index is built and up to date. Reports note/chunk counts, last build time, and whether any notes have changed since the last indexing.",
    annotations: READ_HINTS,
  },
  hybrid_search: {
    description:
      "The most powerful search across the user's knowledge base — combines semantic understanding, keyword matching, and knowledge graph signals to find the most relevant notes. Use this as your default search when you want the best results.",
    annotations: READ_HINTS,
  },
  create_note: {
    description:
      "Create a new note in the user's knowledge base. Provide the path (relative to knowledge base root, ending in .md) and markdown content. Creates parent folders if needed. Use this instead of writing files directly — it ensures the note is tracked in the knowledge graph.",
    // Non-destructive (fails if file exists rather than overwriting), and
    // not idempotent (the second call with the same input fails).
    annotations: WRITE_HINTS(false, false),
  },
  edit_note: {
    description:
      "Replace the content of an existing note in the user's knowledge base. Provide the full new content — this overwrites the entire note. Use this instead of editing .md files directly to ensure knowledge graph consistency.",
    // Full overwrite — destructive (replaces existing body) but idempotent
    // (same content yields the same final state on repeat calls).
    annotations: WRITE_HINTS(true, true),
  },
  edit_note_section: {
    description:
      "Patch an existing note by exact-string find-and-replace. Provide oldText (must appear in the note) and newText (replacement, may be empty to delete). By default oldText must appear exactly once; pass replaceAll: true to replace every occurrence. Prefer this over edit_note when changing only part of a note — it avoids re-sending the whole body and is safer under concurrent edits.",
    // Destructive (replaces matched range) and not idempotent (second call
    // fails because oldText is no longer present).
    annotations: WRITE_HINTS(true, false),
  },
  delete_note: {
    description:
      "Remove a note from the user's knowledge base. Returns a list of other notes whose wikilinks now point to a non-existent target (broken links created by the deletion). Use this instead of deleting files directly.",
    annotations: WRITE_HINTS(true, false),
  },
  move_note: {
    description:
      "Move or rename a note in the user's knowledge base. Automatically updates all wikilinks across other notes that reference it, maintaining link integrity. Use this instead of filesystem move — it preserves knowledge graph connections.",
    annotations: WRITE_HINTS(true, false),
  },
  move_folder: {
    description:
      "Move or rename a folder inside the user's knowledge base. Relocates every note in the subtree and rewrites path-prefixed wikilinks (e.g. `[[01-Projects/foo]]`) in notes outside the moved folder; bare-basename wikilinks (`[[foo]]`) are left alone because the resolver still finds them. Use this instead of filesystem mv to keep cross-folder references valid.",
    annotations: WRITE_HINTS(true, false),
  },
  delete_folder: {
    description:
      "Recursively delete a folder from the user's knowledge base. Requires recursive: true to confirm subtree deletion. Returns the inbound wikilinks that became broken — references from notes OUTSIDE the deleted folder, with their source path, line, and the deleted target. The agent decides how to repair each broken link (usually via edit_note_section). Intra-folder links are co-deleted and not reported.",
    annotations: WRITE_HINTS(true, false),
  },
  update_frontmatter: {
    description:
      "Update the YAML metadata of a note without changing its body content. Deep-merges new fields with existing frontmatter by default, or replaces entirely with merge:false. Use this to update tags, status, dates, or any metadata property.",
    // Destructive (overwrites existing frontmatter fields) but idempotent
    // (deep-merge / replace with the same `data` yields the same result).
    annotations: WRITE_HINTS(true, true),
  },
  append_to_note: {
    description:
      "Append content to the end of an existing note. Useful for adding entries to daily logs, inboxes, or running lists without needing to read and rewrite the full note.",
    // Each call grows the note — not idempotent.
    annotations: WRITE_HINTS(true, false),
  },
} as const;

/**
 * Dispatch map. Each entry is a handler accepting the typed input for its
 * tool and a shared {@link ToolContext}. `server.ts` looks up the handler
 * by name; `McpServer` validates input against the zod shape before the
 * handler runs, so handlers see an already-parsed value.
 *
 * Inputs are typed per-entry; the shared map-type erases them to a permissive
 * shape so consumers can index by string. Each handler still enforces its
 * own input validation internally (the schema is the first line of defense).
 * Keyword handlers receive `ctx.keyword`; graph handlers receive `ctx.graph`.
 */
export const TOOL_HANDLERS: {
  readonly search_notes: ToolHandler<SearchNotesInput, SearchResult[]>;
  readonly find_by_frontmatter: ToolHandler<FindByFrontmatterInput, NoteRef[]>;
  readonly find_unchecked_tasks: ToolHandler<FindUncheckedTasksInput, TaskResult[]>;
  readonly resolve_wikilink: ToolHandler<ResolveWikilinkInput, ResolveResponse>;
  readonly get_note: ToolHandler<GetNoteInput, NoteContent>;
  readonly get_vault_stats: ToolHandler<GetVaultStatsInput, VaultStats>;
  readonly list_backlinks: ToolHandler<ListBacklinksInput, ListBacklinksOutput>;
  readonly neighbors: ToolHandler<NeighborsInput, NeighborsOutput>;
  readonly shortest_path: ToolHandler<ShortestPathInput, ShortestPathOutput>;
  readonly orphans: ToolHandler<OrphansInput, OrphansOutput>;
  readonly placeholders: ToolHandler<PlaceholdersInput, PlaceholdersOutput>;
  readonly central_notes: ToolHandler<CentralNotesInput, CentralNotesOutput>;
  readonly semantic_search: ToolHandler<SemanticSearchInput, SemanticSearchOutput>;
  readonly build_index: ToolHandler<BuildIndexInput, BuildIndexOutput>;
  readonly index_status: ToolHandler<IndexStatusInput, IndexStatusOutput>;
  readonly hybrid_search: ToolHandler<HybridSearchInput, HybridSearchOutput>;
  readonly create_note: ToolHandler<CreateNoteInput, CreateNoteOutput>;
  readonly edit_note: ToolHandler<EditNoteInput, EditNoteOutput>;
  readonly edit_note_section: ToolHandler<EditNoteSectionInput, EditNoteSectionOutput>;
  readonly delete_note: ToolHandler<DeleteNoteInput, DeleteNoteOutput>;
  readonly move_note: ToolHandler<MoveNoteInput, MoveNoteOutput>;
  readonly move_folder: ToolHandler<MoveFolderInput, MoveFolderOutput>;
  readonly delete_folder: ToolHandler<DeleteFolderInput, DeleteFolderOutput>;
  readonly update_frontmatter: ToolHandler<UpdateFrontmatterInput, UpdateFrontmatterOutput>;
  readonly append_to_note: ToolHandler<AppendToNoteInput, AppendToNoteOutput>;
} = {
  search_notes: (input, ctx) => searchNotes(input, ctx.keyword),
  find_by_frontmatter: (input, ctx) => findByFrontmatter(input, ctx.keyword),
  find_unchecked_tasks: (input, ctx) => findUncheckedTasks(input, ctx.keyword),
  resolve_wikilink: (input, ctx) => resolveWikilinkTool(input, ctx.keyword),
  get_note: (input, ctx) => getNote(input, ctx.keyword),
  get_vault_stats: (input, ctx) => getVaultStats(input, ctx.keyword),
  list_backlinks: (input, ctx) => listBacklinks(input, ctx.graph),
  neighbors: (input, ctx) => neighbors(input, ctx.graph),
  shortest_path: (input, ctx) => shortestPath(input, ctx.graph),
  orphans: (input, ctx) => orphans(input, ctx.graph),
  placeholders: (input, ctx) => placeholders(input, ctx.graph),
  central_notes: (input, ctx) => centralNotes(input, ctx.graph),
  // Semantic tools dispatch into `ctx.semantic`. Note: `build_index`'s
  // progress callback is wired at the server layer (not here) — the
  // generic handler signature doesn't carry a progress hook. The server
  // registers `build_index` out of the generic loop so it can adapt the
  // MCP progress token into an SDK-agnostic `onProgress` callback.
  semantic_search: (input, ctx) => semanticSearch(input, ctx.semantic),
  build_index: (input, ctx) => runBuildIndex(input, ctx.semantic),
  index_status: (_input, ctx) => indexStatus({}, ctx.semantic),
  hybrid_search: (input, ctx) => hybridSearch(input, ctx.hybrid),
  create_note: (input, ctx) => createNote(input, ctx.write),
  edit_note: (input, ctx) => editNote(input, ctx.write),
  edit_note_section: (input, ctx) => editNoteSection(input, ctx.write),
  delete_note: (input, ctx) => deleteNote(input, ctx.write),
  move_note: (input, ctx) => moveNote(input, ctx.write),
  move_folder: (input, ctx) => moveFolder(input, ctx.write),
  delete_folder: (input, ctx) => deleteFolder(input, ctx.write),
  update_frontmatter: (input, ctx) => updateFrontmatter(input, ctx.write),
  append_to_note: (input, ctx) => appendToNote(input, ctx.write),
} as const;

const NOTE_PATH_DESC =
  "Vault-relative path to the note including .md extension (e.g. 'projects/my-note.md'). Use resolve_wikilink to convert a bare name to a path.";

/**
 * Zod raw shapes for each tool's input schema. Single source of truth for
 * schema shape: `McpServer.registerTool` consumes these directly and
 * derives the flat JSON Schema advertised via `tools/list`.
 *
 * A "raw shape" is a plain object whose values are zod schemas (not a
 * full `z.object(...)`). `McpServer` wraps each shape with `z.object(...)`
 * internally, validates `tools/call` input against it, and converts it to
 * JSON Schema for the wire. The test in `tests/tools/wire-schemas.test.ts`
 * pins the invariant that no `$ref` / `$defs` / `definitions` appear in
 * that derived schema (PLAN decision #20).
 *
 * Fields NOT wrapped in `.optional()` are required.
 */
export const TOOL_ZOD_SHAPES = {
  search_notes: {
    query: z.string().min(1).describe("Text pattern to search for (ripgrep syntax)."),
    limit: z.number().int().min(0).optional().describe("Maximum number of matches to return."),
    contextLines: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Number of surrounding context lines per match."),
  },
  find_by_frontmatter: {
    key: z.string().min(1),
    value: z.union([z.string(), z.number(), z.boolean()]).optional(),
    operator: z.enum(["equals", "contains", "exists"]).optional(),
  },
  find_unchecked_tasks: {
    pathGlob: z.string().optional(),
    headingFilter: z.string().optional(),
  },
  resolve_wikilink: {
    target: z
      .string()
      .min(1)
      .describe(
        "Wikilink target to resolve — accepts bare names (e.g. 'my-note'), paths ('folder/my-note'), or names with .md extension. Returns the canonical vault path.",
      ),
  },
  get_note: {
    path: z.string().min(1).describe(NOTE_PATH_DESC),
    includeBody: z.boolean().optional().describe("If true, include the markdown body content."),
  },
  get_vault_stats: {},
  list_backlinks: {
    note: z.string().min(1).describe(NOTE_PATH_DESC),
  },
  neighbors: {
    note: z.string().min(1).describe(NOTE_PATH_DESC),
    depth: z.number().int().min(1).max(3).optional().describe("BFS traversal depth (1-3)."),
    direction: z
      .enum(["out", "in", "both"])
      .optional()
      .describe("Edge direction: 'out' (links from note), 'in' (links to note), or 'both'."),
  },
  shortest_path: {
    from: z.string().min(1).describe(NOTE_PATH_DESC),
    to: z.string().min(1).describe(NOTE_PATH_DESC),
    max_hops: z.number().int().min(1).optional().describe("Maximum path length (default 6)."),
  },
  orphans: {},
  placeholders: {},
  central_notes: {
    algorithm: z.enum(["pagerank", "degree"]),
    limit: z.number().int().min(1).optional(),
    folder: z.string().optional(),
  },
  semantic_search: {
    query: z.string().min(1),
    limit: z.number().int().min(1).optional(),
    folder: z.string().optional(),
    tags: z.array(z.string()).optional(),
    min_score: z.number().min(-1).max(1).optional(),
  },
  build_index: {
    force: z.boolean().optional(),
  },
  index_status: {},
  hybrid_search: {
    query: z.string().min(1),
    limit: z.number().int().min(1).optional(),
    weights: z
      .object({
        sem: z.number().min(0).optional(),
        kw: z.number().min(0).optional(),
        graph: z.number().min(0).optional(),
      })
      .optional(),
    min_score: z.number().optional(),
    sources: z
      .object({
        semantic: z.boolean().optional(),
        keyword: z.boolean().optional(),
      })
      .optional(),
  },
  create_note: {
    path: z
      .string()
      .min(1)
      .describe(
        "Vault-relative path for the new note (must end in .md). Parent directories are created automatically.",
      ),
    content: z
      .string()
      .describe("Full markdown content for the note (may include YAML frontmatter)."),
  },
  edit_note: {
    path: z.string().min(1).describe(NOTE_PATH_DESC),
    content: z.string().describe("Complete new markdown content (replaces entire file)."),
  },
  edit_note_section: {
    path: z.string().min(1).describe(NOTE_PATH_DESC),
    oldText: z
      .string()
      .min(1)
      .describe(
        "Exact substring to replace; must appear in the note. Default: must appear exactly once.",
      ),
    newText: z.string().describe("Replacement content. May be empty to delete the matched range."),
    replaceAll: z
      .boolean()
      .optional()
      .describe("If true, replace every occurrence of oldText (default false)."),
  },
  delete_note: {
    path: z.string().min(1).describe(NOTE_PATH_DESC),
  },
  move_note: {
    oldPath: z
      .string()
      .min(1)
      .describe("Current vault-relative path of the note (must end in .md)."),
    newPath: z
      .string()
      .min(1)
      .describe(
        "Desired vault-relative path (must end in .md). Parent directories are created automatically.",
      ),
  },
  move_folder: {
    oldPath: z
      .string()
      .min(1)
      .describe("Current vault-relative folder path (must NOT end in .md)."),
    newPath: z
      .string()
      .min(1)
      .describe(
        "Desired vault-relative folder path (must NOT end in .md). Parent directories are created automatically.",
      ),
  },
  delete_folder: {
    path: z.string().min(1).describe("Vault-relative folder path to delete (must NOT end in .md)."),
    recursive: z
      .boolean()
      .describe("Required. Must be true to delete a non-empty folder; explicit confirmation."),
  },
  update_frontmatter: {
    path: z.string().min(1).describe(NOTE_PATH_DESC),
    data: z
      .record(z.string(), z.unknown())
      .describe("Frontmatter fields to set (key-value pairs)."),
    merge: z
      .boolean()
      .optional()
      .describe(
        "If true (default), deep-merge with existing frontmatter. If false, replace entirely.",
      ),
  },
  append_to_note: {
    path: z.string().min(1).describe(NOTE_PATH_DESC),
    content: z.string().describe("Content to append (a newline is prepended automatically)."),
  },
} as const;
