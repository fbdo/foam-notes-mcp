# Knowledge Management MCP — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transform foam-notes-mcp from read-only to a full knowledge management MCP server with improved tool discoverability and 6 new write tools.

**Architecture:** New `src/write/` layer parallel to existing feature layers. Write tools handle create/edit/delete/move/update-frontmatter/append operations with path safety via `isInsideVaultAsync`. The `move_note` tool auto-updates wikilinks via a dedicated `link-updater.ts` module that queries the graph for backlinks and rewrites references in-place. Existing chokidar watcher handles graph/semantic consistency automatically.

**Tech Stack:** TypeScript (ES2022), zod (schemas), gray-matter (frontmatter), graphology (backlink queries), node:fs/promises (file operations), vitest (testing)

---

## File Map

| Action | Path                                 | Responsibility                                                        |
| ------ | ------------------------------------ | --------------------------------------------------------------------- |
| Modify | `src/tools/index.ts`                 | Update 16 descriptions, add 6 write tool schemas/handlers/metadata    |
| Create | `src/write/tools.ts`                 | Write tool handlers: create, edit, delete, append, update_frontmatter |
| Create | `src/write/link-updater.ts`          | Wikilink rewrite logic for move_note                                  |
| Modify | `src/server.ts`                      | Build WriteToolContext, pass into ToolContext                         |
| Modify | `.dependency-cruiser.cjs`            | Add write/ layer rules                                                |
| Modify | `scripts/check-write-boundary.sh`    | Expand ALLOWED array                                                  |
| Create | `tests/write/tools.contract.test.ts` | Unit/contract tests for write tools                                   |
| Create | `tests/write/link-updater.test.ts`   | Unit tests for link rewrite logic                                     |
| Modify | `tests/tools/wire-schemas.test.ts`   | Update tool count assertion + add VALID_INPUTS entries                |

---

### Task 1: Rewrite Tool Descriptions

**Files:**

- Modify: `src/tools/index.ts:109-174`

- [ ] **Step 1: Update TOOL_METADATA descriptions**

Replace the entire `TOOL_METADATA` object with descriptions that communicate domain context and preference over filesystem tools:

```typescript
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
```

- [ ] **Step 2: Run tests to verify descriptions don't break anything**

Run: `npm run typecheck && npm test -- tests/tools/`
Expected: All pass (descriptions are informational strings, no schema changes)

- [ ] **Step 3: Commit**

```bash
git add src/tools/index.ts
git commit -m "docs: rewrite tool descriptions for agent discoverability

Frame all 16 tools as the preferred interface to the user's personal
knowledge base. Descriptions now lead with domain context and explicitly
signal preference over filesystem tools (grep/find/cat)."
```

---

### Task 2: Create Write Tool Handlers (create, edit, delete, append, update_frontmatter)

**Files:**

- Create: `src/write/tools.ts`

- [ ] **Step 1: Write the failing test for create_note**

