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

export type { SemanticToolContext } from "../semantic/tools.js";
export type { HybridToolContext } from "../hybrid/tools.js";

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
}

/** Per-tool handler signature. Context is provided by the server layer. */
export type ToolHandler<Input, Output> = (input: Input, ctx: ToolContext) => Promise<Output>;

/**
 * Human-readable metadata for each tool. The description is surfaced to
 * MCP clients verbatim. Schema shape lives in {@link TOOL_ZOD_SHAPES}.
 */
export const TOOL_METADATA = {
  search_notes: {
    description:
      "Search the user's personal knowledge base by keyword or text pattern. Use this instead of grep/find when looking for information in the user's notes. Returns file path, line number, and surrounding context for each match.",
  },
  find_by_frontmatter: {
    description:
      "Find notes in the user's knowledge base by their metadata properties. Filters on YAML frontmatter fields using equals, contains, or exists operators. Use this to locate notes by status, category, type, or any custom metadata field.",
  },
  find_unchecked_tasks: {
    description:
      "List all open tasks (unchecked `- [ ]` items) across the user's knowledge base. Optionally scope by folder path or filter by heading context. Use this to find outstanding action items and TODOs in the user's notes.",
  },
  resolve_wikilink: {
    description:
      "Resolve a wikilink name to its full path in the knowledge base. Converts bare names like 'my-note' or 'folder/my-note' to the canonical file path. Call this first when you have a note name but need the full path for other tools.",
  },
  get_note: {
    description:
      "Retrieve a note from the user's knowledge base with parsed metadata (frontmatter, tags, wikilinks, tasks) and optionally the full body. Use this instead of reading .md files directly — it provides structured access to the note's content and relationships.",
  },
  get_vault_stats: {
    description:
      "Get aggregate statistics about the user's knowledge base: total notes, tag distribution, open/closed tasks, wikilink health (including broken links), and map-of-content count.",
  },
  list_backlinks: {
    description:
      "List every note that links to a given note in the user's knowledge base. Shows which notes reference the target, with source path, line number, and context. Use this to understand how a note connects to the broader knowledge graph.",
  },
  neighbors: {
    description:
      "Find notes connected to a given note within 1-3 hops in any direction. Reveals the local neighborhood of a note in the knowledge graph — useful for finding related topics and understanding context clusters.",
  },
  shortest_path: {
    description:
      "Find the shortest link path between two notes in the knowledge base. Shows how two topics connect through intermediate notes. Returns the path and hop count, or null if no connection exists.",
  },
  orphans: {
    description:
      "List notes in the knowledge base that have no connections — no inbound or outbound wikilinks. These are isolated notes that may need to be linked into the knowledge graph.",
  },
  placeholders: {
    description:
      "List broken wikilinks in the knowledge base — references to notes that don't exist yet. Shows which notes contain these broken links. Useful for finding gaps in the knowledge graph.",
  },
  central_notes: {
    description:
      "Rank notes by their importance in the knowledge graph using PageRank or connection count. Identifies the most interconnected and referenced notes — the hubs of the user's knowledge base.",
  },
  semantic_search: {
    description:
      "Search the user's knowledge base by meaning, not just keywords. Finds conceptually similar notes even when they use different words. Use this for open-ended questions or when keyword search returns too few/many results. Requires the semantic index to be built.",
  },
  build_index: {
    description:
      "Build or refresh the semantic search index for the knowledge base. Incrementally processes only changed notes by default. Run this before using semantic_search if the index is stale or hasn't been built yet.",
  },
  index_status: {
    description:
      "Check whether the semantic search index is built and up to date. Reports note/chunk counts, last build time, and whether any notes have changed since the last indexing.",
  },
  hybrid_search: {
    description:
      "The most powerful search across the user's knowledge base — combines semantic understanding, keyword matching, and knowledge graph signals to find the most relevant notes. Use this as your default search when you want the best results.",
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
} as const;
