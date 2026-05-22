import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DirectedGraph } from "graphology";

import {
  createNote,
  editNote,
  editNoteSection,
  deleteNote,
  appendToNote,
  updateFrontmatter,
  moveNote,
  moveFolder,
  deleteFolder,
  type WriteToolContext,
} from "../../src/write/tools.js";
import type { EdgeAttrs, GraphNodeAttrs } from "../../src/graph/builder.js";
import { ToolValidationError } from "../../src/errors.js";

let tmpVault: string;
let ctx: WriteToolContext;

beforeEach(() => {
  tmpVault = mkdtempSync(join(tmpdir(), "foam-write-test-"));
  const graph = new DirectedGraph<GraphNodeAttrs, EdgeAttrs>();
  ctx = {
    vaultPath: tmpVault,
    graph,
    cacheDir: join(tmpVault, ".foam-mcp"),
  };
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

    const ctxWithGraph: WriteToolContext = {
      vaultPath: tmpVault,
      graph,
      cacheDir: join(tmpVault, ".foam-mcp"),
    };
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

    const ctxWithGraph: WriteToolContext = {
      vaultPath: tmpVault,
      graph,
      cacheDir: join(tmpVault, ".foam-mcp"),
    };
    const result = await moveNote({ oldPath: "old-name.md", newPath: "new-name.md" }, ctxWithGraph);
    expect(result.moved).toBe(true);
    expect(result.linksUpdated).toEqual([{ file: refPath, count: 1 }]);
    expect(readFileSync(refPath, "utf8")).toBe("See [[new-name]] for info.");
  });
});

describe("edit_note_section", () => {
  it("replaces a unique substring and reports one replacement", async () => {
    writeFileSync(
      join(tmpVault, "note.md"),
      "# Title\n\n## Status\n\nIn progress\n\n## Notes\n\nFoo.\n",
    );
    const result = await editNoteSection(
      {
        path: "note.md",
        oldText: "## Status\n\nIn progress\n",
        newText: "## Status\n\nDone\n",
      },
      ctx,
    );
    expect(result.updated).toBe(true);
    expect(result.replacements).toBe(1);
    expect(readFileSync(join(tmpVault, "note.md"), "utf8")).toBe(
      "# Title\n\n## Status\n\nDone\n\n## Notes\n\nFoo.\n",
    );
  });

  it("deletes content when newText is empty", async () => {
    writeFileSync(join(tmpVault, "note.md"), "keep\nDELETE_ME\nkeep");
    const result = await editNoteSection(
      { path: "note.md", oldText: "DELETE_ME\n", newText: "" },
      ctx,
    );
    expect(result.replacements).toBe(1);
    expect(readFileSync(join(tmpVault, "note.md"), "utf8")).toBe("keep\nkeep");
  });

  it("rejects when oldText is not found", async () => {
    writeFileSync(join(tmpVault, "note.md"), "hello world");
    await expect(
      editNoteSection({ path: "note.md", oldText: "nope", newText: "x" }, ctx),
    ).rejects.toThrow(ToolValidationError);
  });

  it("rejects when oldText appears multiple times without replaceAll", async () => {
    writeFileSync(join(tmpVault, "note.md"), "TODO\nstuff\nTODO\nmore");
    await expect(
      editNoteSection({ path: "note.md", oldText: "TODO", newText: "DONE" }, ctx),
    ).rejects.toThrow(/appears 2 times/);
  });

  it("replaces every occurrence when replaceAll is true", async () => {
    writeFileSync(join(tmpVault, "note.md"), "TODO\nstuff\nTODO\nmore");
    const result = await editNoteSection(
      { path: "note.md", oldText: "TODO", newText: "DONE", replaceAll: true },
      ctx,
    );
    expect(result.replacements).toBe(2);
    expect(readFileSync(join(tmpVault, "note.md"), "utf8")).toBe("DONE\nstuff\nDONE\nmore");
  });

  it("rejects empty oldText", async () => {
    writeFileSync(join(tmpVault, "note.md"), "x");
    await expect(
      editNoteSection({ path: "note.md", oldText: "", newText: "y" }, ctx),
    ).rejects.toThrow(ToolValidationError);
  });

  it("rejects path without .md extension", async () => {
    await expect(
      editNoteSection({ path: "readme.txt", oldText: "a", newText: "b" }, ctx),
    ).rejects.toThrow(ToolValidationError);
  });

  it("rejects path that escapes vault", async () => {
    await expect(
      editNoteSection({ path: "../escape.md", oldText: "a", newText: "b" }, ctx),
    ).rejects.toThrow(ToolValidationError);
  });

  it("rejects if file does not exist", async () => {
    await expect(
      editNoteSection({ path: "missing.md", oldText: "a", newText: "b" }, ctx),
    ).rejects.toThrow(ToolValidationError);
  });
});