Create `tests/write/tools.contract.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFileSync, mkdirSync } from "node:fs";
import { DirectedGraph } from "graphology";

import {
  createNote,
  editNote,
  deleteNote,
  appendToNote,
  updateFrontmatter,
  type WriteToolContext,
} from "../../src/write/tools.js";
import type { EdgeAttrs, GraphNodeAttrs } from "../../src/graph/builder.js";
import { ToolValidationError } from "../../src/errors.js";

let tmpVault: string;
let ctx: WriteToolContext;

beforeEach(() => {
  tmpVault = mkdtempSync(join(tmpdir(), "foam-write-test-"));
  const graph = new DirectedGraph<GraphNodeAttrs, EdgeAttrs>();
  ctx = { vaultPath: tmpVault, graph };
});

afterEach(() => {
  rmSync(tmpVault, { recursive: true, force: true });
});

describe("create_note", () => {
  it("creates a new .md file with given content", async () => {
    const result = await createNote({ path: "hello.md", content: "# Hello\n\nWorld" }, ctx);
    expect(result.created).toBe(true);
    expect(result.path).toContain("hello.md");
    const onDisk = readFileSync(join(tmpVault, "hello.md"), "utf8");
    expect(onDisk).toBe("# Hello\n\nWorld");
  });

  it("creates intermediate directories", async () => {
    const result = await createNote({ path: "deep/nested/note.md", content: "content" }, ctx);
    expect(result.created).toBe(true);
    expect(existsSync(join(tmpVault, "deep/nested/note.md"))).toBe(true);
  });

  it("rejects path without .md extension", async () => {
    await expect(createNote({ path: "readme.txt", content: "x" }, ctx)).rejects.toThrow(
      ToolValidationError,
    );
  });

  it("rejects path that escapes vault", async () => {
    await expect(createNote({ path: "../escape.md", content: "x" }, ctx)).rejects.toThrow(
      ToolValidationError,
    );
  });

  it("rejects if file already exists", async () => {
    writeFileSync(join(tmpVault, "existing.md"), "old");
    await expect(createNote({ path: "existing.md", content: "new" }, ctx)).rejects.toThrow(
      ToolValidationError,
    );
  });
});

describe("edit_note", () => {
  it("overwrites existing file content", async () => {
    writeFileSync(join(tmpVault, "target.md"), "old content");
    const result = await editNote({ path: "target.md", content: "new content" }, ctx);
    expect(result.updated).toBe(true);
    expect(readFileSync(join(tmpVault, "target.md"), "utf8")).toBe("new content");
  });

  it("rejects if file does not exist", async () => {
    await expect(editNote({ path: "missing.md", content: "x" }, ctx)).rejects.toThrow(
      ToolValidationError,
    );
  });
});

describe("delete_note", () => {
  it("removes the file and returns empty brokenLinks when no backlinks", async () => {
    writeFileSync(join(tmpVault, "doomed.md"), "# Doomed");
    const result = await deleteNote({ path: "doomed.md" }, ctx);
    expect(result.deleted).toBe(true);
    expect(existsSync(join(tmpVault, "doomed.md"))).toBe(false);
    expect(result.brokenLinks).toEqual([]);
  });

  it("rejects if file does not exist", async () => {
    await expect(deleteNote({ path: "ghost.md" }, ctx)).rejects.toThrow(ToolValidationError);
  });

  it("reports broken links from graph backlinks", async () => {
    const graph = new DirectedGraph<GraphNodeAttrs, EdgeAttrs>();
    const targetPath = join(tmpVault, "target.md");
    const sourcePath = join(tmpVault, "source.md");
    graph.addNode(targetPath, {
      type: "note",
      folder: ".",
      title: "Target",
      basename: "target",
      tags: [],
      frontmatter: {},
      isMoc: false,
    });
    graph.addNode(sourcePath, {
      type: "note",
      folder: ".",
      title: "Source",
      basename: "source",
      tags: [],
      frontmatter: {},
      isMoc: false,
    });
    graph.addEdge(sourcePath, targetPath, { line: 3, column: 1 });
    writeFileSync(targetPath, "# Target");
    writeFileSync(sourcePath, "# Source\n\n[[target]]");

    const ctxWithGraph: WriteToolContext = { vaultPath: tmpVault, graph };
    const result = await deleteNote({ path: "target.md" }, ctxWithGraph);
    expect(result.deleted).toBe(true);
    expect(result.brokenLinks).toEqual([{ source: sourcePath, line: 3 }]);
  });
});

describe("append_to_note", () => {
  it("appends content with leading newline", async () => {
    writeFileSync(join(tmpVault, "log.md"), "# Log\n\nEntry 1");
    const result = await appendToNote({ path: "log.md", content: "Entry 2" }, ctx);
    expect(result.appended).toBe(true);
    expect(readFileSync(join(tmpVault, "log.md"), "utf8")).toBe("# Log\n\nEntry 1\nEntry 2");
  });

  it("rejects if file does not exist", async () => {
    await expect(appendToNote({ path: "missing.md", content: "x" }, ctx)).rejects.toThrow(
      ToolValidationError,
    );
  });
});

describe("update_frontmatter", () => {
  it("merges new fields into existing frontmatter", async () => {
    writeFileSync(join(tmpVault, "meta.md"), "---\ntitle: Original\ntags: [a]\n---\n# Body");
    const result = await updateFrontmatter(
      { path: "meta.md", data: { status: "done", tags: ["a", "b"] } },
      ctx,
    );
    expect(result.updated).toBe(true);
    expect(result.frontmatter.title).toBe("Original");
    expect(result.frontmatter.status).toBe("done");
    expect(result.frontmatter.tags).toEqual(["a", "b"]);
    const onDisk = readFileSync(join(tmpVault, "meta.md"), "utf8");
    expect(onDisk).toContain("title: Original");
    expect(onDisk).toContain("status: done");
    expect(onDisk).toContain("# Body");
  });

  it("replaces frontmatter entirely when merge is false", async () => {
    writeFileSync(join(tmpVault, "replace.md"), "---\ntitle: Old\nextra: value\n---\n# Body");
    const result = await updateFrontmatter(
      { path: "replace.md", data: { title: "New" }, merge: false },
      ctx,
    );
    expect(result.frontmatter).toEqual({ title: "New" });
    const onDisk = readFileSync(join(tmpVault, "replace.md"), "utf8");
    expect(onDisk).not.toContain("extra");
  });

  it("adds frontmatter to a note that has none", async () => {
    writeFileSync(join(tmpVault, "bare.md"), "# Just a heading\n\nBody text");
    const result = await updateFrontmatter({ path: "bare.md", data: { title: "Bare" } }, ctx);
    expect(result.frontmatter.title).toBe("Bare");
    const onDisk = readFileSync(join(tmpVault, "bare.md"), "utf8");
    expect(onDisk).toMatch(/^---\n/);
    expect(onDisk).toContain("# Just a heading");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/write/tools.contract.test.ts`
Expected: FAIL — module `../../src/write/tools.js` does not exist

- [ ] **Step 3: Implement src/write/tools.ts**

