import { basename } from "node:path";

const FENCED_CODE_PATTERN = /(^|\n)(?:```|~~~)[^\n]*\n[\s\S]*?(?:\n(?:```|~~~)|$)/g;
const INLINE_CODE_PATTERN = /`[^`\n]*`/g;
const HTML_COMMENT_PATTERN = /<!--[\s\S]*?-->/g;
// Character class [^\]\n] excludes "]" so no backtracking risk with the trailing \]\]
// eslint-disable-next-line sonarjs/slow-regex
const WIKILINK_PATTERN = /\[\[([^\]\n]+)\]\]/g;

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

  const codeRanges: { start: number; end: number }[] = [];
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
