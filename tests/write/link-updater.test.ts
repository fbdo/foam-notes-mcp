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