```typescript
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve as resolvePath } from "node:path";
import type { DirectedGraph } from "graphology";
import matter from "gray-matter";

import { ToolValidationError } from "../errors.js";
import { isInsideVaultAsync } from "../path-util.js";
import type { EdgeAttrs, GraphNodeAttrs } from "../graph/builder.js";

export interface WriteToolContext {
  readonly vaultPath: string;
  readonly graph: DirectedGraph<GraphNodeAttrs, EdgeAttrs>;
}

export interface CreateNoteInput {
  readonly path: string;
  readonly content: string;
}

export interface CreateNoteOutput {
  readonly created: true;
  readonly path: string;
}

export interface EditNoteInput {
  readonly path: string;
  readonly content: string;
}

export interface EditNoteOutput {
  readonly updated: true;
  readonly path: string;
}

export interface DeleteNoteInput {
  readonly path: string;
}

export interface BrokenLink {
  readonly source: string;
  readonly line: number;
}

export interface DeleteNoteOutput {
  readonly deleted: true;
  readonly path: string;
  readonly brokenLinks: readonly BrokenLink[];
}

export interface AppendToNoteInput {
  readonly path: string;
  readonly content: string;
}

export interface AppendToNoteOutput {
  readonly appended: true;
  readonly path: string;
}

export interface UpdateFrontmatterInput {
  readonly path: string;
  readonly data: Record<string, unknown>;
  readonly merge?: boolean;
}

export interface UpdateFrontmatterOutput {
  readonly updated: true;
  readonly path: string;
  readonly frontmatter: Record<string, unknown>;
}

async function resolveAndValidatePath(
  inputPath: string,
  vaultPath: string,
  toolName: string,
): Promise<string> {
  if (typeof inputPath !== "string" || inputPath === "") {
    throw new ToolValidationError(`${toolName}: 'path' must be a non-empty string`);
  }
  if (!inputPath.endsWith(".md")) {
    throw new ToolValidationError(`${toolName}: path must end in .md: ${inputPath}`);
  }

  const absolute = isAbsolute(inputPath)
    ? resolvePath(inputPath)
    : resolvePath(vaultPath, inputPath);

  if (!(await isInsideVaultAsync(absolute, vaultPath))) {
    throw new ToolValidationError(`${toolName}: path escapes the vault: ${inputPath}`);
  }
  return absolute;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function createNote(
  input: CreateNoteInput,
  ctx: WriteToolContext,
): Promise<CreateNoteOutput> {
  const absolute = await resolveAndValidatePath(input.path, ctx.vaultPath, "create_note");

  if (await fileExists(absolute)) {
    throw new ToolValidationError(`create_note: file already exists: ${input.path}`);
  }

  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, input.content, "utf8");
  return { created: true, path: absolute };
}

export async function editNote(
  input: EditNoteInput,
  ctx: WriteToolContext,
): Promise<EditNoteOutput> {
  const absolute = await resolveAndValidatePath(input.path, ctx.vaultPath, "edit_note");

  if (!(await fileExists(absolute))) {
    throw new ToolValidationError(`edit_note: file does not exist: ${input.path}`);
  }

  await writeFile(absolute, input.content, "utf8");
  return { updated: true, path: absolute };
}

export async function deleteNote(
  input: DeleteNoteInput,
  ctx: WriteToolContext,
): Promise<DeleteNoteOutput> {
  const absolute = await resolveAndValidatePath(input.path, ctx.vaultPath, "delete_note");

  if (!(await fileExists(absolute))) {
    throw new ToolValidationError(`delete_note: file does not exist: ${input.path}`);
  }

  const brokenLinks: BrokenLink[] = [];
  if (ctx.graph.hasNode(absolute)) {
    ctx.graph.forEachInboundEdge(absolute, (_edge, attrs, source, _target, srcAttrs) => {
      if (srcAttrs.type !== "note") return;
      brokenLinks.push({ source, line: attrs.line });
    });
  }

  await rm(absolute);
  return { deleted: true, path: absolute, brokenLinks };
}

export async function appendToNote(
  input: AppendToNoteInput,
  ctx: WriteToolContext,
): Promise<AppendToNoteOutput> {
  const absolute = await resolveAndValidatePath(input.path, ctx.vaultPath, "append_to_note");

  if (!(await fileExists(absolute))) {
    throw new ToolValidationError(`append_to_note: file does not exist: ${input.path}`);
  }

  const existing = await readFile(absolute, "utf8");
  await writeFile(absolute, existing + "\n" + input.content, "utf8");
  return { appended: true, path: absolute };
}

export async function updateFrontmatter(
  input: UpdateFrontmatterInput,
  ctx: WriteToolContext,
): Promise<UpdateFrontmatterOutput> {
  const absolute = await resolveAndValidatePath(input.path, ctx.vaultPath, "update_frontmatter");

  if (!(await fileExists(absolute))) {
    throw new ToolValidationError(`update_frontmatter: file does not exist: ${input.path}`);
  }

  const src = await readFile(absolute, "utf8");
  const parsed = matter(src);
  const existingData = (parsed.data ?? {}) as Record<string, unknown>;
  const shouldMerge = input.merge !== false;

  const newFrontmatter = shouldMerge ? { ...existingData, ...input.data } : { ...input.data };

  const output = matter.stringify(parsed.content, newFrontmatter);
  await writeFile(absolute, output, "utf8");
  return { updated: true, path: absolute, frontmatter: newFrontmatter };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/write/tools.contract.test.ts`
