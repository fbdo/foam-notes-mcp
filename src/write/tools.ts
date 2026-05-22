import {
  access,
  cp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import {
  basename as pathBasename,
  dirname,
  isAbsolute,
  relative as pathRelative,
  resolve as resolvePath,
  sep as pathSep,
} from "node:path";
import type { DirectedGraph } from "graphology";
import matter from "gray-matter";

import { ToolValidationError } from "../errors.js";
import { isInsideVaultAsync } from "../path-util.js";
import type { EdgeAttrs, GraphNodeAttrs } from "../graph/builder.js";
import { rewriteWikilinksInSource } from "./link-updater.js";

export interface WriteToolContext {
  readonly vaultPath: string;
  readonly graph: DirectedGraph<GraphNodeAttrs, EdgeAttrs>;
  readonly cacheDir: string;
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

export interface EditNoteSectionInput {
  readonly path: string;
  readonly oldText: string;
  readonly newText: string;
  readonly replaceAll?: boolean;
}

export interface EditNoteSectionOutput {
  readonly updated: true;
  readonly path: string;
  readonly replacements: number;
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

async function resolveAndValidateFolderPath(
  inputPath: string,
  vaultPath: string,
  toolName: string,
): Promise<string> {
  if (typeof inputPath !== "string" || inputPath === "") {
    throw new ToolValidationError(`${toolName}: 'path' must be a non-empty string`);
  }
  if (inputPath.toLowerCase().endsWith(".md")) {
    throw new ToolValidationError(`${toolName}: path must not end in .md: ${inputPath}`);
  }
  const absolute = isAbsolute(inputPath)
    ? resolvePath(inputPath)
    : resolvePath(vaultPath, inputPath);
  if (!(await isInsideVaultAsync(absolute, vaultPath))) {
    throw new ToolValidationError(`${toolName}: path escapes the vault: ${inputPath}`);
  }
  return absolute;
}

function isPathInside(child: string, parent: string): boolean {
  const c = resolvePath(child);
  const p = resolvePath(parent);
  if (c === p) return true;
  return c.startsWith(p + pathSep);
}

function vaultRelativePosix(absPath: string, vaultPath: string): string {
  return pathRelative(vaultPath, absPath).split(pathSep).join("/");
}

async function listMarkdownFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const abs = resolvePath(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        out.push(abs);
      }
    }
  }
  await walk(root);
  return out;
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

export async function editNoteSection(
  input: EditNoteSectionInput,
  ctx: WriteToolContext,
): Promise<EditNoteSectionOutput> {
  const absolute = await resolveAndValidatePath(input.path, ctx.vaultPath, "edit_note_section");
  if (typeof input.oldText !== "string" || input.oldText === "") {
    throw new ToolValidationError("edit_note_section: 'oldText' must be a non-empty string");
  }
  if (typeof input.newText !== "string") {
    throw new ToolValidationError("edit_note_section: 'newText' must be a string");
  }
  if (!(await fileExists(absolute))) {
    throw new ToolValidationError(`edit_note_section: file does not exist: ${input.path}`);
  }
  const src = await readFile(absolute, "utf8");
  const occurrences = countOccurrences(src, input.oldText);
  if (occurrences === 0) {
    throw new ToolValidationError("edit_note_section: 'oldText' not found in note");
  }
  if (occurrences > 1 && input.replaceAll !== true) {
    throw new ToolValidationError(
      `edit_note_section: 'oldText' appears ${occurrences} times; pass replaceAll: true or include more surrounding context to make it unique`,
    );
  }
  const updated =
    input.replaceAll === true
      ? src.split(input.oldText).join(input.newText)
      : src.replace(input.oldText, input.newText);
  await writeFile(absolute, updated, "utf8");
  return { updated: true, path: absolute, replacements: occurrences };
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle === "") return 0;
  let count = 0;
  let from = 0;
  while (true) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) return count;
    count++;
    from = idx + needle.length;
  }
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

export interface MoveFolderInput {
  readonly oldPath: string;
  readonly newPath: string;
}

export interface MoveFolderOutput {
  readonly moved: true;
  readonly oldPath: string;
  readonly newPath: string;
  readonly notesMoved: number;
  readonly linksUpdated: readonly LinkUpdateEntry[];
}

