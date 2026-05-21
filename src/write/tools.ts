import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename as pathBasename, dirname, isAbsolute, resolve as resolvePath } from "node:path";
import type { DirectedGraph } from "graphology";
import matter from "gray-matter";

import { ToolValidationError } from "../errors.js";
import { isInsideVaultAsync } from "../path-util.js";
import type { EdgeAttrs, GraphNodeAttrs } from "../graph/builder.js";
import { rewriteWikilinksInSource } from "./link-updater.js";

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