Expected: All PASS

- [ ] **Step 5: Commit**

```bash
git add src/write/tools.ts tests/write/tools.contract.test.ts
git commit -m "feat: add write tools (create, edit, delete, append, update_frontmatter)

New src/write/ layer with 5 file-manipulation handlers. Each validates
paths via isInsideVaultAsync, enforces .md extension, and throws
ToolValidationError on invalid input. delete_note reports backlinks
that become broken."
```

---

### Task 3: Implement move_note with Link Updater

**Files:**

- Create: `src/write/link-updater.ts`
- Modify: `src/write/tools.ts` (add moveNote export)
- Create: `tests/write/link-updater.test.ts`

- [ ] **Step 1: Write the failing test for link-updater**

Create `tests/write/link-updater.test.ts`:

````typescript
import { describe, it, expect } from "vitest";

import { rewriteWikilink, rewriteWikilinksInSource } from "../../src/write/link-updater.js";

describe("rewriteWikilink", () => {
  it("rewrites bare basename to new basename", () => {
    expect(rewriteWikilink("old-note", "new-note")).toBe("new-note");
  });

  it("preserves alias", () => {
    expect(rewriteWikilink("old-note|my alias", "new-note")).toBe("new-note|my alias");
  });

  it("preserves heading anchor", () => {
    expect(rewriteWikilink("old-note#section", "new-note")).toBe("new-note#section");
  });

  it("preserves heading and alias together", () => {
    expect(rewriteWikilink("old-note#section|alias", "new-note")).toBe("new-note#section|alias");
  });

  it("rewrites path-prefix target to new path-prefix", () => {
    expect(rewriteWikilink("folder/old-note", "other/new-note")).toBe("other/new-note");
  });
});