async function validateMoveFolderInputs(
  input: MoveFolderInput,
  ctx: WriteToolContext,
): Promise<{ absoluteOld: string; absoluteNew: string; vaultResolved: string }> {
  const absoluteOld = await resolveAndValidateFolderPath(
    input.oldPath,
    ctx.vaultPath,
    "move_folder",
  );
  const absoluteNew = await resolveAndValidateFolderPath(
    input.newPath,
    ctx.vaultPath,
    "move_folder",
  );
  const vaultResolved = resolvePath(ctx.vaultPath);

  if (resolvePath(absoluteOld) === vaultResolved) {
    throw new ToolValidationError("move_folder: cannot move the vault root");
  }
  if (resolvePath(absoluteNew) === vaultResolved) {
    throw new ToolValidationError("move_folder: cannot move onto the vault root");
  }
  if (!(await directoryExists(absoluteOld))) {
    if (await fileExists(absoluteOld)) {
      throw new ToolValidationError(`move_folder: source is not a directory: ${input.oldPath}`);
    }
    throw new ToolValidationError(`move_folder: source does not exist: ${input.oldPath}`);
  }
  if (await fileExists(absoluteNew)) {
    throw new ToolValidationError(`move_folder: destination already exists: ${input.newPath}`);
  }
  if (isPathInside(ctx.cacheDir, absoluteOld)) {
    throw new ToolValidationError(
      `move_folder: cannot move a folder that contains FOAM_CACHE_DIR (${ctx.cacheDir})`,
    );
  }
  if (isPathInside(absoluteNew, absoluteOld)) {
    throw new ToolValidationError("move_folder: destination must not be inside the source folder");
  }

  return { absoluteOld, absoluteNew, vaultResolved };
}

async function renameWithCrossFsFallback(absoluteOld: string, absoluteNew: string): Promise<void> {
  try {
    await rename(absoluteOld, absoluteNew);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    await cp(absoluteOld, absoluteNew, { recursive: true });
    await rm(absoluteOld, { recursive: true, force: true });
  }
}

export async function moveFolder(
  input: MoveFolderInput,
  ctx: WriteToolContext,
): Promise<MoveFolderOutput> {
  const { absoluteOld, absoluteNew, vaultResolved } = await validateMoveFolderInputs(input, ctx);

  const movedNotes = await listMarkdownFiles(absoluteOld);
  const notesMoved = movedNotes.length;

  await mkdir(dirname(absoluteNew), { recursive: true });
  await renameWithCrossFsFallback(absoluteOld, absoluteNew);

  const oldRel = vaultRelativePosix(absoluteOld, vaultResolved);
  const newRel = vaultRelativePosix(absoluteNew, vaultResolved);
  const movedNoteSet = new Set(movedNotes);
  const referrers = collectExternalReferrers(ctx.graph, movedNoteSet);

  const linksUpdated: LinkUpdateEntry[] = [];
  for (const sourcePath of referrers) {
    try {
      const content = await readFile(sourcePath, "utf8");
      const { content: updated, count } = rewritePathPrefixedWikilinks(content, oldRel, newRel);
      if (count > 0) {
        await writeFile(sourcePath, updated, "utf8");
        linksUpdated.push({ file: sourcePath, count });
      }
    } catch {
      // Best-effort: skip files that can't be read/written
    }
  }

  return {
    moved: true,
    oldPath: absoluteOld,
    newPath: absoluteNew,
    notesMoved,
    linksUpdated,
  };
}

export interface DeleteFolderInput {
  readonly path: string;
  readonly recursive: boolean;
}

export interface DeletedLink {
  readonly source: string;
  readonly line: number;
  readonly target: string;
}

export interface DeleteFolderOutput {
  readonly deleted: true;
  readonly path: string;
  readonly notesDeleted: number;
  readonly brokenLinks: readonly DeletedLink[];
}