describe("move_folder", () => {
  it("renames a folder and reports notesMoved count", async () => {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(tmpVault, "old-dir"));
    writeFileSync(join(tmpVault, "old-dir/a.md"), "# A");
    writeFileSync(join(tmpVault, "old-dir/b.md"), "# B");

    const result = await moveFolder({ oldPath: "old-dir", newPath: "new-dir" }, ctx);
    expect(result.moved).toBe(true);
    expect(result.notesMoved).toBe(2);
    expect(existsSync(join(tmpVault, "old-dir"))).toBe(false);
    expect(existsSync(join(tmpVault, "new-dir/a.md"))).toBe(true);
    expect(existsSync(join(tmpVault, "new-dir/b.md"))).toBe(true);
    expect(result.linksUpdated).toEqual([]);
  });

  it("creates intermediate destination directories", async () => {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(tmpVault, "src-dir"));
    writeFileSync(join(tmpVault, "src-dir/a.md"), "# A");

    const result = await moveFolder({ oldPath: "src-dir", newPath: "deep/nested/dest" }, ctx);
    expect(result.moved).toBe(true);
    expect(existsSync(join(tmpVault, "deep/nested/dest/a.md"))).toBe(true);
  });

  it("rewrites path-prefixed wikilinks in notes outside the moved subtree", async () => {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(tmpVault, "01-Projects"));
    const movedNote = join(tmpVault, "01-Projects", "project-x.md");
    const referrer = join(tmpVault, "00-Index.md");
    writeFileSync(movedNote, "# Project X");
    writeFileSync(referrer, "Top: [[01-Projects/project-x]] also bare: [[project-x]]");

    const graph = new DirectedGraph<GraphNodeAttrs, EdgeAttrs>();
    graph.addNode(movedNote, {
      type: "note",
      folder: "01-Projects",
      title: "Project X",
      basename: "project-x",
      tags: [],
      frontmatter: {},
      isMoc: false,
    });
    graph.addNode(referrer, {
      type: "note",
      folder: ".",
      title: "Index",
      basename: "00-Index",
      tags: [],
      frontmatter: {},
      isMoc: false,
    });
    graph.addEdge(referrer, movedNote, { line: 1, column: 1 });

    const ctxWithGraph: WriteToolContext = {
      vaultPath: tmpVault,
      graph,
      cacheDir: join(tmpVault, ".foam-mcp"),
    };

    const result = await moveFolder(
      { oldPath: "01-Projects", newPath: "04-Archives/01-Projects" },
      ctxWithGraph,
    );
    expect(result.moved).toBe(true);
    expect(result.linksUpdated).toEqual([{ file: referrer, count: 1 }]);
    expect(readFileSync(referrer, "utf8")).toBe(
      "Top: [[04-Archives/01-Projects/project-x]] also bare: [[project-x]]",
    );
  });

  it("does not rewrite path-prefixed wikilinks inside the moved subtree", async () => {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(tmpVault, "src-dir"));
    const noteA = join(tmpVault, "src-dir", "a.md");
    const noteB = join(tmpVault, "src-dir", "b.md");
    writeFileSync(noteA, "Link: [[src-dir/b]]");
    writeFileSync(noteB, "# B");

    const graph = new DirectedGraph<GraphNodeAttrs, EdgeAttrs>();
    for (const [path, basename] of [
      [noteA, "a"],
      [noteB, "b"],
    ] as const) {
      graph.addNode(path, {
        type: "note",
        folder: "src-dir",
        title: basename,
        basename,
        tags: [],
        frontmatter: {},
        isMoc: false,
      });
    }
    graph.addEdge(noteA, noteB, { line: 1, column: 1 });

    const ctxWithGraph: WriteToolContext = {
      vaultPath: tmpVault,
      graph,
      cacheDir: join(tmpVault, ".foam-mcp"),
    };

    const result = await moveFolder({ oldPath: "src-dir", newPath: "dest-dir" }, ctxWithGraph);
    expect(result.moved).toBe(true);
    expect(result.linksUpdated).toEqual([]);
    const movedA = readFileSync(join(tmpVault, "dest-dir", "a.md"), "utf8");
    expect(movedA).toBe("Link: [[src-dir/b]]");
  });

  it("rejects when oldPath does not exist", async () => {
    await expect(moveFolder({ oldPath: "ghost", newPath: "dest" }, ctx)).rejects.toThrow(
      /source does not exist/,
    );
  });

  it("rejects when oldPath is a file, not a directory", async () => {
    writeFileSync(join(tmpVault, "file.md"), "x");
    await expect(moveFolder({ oldPath: "file.md", newPath: "dest" }, ctx)).rejects.toThrow(
      /must not end in \.md|not a directory/,
    );
  });

  it("rejects when newPath already exists", async () => {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(tmpVault, "src"));
    mkdirSync(join(tmpVault, "dest"));
    await expect(moveFolder({ oldPath: "src", newPath: "dest" }, ctx)).rejects.toThrow(
      /already exists/,
    );
  });

  it("rejects oldPath ending in .md", async () => {
    await expect(moveFolder({ oldPath: "weird.md", newPath: "dest" }, ctx)).rejects.toThrow(
      /must not end in \.md/,
    );
  });

  it("rejects moving the vault root", async () => {
    await expect(moveFolder({ oldPath: ".", newPath: "elsewhere" }, ctx)).rejects.toThrow(
      /vault root/,
    );
  });

  it("rejects moving a folder that contains the cache dir", async () => {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(tmpVault, "outer"));
    mkdirSync(join(tmpVault, "outer", ".foam-mcp"));
    const ctxCache: WriteToolContext = {
      vaultPath: tmpVault,
      graph: new DirectedGraph<GraphNodeAttrs, EdgeAttrs>(),
      cacheDir: join(tmpVault, "outer", ".foam-mcp"),
    };
    await expect(moveFolder({ oldPath: "outer", newPath: "moved" }, ctxCache)).rejects.toThrow(
      /cache dir|FOAM_CACHE_DIR/i,
    );
  });
});