describe("rewriteWikilinksInSource", () => {
  it("replaces a bare wikilink reference", () => {
    const src = "See [[old-note]] for details.";
    const result = rewriteWikilinksInSource(src, "old-note", "new-note");
    expect(result.content).toBe("See [[new-note]] for details.");
    expect(result.count).toBe(1);
  });

  it("replaces multiple occurrences", () => {
    const src = "First [[old-note]], then [[old-note|alias]].";
    const result = rewriteWikilinksInSource(src, "old-note", "new-note");
    expect(result.content).toBe("First [[new-note]], then [[new-note|alias]].");
    expect(result.count).toBe(2);
  });

  it("preserves unrelated wikilinks", () => {
    const src = "See [[other]] and [[old-note]].";
    const result = rewriteWikilinksInSource(src, "old-note", "new-note");
    expect(result.content).toBe("See [[other]] and [[new-note]].");
    expect(result.count).toBe(1);
  });

  it("handles path-prefix match", () => {
    const src = "Link to [[folder/old-note]].";
    const result = rewriteWikilinksInSource(src, "old-note", "new-note");
    expect(result.content).toBe("Link to [[new-note]].");
    expect(result.count).toBe(1);
  });

  it("does not rewrite wikilinks inside code blocks", () => {
    const src = "```\n[[old-note]]\n```\n\nReal [[old-note]].";
    const result = rewriteWikilinksInSource(src, "old-note", "new-note");
    expect(result.content).toBe("```\n[[old-note]]\n```\n\nReal [[new-note]].");
    expect(result.count).toBe(1);
  });

  it("returns count 0 when no match", () => {
    const src = "No links here.";
    const result = rewriteWikilinksInSource(src, "old-note", "new-note");
    expect(result.content).toBe("No links here.");
    expect(result.count).toBe(0);
  });
});
````

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/write/link-updater.test.ts`
Expected: FAIL — module does not exist

- [ ] **Step 3: Implement src/write/link-updater.ts**

````typescript
import { basename } from "node:path";

const FENCED_CODE_PATTERN = /(^|\n)(?:```|~~~)[^\n]*\n[\s\S]*?(?:\n(?:```|~~~)|$)/g;
const INLINE_CODE_PATTERN = /`[^`\n]*`/g;
const HTML_COMMENT_PATTERN = /<!--[\s\S]*?-->/g;
const WIKILINK_PATTERN = /\[\[([^\]\n]+?)\]\]/g;

function stripMdExtension(name: string): string {
  return name.toLowerCase().endsWith(".md") ? name.slice(0, -3) : name;
}

export function rewriteWikilink(oldBody: string, newTarget: string): string {
  const pipeIdx = oldBody.indexOf("|");
  let left = oldBody;
  let aliasSuffix = "";
  if (pipeIdx >= 0) {
    left = oldBody.slice(0, pipeIdx);
    aliasSuffix = oldBody.slice(pipeIdx);
  }

  const hashIdx = left.indexOf("#");
  let headingSuffix = "";
  if (hashIdx >= 0) {
    headingSuffix = left.slice(hashIdx);
  }

  return newTarget + headingSuffix + aliasSuffix;
}

export function rewriteWikilinksInSource(
  source: string,
  oldBasename: string,
  newTarget: string,
): { content: string; count: number } {
  const oldNormalized = stripMdExtension(oldBasename).toLowerCase();

  const codeRanges: Array<{ start: number; end: number }> = [];
  let m: RegExpExecArray | null;

  const fenced = new RegExp(FENCED_CODE_PATTERN.source, "g");
  while ((m = fenced.exec(source)) !== null) {
    codeRanges.push({ start: m.index, end: m.index + m[0].length });
  }
  const inline = new RegExp(INLINE_CODE_PATTERN.source, "g");
  while ((m = inline.exec(source)) !== null) {
    codeRanges.push({ start: m.index, end: m.index + m[0].length });
  }
  const comments = new RegExp(HTML_COMMENT_PATTERN.source, "g");
  while ((m = comments.exec(source)) !== null) {
    codeRanges.push({ start: m.index, end: m.index + m[0].length });
  }

  function isInsideCodeRange(offset: number): boolean {
    return codeRanges.some((r) => offset >= r.start && offset < r.end);
  }

  let count = 0;
  const result = source.replace(WIKILINK_PATTERN, (fullMatch, body: string, offset: number) => {
    if (isInsideCodeRange(offset)) return fullMatch;

    const pipeIdx = body.indexOf("|");
    const left = pipeIdx >= 0 ? body.slice(0, pipeIdx) : body;
    const hashIdx = left.indexOf("#");
    const targetPart = hashIdx >= 0 ? left.slice(0, hashIdx) : left;
    const targetBasename = stripMdExtension(basename(targetPart.trim())).toLowerCase();

    if (targetBasename !== oldNormalized) return fullMatch;

    count++;
    return "[[" + rewriteWikilink(body, newTarget) + "]]";
  });

  return { content: result, count };
}
````

- [ ] **Step 4: Run link-updater tests**

Run: `npm test -- tests/write/link-updater.test.ts`
Expected: All PASS

- [ ] **Step 5: Write the failing test for move_note**

Add to `tests/write/tools.contract.test.ts`:

```typescript
import { moveNote } from "../../src/write/tools.js";

// (add this import at top, then add this describe block at the bottom)

describe("move_note", () => {
  it("moves a file and returns linksUpdated as empty when no backlinks", async () => {
    writeFileSync(join(tmpVault, "original.md"), "# Original");
    const result = await moveNote({ oldPath: "original.md", newPath: "moved.md" }, ctx);
    expect(result.moved).toBe(true);
    expect(existsSync(join(tmpVault, "original.md"))).toBe(false);
    expect(existsSync(join(tmpVault, "moved.md"))).toBe(true);
    expect(readFileSync(join(tmpVault, "moved.md"), "utf8")).toBe("# Original");
    expect(result.linksUpdated).toEqual([]);
  });

  it("creates target directory if needed", async () => {
    writeFileSync(join(tmpVault, "flat.md"), "# Flat");
    const result = await moveNote({ oldPath: "flat.md", newPath: "sub/dir/flat.md" }, ctx);
    expect(result.moved).toBe(true);
    expect(existsSync(join(tmpVault, "sub/dir/flat.md"))).toBe(true);
  });

  it("rejects if oldPath does not exist", async () => {
    await expect(moveNote({ oldPath: "ghost.md", newPath: "dest.md" }, ctx)).rejects.toThrow(
      ToolValidationError,
    );
  });

  it("rejects if newPath already exists", async () => {
    writeFileSync(join(tmpVault, "src.md"), "src");
    writeFileSync(join(tmpVault, "dest.md"), "dest");
    await expect(moveNote({ oldPath: "src.md", newPath: "dest.md" }, ctx)).rejects.toThrow(
      ToolValidationError,
    );
  });

  it("updates wikilinks in other files that reference the moved note", async () => {
    const graph = new DirectedGraph<GraphNodeAttrs, EdgeAttrs>();
    const movedPath = join(tmpVault, "old-name.md");
    const refPath = join(tmpVault, "referrer.md");
    writeFileSync(movedPath, "# Old Name");
    writeFileSync(refPath, "See [[old-name]] for info.");

    graph.addNode(movedPath, {
      type: "note",
      folder: ".",
      title: "Old Name",
      basename: "old-name",
      tags: [],
      frontmatter: {},
      isMoc: false,
    });
    graph.addNode(refPath, {
      type: "note",
      folder: ".",
      title: "Referrer",
      basename: "referrer",
      tags: [],
      frontmatter: {},
      isMoc: false,
    });
    graph.addEdge(refPath, movedPath, { line: 1, column: 5 });

    const ctxWithGraph: WriteToolContext = { vaultPath: tmpVault, graph };
    const result = await moveNote({ oldPath: "old-name.md", newPath: "new-name.md" }, ctxWithGraph);
    expect(result.moved).toBe(true);
    expect(result.linksUpdated).toEqual([{ file: refPath, count: 1 }]);
    expect(readFileSync(refPath, "utf8")).toBe("See [[new-name]] for info.");
  });
});
```

- [ ] **Step 6: Implement moveNote in src/write/tools.ts**

Add to `src/write/tools.ts`:

```typescript
import { basename as pathBasename } from "node:path";
import { rename } from "node:fs/promises";
import { rewriteWikilinksInSource } from "./link-updater.js";

export interface MoveNoteInput {
  readonly oldPath: string;
  readonly newPath: string;
}

export interface LinkUpdateEntry {
  readonly file: string;
  readonly count: number;
}

export interface MoveNoteOutput {
  readonly moved: true;
  readonly oldPath: string;
  readonly newPath: string;
  readonly linksUpdated: readonly LinkUpdateEntry[];
}

export async function moveNote(
  input: MoveNoteInput,
  ctx: WriteToolContext,
): Promise<MoveNoteOutput> {
  const absoluteOld = await resolveAndValidatePath(input.oldPath, ctx.vaultPath, "move_note");
  const absoluteNew = await resolveAndValidatePath(input.newPath, ctx.vaultPath, "move_note");

  if (!(await fileExists(absoluteOld))) {
    throw new ToolValidationError(`move_note: source does not exist: ${input.oldPath}`);
  }
  if (await fileExists(absoluteNew)) {
    throw new ToolValidationError(`move_note: destination already exists: ${input.newPath}`);
  }

  await mkdir(dirname(absoluteNew), { recursive: true });
  await rename(absoluteOld, absoluteNew);

  const linksUpdated: LinkUpdateEntry[] = [];
  const oldBasename = stripMdExt(pathBasename(absoluteOld));
  const newBasename = stripMdExt(pathBasename(absoluteNew));

  if (ctx.graph.hasNode(absoluteOld)) {
    const sources = new Set<string>();
    ctx.graph.forEachInboundEdge(absoluteOld, (_edge, _attrs, source, _target, srcAttrs) => {
      if (srcAttrs.type === "note") sources.add(source);
    });

    for (const sourcePath of sources) {
      if (sourcePath === absoluteOld) continue;
      try {
        const content = await readFile(sourcePath, "utf8");
        const { content: updated, count } = rewriteWikilinksInSource(
          content,
          oldBasename,
          newBasename,
        );
        if (count > 0) {
          await writeFile(sourcePath, updated, "utf8");
          linksUpdated.push({ file: sourcePath, count });
        }
      } catch {
        // Best-effort: skip files that can't be read/written
      }
    }
  }

  return { moved: true, oldPath: absoluteOld, newPath: absoluteNew, linksUpdated };
}

function stripMdExt(name: string): string {
  return name.toLowerCase().endsWith(".md") ? name.slice(0, -3) : name;
}
```

Note: `rename` must be added to the import from `node:fs/promises` at the top of the file. Also add `basename as pathBasename` to the path import. Add the import for `rewriteWikilinksInSource`.

- [ ] **Step 7: Run all write tests**

Run: `npm test -- tests/write/`
Expected: All PASS

- [ ] **Step 8: Commit**

```bash
git add src/write/link-updater.ts src/write/tools.ts tests/write/link-updater.test.ts tests/write/tools.contract.test.ts
git commit -m "feat: add move_note with automatic wikilink updates

move_note renames a note file and rewrites all wikilinks in other notes
that referenced it. link-updater.ts handles the string rewriting logic,
skipping code blocks and preserving aliases/headings."
```

---

### Task 4: Register Write Tools in the Tool Registry

**Files:**

- Modify: `src/tools/index.ts`

- [ ] **Step 1: Add imports from write layer**

Add at the top of `src/tools/index.ts` (after existing imports):

```typescript
import {
  appendToNote,
  createNote,
  deleteNote,
  editNote,
  moveNote,
  updateFrontmatter,
  type AppendToNoteInput,
  type AppendToNoteOutput,
  type CreateNoteInput,
  type CreateNoteOutput,
  type DeleteNoteInput,
  type DeleteNoteOutput,
  type EditNoteInput,
  type EditNoteOutput,
  type MoveNoteInput,
  type MoveNoteOutput,
  type UpdateFrontmatterInput,
  type UpdateFrontmatterOutput,
  type WriteToolContext,
} from "../write/tools.js";
```

- [ ] **Step 2: Add TOOL_METADATA entries for write tools**

Append to `TOOL_METADATA` (before `as const`):

```typescript
  create_note: {
    description:
      "Create a new note in the user's knowledge base. Provide the path (relative to knowledge base root, ending in .md) and markdown content. Creates parent folders if needed. Use this instead of writing files directly — it ensures the note is tracked in the knowledge graph.",
  },
  edit_note: {
    description:
      "Replace the content of an existing note in the user's knowledge base. Provide the full new content — this overwrites the entire note. Use this instead of editing .md files directly to ensure knowledge graph consistency.",
  },
  delete_note: {
    description:
      "Remove a note from the user's knowledge base. Returns a list of other notes whose wikilinks now point to a non-existent target (broken links created by the deletion). Use this instead of deleting files directly.",
  },
  move_note: {
    description:
      "Move or rename a note in the user's knowledge base. Automatically updates all wikilinks across other notes that reference it, maintaining link integrity. Use this instead of filesystem move — it preserves knowledge graph connections.",
  },
  update_frontmatter: {
    description:
      "Update the YAML metadata of a note without changing its body content. Deep-merges new fields with existing frontmatter by default, or replaces entirely with merge:false. Use this to update tags, status, dates, or any metadata property.",
  },
  append_to_note: {
    description:
      "Append content to the end of an existing note. Useful for adding entries to daily logs, inboxes, or running lists without needing to read and rewrite the full note.",
  },
```

- [ ] **Step 3: Add TOOL_ZOD_SHAPES entries**

Append to `TOOL_ZOD_SHAPES` (before `as const`):

```typescript
  create_note: {
    path: z
      .string()
      .min(1)
      .describe(
        "Vault-relative path for the new note (must end in .md). Parent directories are created automatically.",
      ),
    content: z.string().describe("Full markdown content for the note (may include YAML frontmatter)."),
  },
  edit_note: {
    path: z.string().min(1).describe(NOTE_PATH_DESC),
    content: z.string().describe("Complete new markdown content (replaces entire file)."),
  },
  delete_note: {
    path: z.string().min(1).describe(NOTE_PATH_DESC),
  },
  move_note: {
    oldPath: z.string().min(1).describe("Current vault-relative path of the note (must end in .md)."),
    newPath: z
      .string()
      .min(1)
      .describe("Desired vault-relative path (must end in .md). Parent directories are created automatically."),
  },
  update_frontmatter: {
    path: z.string().min(1).describe(NOTE_PATH_DESC),
    data: z.record(z.unknown()).describe("Frontmatter fields to set (key-value pairs)."),
    merge: z
      .boolean()
      .optional()
      .describe("If true (default), deep-merge with existing frontmatter. If false, replace entirely."),
  },
  append_to_note: {
    path: z.string().min(1).describe(NOTE_PATH_DESC),
    content: z.string().describe("Content to append (a newline is prepended automatically)."),
  },
```

- [ ] **Step 4: Update ToolContext interface**

```typescript
export interface ToolContext {
  readonly keyword: KeywordToolContext;
  readonly graph: GraphToolContext;
  readonly semantic: SemanticToolContext;
  readonly hybrid: HybridToolContext;
  readonly write: WriteToolContext;
}
```

- [ ] **Step 5: Add TOOL_HANDLERS entries**

Add to `TOOL_HANDLERS` (update the type annotation to include new entries, then add the handler lambdas):

```typescript
  readonly create_note: ToolHandler<CreateNoteInput, CreateNoteOutput>;
  readonly edit_note: ToolHandler<EditNoteInput, EditNoteOutput>;
  readonly delete_note: ToolHandler<DeleteNoteInput, DeleteNoteOutput>;
  readonly move_note: ToolHandler<MoveNoteInput, MoveNoteOutput>;
  readonly update_frontmatter: ToolHandler<UpdateFrontmatterInput, UpdateFrontmatterOutput>;
  readonly append_to_note: ToolHandler<AppendToNoteInput, AppendToNoteOutput>;
```

And in the implementation object:

```typescript
  create_note: (input, ctx) => createNote(input, ctx.write),
  edit_note: (input, ctx) => editNote(input, ctx.write),
  delete_note: (input, ctx) => deleteNote(input, ctx.write),
  move_note: (input, ctx) => moveNote(input, ctx.write),
  update_frontmatter: (input, ctx) => updateFrontmatter(input, ctx.write),
  append_to_note: (input, ctx) => appendToNote(input, ctx.write),
```

- [ ] **Step 6: Export WriteToolContext type**

Add near the top export section:

```typescript
export type { WriteToolContext } from "../write/tools.js";
```

- [ ] **Step 7: Run typecheck**

Run: `npm run typecheck`
Expected: PASS (or fail on server.ts needing the write context — fixed in Task 5)

- [ ] **Step 8: Commit**

```bash
git add src/tools/index.ts
git commit -m "feat: register 6 write tools in tool registry

Adds zod schemas, metadata descriptions, and handler dispatch entries
for create_note, edit_note, delete_note, move_note, update_frontmatter,
and append_to_note. Extends ToolContext with write sub-context."
```

---

### Task 5: Wire WriteToolContext in Server

**Files:**

- Modify: `src/server.ts:94-124`

- [ ] **Step 1: Update buildToolContext to include write sub-context**

In `src/server.ts`, update the `buildToolContext` function:

```typescript
import type { WriteToolContext } from "./write/tools.js";

// Inside buildToolContext, after the hybrid context:
export const buildToolContext = (
  config: FoamConfig,
  graph: DirectedGraph<GraphNodeAttrs, EdgeAttrs>,
  semantic: SemanticDeps,
): ToolContext => {
  const keyword = {
    vaultPath: config.vaultPath,
    mocPattern: config.mocPattern,
    ripgrepPath: config.ripgrepPath,
  };
  const graphCtx = {
    vaultPath: config.vaultPath,
    graph,
  };
  const semanticCtx = {
    vaultPath: config.vaultPath,
    mocPattern: config.mocPattern,
    embedder: semantic.embedder,
    store: semantic.store,
  };
  const writeCtx: WriteToolContext = {
    vaultPath: config.vaultPath,
    graph,
  };
  return {
    keyword,
    graph: graphCtx,
    semantic: semanticCtx,
    hybrid: {
      keyword,
      graph: graphCtx,
      semantic: semanticCtx,
    },
    write: writeCtx,
  };
};
```

- [ ] **Step 2: Run full typecheck**

Run: `npm run typecheck`
Expected: PASS

- [ ] **Step 3: Run existing server smoke test**

Run: `npm test -- tests/server.smoke.test.ts tests/tools/wire-schemas.test.ts`
Expected: FAIL on wire-schemas (tool count assertion expects 16, now 22)

- [ ] **Step 4: Commit**

```bash
git add src/server.ts
git commit -m "feat: wire WriteToolContext into server boot

buildToolContext now constructs and passes the write sub-context,
giving write tools access to vaultPath and the graph instance."
```

---

### Task 6: Update Tests and CI Guardrails

**Files:**

- Modify: `tests/tools/wire-schemas.test.ts`
- Modify: `scripts/check-write-boundary.sh`
- Modify: `.dependency-cruiser.cjs`

- [ ] **Step 1: Update wire-schemas test**

In `tests/tools/wire-schemas.test.ts`:

1. Change the tool count assertion from 16 to 22:

```typescript
  it("server advertises all 22 tools", () => {
    expect(listed.size).toBe(22);
```

2. Add VALID_INPUTS entries:

```typescript
  create_note: { path: "test.md", content: "hello" },
  edit_note: { path: "test.md", content: "updated" },
  delete_note: { path: "test.md" },
  move_note: { oldPath: "old.md", newPath: "new.md" },
  update_frontmatter: { path: "test.md", data: { title: "Test" } },
  append_to_note: { path: "test.md", content: "appended" },
```

- [ ] **Step 2: Update write-boundary script**

In `scripts/check-write-boundary.sh`, change:

```bash
ALLOWED=(
  "src/cache.ts"
  "src/semantic/store.ts"
  "src/write/tools.ts"
  "src/write/link-updater.ts"
)
```

- [ ] **Step 3: Update dependency-cruiser config**

Add new rules to `.dependency-cruiser.cjs`:

```javascript
    // write/ may import from parse/, resolver, path-util, config, errors, graph/
    // but NOT from keyword/, semantic/, hybrid/, tools/, resources/, or server.ts
    {
      name: "write-cannot-depend-on-restricted",
      comment: "write/ must not import from keyword/, semantic/, hybrid/, tools/, resources/",
      severity: "error",
      from: { path: "^src/write/" },
      to: { path: "^src/(keyword|semantic|hybrid|tools|resources|watcher)" },
    },
```

Also update the existing rules that reference feature layers to include `write` where appropriate:

- In `keyword-cannot-depend-on-siblings`: add `write` to the `to.path` regex → `"^src/(graph|semantic|hybrid|tools|resources|watcher|write)"`
- In `graph-cannot-depend-on-siblings`: add `write` → `"^src/(keyword|semantic|hybrid|tools|resources|watcher|write)"`
- In `semantic-cannot-depend-on-siblings`: add `write` → `"^src/(keyword|graph|hybrid|tools|resources|watcher|write)"`
- In `hybrid-cannot-depend-on-upper`: add `write` → `"^src/(tools|resources|watcher|write)"`
- In `parse-cannot-depend-on-features`: add `write` → `"^src/(keyword|graph|semantic|hybrid|tools|resources|watcher|write)"`
- In `resolver-cannot-depend-on-features`: add `write` → `"^src/(keyword|graph|semantic|hybrid|tools|resources|watcher|write)"`

- [ ] **Step 4: Run the full quality suite**

Run: `npm run quality`
Expected: PASS (lint, format, typecheck, depcruise, write-boundary all green)

- [ ] **Step 5: Run all tests**

Run: `npm test`
Expected: All PASS

- [ ] **Step 6: Commit**

```bash
git add tests/tools/wire-schemas.test.ts scripts/check-write-boundary.sh .dependency-cruiser.cjs
git commit -m "chore: update CI guardrails for write layer

- Wire-schema test expects 22 tools
- Write-boundary script allows src/write/*.ts
- Dependency-cruiser enforces write/ layer isolation rules"
```

---

### Task 7: Final Integration Verification

**Files:**

- No new files

- [ ] **Step 1: Run full test suite**

Run: `npm test`
Expected: All PASS

- [ ] **Step 2: Run full quality checks**

Run: `npm run quality`
Expected: All PASS

- [ ] **Step 3: Run security scan**

Run: `npm run quality:security`
Expected: PASS (no new vulnerabilities from added code)

- [ ] **Step 4: Verify tool count in a live server (optional smoke test)**

Run: `echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"0.0.1"}}}' | FOAM_VAULT_PATH=$(pwd)/tests/fixtures/vault node dist/server.js 2>/dev/null | head -1`

Then: `echo '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' | ...` to verify 22 tools are advertised.

- [ ] **Step 5: Bump version to 0.2.0**

In `package.json`, change `"version": "0.1.6"` to `"version": "0.2.0"`.

- [ ] **Step 6: Final commit**

```bash
git add package.json
git commit -m "chore: bump version to 0.2.0

New minor version for write tools feature addition. No breaking changes
to existing tool names or schemas."
```