export async function deleteFolder(
  input: DeleteFolderInput,
  ctx: WriteToolContext,
): Promise<DeleteFolderOutput> {
  const absolute = await resolveAndValidateFolderPath(input.path, ctx.vaultPath, "delete_folder");

  const vaultResolved = resolvePath(ctx.vaultPath);
  if (resolvePath(absolute) === vaultResolved) {
    throw new ToolValidationError("delete_folder: cannot delete the vault root");
  }
  if (!(await directoryExists(absolute))) {
    if (await fileExists(absolute)) {
      throw new ToolValidationError(`delete_folder: not a directory: ${input.path}`);
    }
    throw new ToolValidationError(`delete_folder: folder does not exist: ${input.path}`);
  }
  if (isPathInside(ctx.cacheDir, absolute)) {
    throw new ToolValidationError(
      `delete_folder: cannot delete a folder that contains FOAM_CACHE_DIR (${ctx.cacheDir})`,
    );
  }

  const notes = await listMarkdownFiles(absolute);
  const entries = await readdir(absolute);
  if (entries.length > 0 && input.recursive !== true) {
    throw new ToolValidationError(
      `delete_folder: folder is not empty; pass recursive: true to delete ${notes.length} notes`,
    );
  }

  const noteSet = new Set(notes);
  const brokenLinks: DeletedLink[] = [];
  for (const target of notes) {
    if (!ctx.graph.hasNode(target)) continue;
    ctx.graph.forEachInboundEdge(target, (_edge, attrs, source, _t, srcAttrs) => {
      if (srcAttrs.type !== "note") return;
      if (noteSet.has(source)) return;
      brokenLinks.push({ source, line: attrs.line, target });
    });
  }

  await rm(absolute, { recursive: true, force: true });

  return {
    deleted: true,
    path: absolute,
    notesDeleted: notes.length,
    brokenLinks,
  };
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    const s = await stat(path);
    return s.isDirectory();
  } catch {
    return false;
  }
}

function collectExternalReferrers(
  graph: DirectedGraph<GraphNodeAttrs, EdgeAttrs>,
  movedNotes: Set<string>,
): Set<string> {
  const referrers = new Set<string>();
  for (const target of movedNotes) {
    if (!graph.hasNode(target)) continue;
    graph.forEachInboundEdge(target, (_edge, _attrs, source, _t, srcAttrs) => {
      if (srcAttrs.type !== "note") return;
      if (movedNotes.has(source)) return;
      referrers.add(source);
    });
  }
  return referrers;
}

function rewritePathPrefixedWikilinks(
  source: string,
  oldRelFolder: string,
  newRelFolder: string,
): { content: string; count: number } {
  const oldPrefix = oldRelFolder.endsWith("/") ? oldRelFolder : oldRelFolder + "/";
  const oldPrefixLower = oldPrefix.toLowerCase();
  const newPrefix = newRelFolder.endsWith("/") ? newRelFolder : newRelFolder + "/";

  const FENCED_CODE_PATTERN = /(^|\n)(?:```|~~~)[^\n]*\n[\s\S]*?(?:\n(?:```|~~~)|$)/g;
  const INLINE_CODE_PATTERN = /`[^`\n]*`/g;
  const HTML_COMMENT_PATTERN = /<!--[\s\S]*?-->/g;
  // eslint-disable-next-line sonarjs/slow-regex
  const WIKILINK_PATTERN = /\[\[([^\]\n]+)\]\]/g;

  const codeRanges: { start: number; end: number }[] = [];
  let m: RegExpExecArray | null;
  for (const re of [FENCED_CODE_PATTERN, INLINE_CODE_PATTERN, HTML_COMMENT_PATTERN]) {
    const r = new RegExp(re.source, "g");
    while ((m = r.exec(source)) !== null) {
      codeRanges.push({ start: m.index, end: m.index + m[0].length });
    }
  }
  function isInsideCodeRange(offset: number): boolean {
    return codeRanges.some((r) => offset >= r.start && offset < r.end);
  }

  let count = 0;
  const result = source.replace(WIKILINK_PATTERN, (fullMatch, body: string, offset: number) => {
    if (isInsideCodeRange(offset)) return fullMatch;

    const pipeIdx = body.indexOf("|");
    const left = pipeIdx >= 0 ? body.slice(0, pipeIdx) : body;
    const aliasSuffix = pipeIdx >= 0 ? body.slice(pipeIdx) : "";
    const hashIdx = left.indexOf("#");
    const targetPart = hashIdx >= 0 ? left.slice(0, hashIdx) : left;
    const headingSuffix = hashIdx >= 0 ? left.slice(hashIdx) : "";
    const trimmed = targetPart.trim();

    if (!trimmed.toLowerCase().startsWith(oldPrefixLower)) return fullMatch;

    const rest = trimmed.slice(oldPrefix.length);
    count++;
    return "[[" + newPrefix + rest + headingSuffix + aliasSuffix + "]]";
  });

  return { content: result, count };
}
