import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DirectedGraph } from "graphology";

import {
  createNote,
  editNote,
  deleteNote,
  appendToNote,
  updateFrontmatter,
  moveNote,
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