describe("delete_folder", () => {
  it("removes an empty folder when recursive is true", async () => {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(tmpVault, "empty-dir"));
    const result = await deleteFolder({ path: "empty-dir", recursive: true }, ctx);
    expect(result.deleted).toBe(true);
    expect(result.notesDeleted).toBe(0);
    expect(result.brokenLinks).toEqual([]);
    expect(existsSync(join(tmpVault, "empty-dir"))).toBe(false);
  });

  it("removes a non-empty folder and reports notesDeleted", async () => {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(tmpVault, "doomed"));
    writeFileSync(join(tmpVault, "doomed/a.md"), "# A");
    writeFileSync(join(tmpVault, "doomed/b.md"), "# B");
    const result = await deleteFolder({ path: "doomed", recursive: true }, ctx);
    expect(result.deleted).toBe(true);
    expect(result.notesDeleted).toBe(2);
    expect(existsSync(join(tmpVault, "doomed"))).toBe(false);
  });

  it("rejects deleting a non-empty folder when recursive is false", async () => {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(tmpVault, "full"));
    writeFileSync(join(tmpVault, "full/a.md"), "# A");
    await expect(deleteFolder({ path: "full", recursive: false }, ctx)).rejects.toThrow(
      /not empty/,
    );
  });

  it("reports broken links from notes outside the deleted subtree", async () => {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(tmpVault, "doomed"));
    const insideNote = join(tmpVault, "doomed", "target.md");
    const outsideNote = join(tmpVault, "outside.md");
    writeFileSync(insideNote, "# Target");
    writeFileSync(outsideNote, "Link to [[doomed/target]]");

    const graph = new DirectedGraph<GraphNodeAttrs, EdgeAttrs>();
    graph.addNode(insideNote, {
      type: "note",
      folder: "doomed",
      title: "Target",
      basename: "target",
      tags: [],
      frontmatter: {},
      isMoc: false,
    });
    graph.addNode(outsideNote, {
      type: "note",
      folder: ".",
      title: "Outside",
      basename: "outside",
      tags: [],
      frontmatter: {},
      isMoc: false,
    });
    graph.addEdge(outsideNote, insideNote, { line: 1, column: 1 });

    const ctxWithGraph: WriteToolContext = {
      vaultPath: tmpVault,
      graph,
      cacheDir: join(tmpVault, ".foam-mcp"),
    };

    const result = await deleteFolder({ path: "doomed", recursive: true }, ctxWithGraph);
    expect(result.deleted).toBe(true);
    expect(result.notesDeleted).toBe(1);
    expect(result.brokenLinks).toEqual([{ source: outsideNote, line: 1, target: insideNote }]);
  });

  it("excludes intra-subtree edges from brokenLinks", async () => {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(tmpVault, "doomed"));
    const noteA = join(tmpVault, "doomed", "a.md");
    const noteB = join(tmpVault, "doomed", "b.md");
    writeFileSync(noteA, "[[b]]");
    writeFileSync(noteB, "# B");

    const graph = new DirectedGraph<GraphNodeAttrs, EdgeAttrs>();
    for (const [path, basename] of [
      [noteA, "a"],
      [noteB, "b"],
    ] as const) {
      graph.addNode(path, {
        type: "note",
        folder: "doomed",
        title: basename,
        basename,
        tags: [],
        frontmatter: {},
        isMoc: false,
      });
    }
    graph.addEdge(noteA, noteB, { line: 1, column: 1 });

    const ctxWithGraph: WriteToolContext = {
      vaultPath: tmpVault,
      graph,
      cacheDir: join(tmpVault, ".foam-mcp"),
    };

    const result = await deleteFolder({ path: "doomed", recursive: true }, ctxWithGraph);
    expect(result.brokenLinks).toEqual([]);
  });

  it("rejects when path does not exist", async () => {
    await expect(deleteFolder({ path: "ghost", recursive: true }, ctx)).rejects.toThrow(
      /does not exist/,
    );
  });

  it("rejects when path is a file", async () => {
    writeFileSync(join(tmpVault, "file.md"), "x");
    await expect(deleteFolder({ path: "file.md", recursive: true }, ctx)).rejects.toThrow(
      /must not end in \.md|not a directory/,
    );
  });

  it("rejects deleting the vault root", async () => {
    await expect(deleteFolder({ path: ".", recursive: true }, ctx)).rejects.toThrow(/vault root/);
  });

  it("rejects deleting a folder that contains the cache dir", async () => {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(tmpVault, "outer"));
    mkdirSync(join(tmpVault, "outer", ".foam-mcp"));
    const ctxCache: WriteToolContext = {
      vaultPath: tmpVault,
      graph: new DirectedGraph<GraphNodeAttrs, EdgeAttrs>(),
      cacheDir: join(tmpVault, "outer", ".foam-mcp"),
    };
    await expect(deleteFolder({ path: "outer", recursive: true }, ctxCache)).rejects.toThrow(
      /cache dir|FOAM_CACHE_DIR/i,
    );
  });
});
