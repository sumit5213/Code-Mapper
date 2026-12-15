import type { ClassifyInput, FileInput, FolderFile, FolderInput, NeighbourFacts } from "@/lib/ai/prompts";
import { foldDirectories } from "@/lib/graph/fold";
import { EDGE_KINDS, type EdgeKind, type ParsedFile, type ParseResult } from "@/lib/parser/types";
import type { ModelRole } from "@/lib/roles";

export function buildGuestFileInput(
  result: ParseResult,
  modelRoles: Record<string, ModelRole>,
  path: string,
): { file: { path: string; hash: string }; input: FileInput; classify: ClassifyInput } | null {
  const skipped = result.coverage.files.skippedFiles.find((f) => f.path === path);
  if (skipped) {
    throw new Error(`${path} was skipped by the parser, so there's nothing parsed to explain`);
  }

  const byPath = new Map(result.files.map((f) => [f.path, f]));
  const file = byPath.get(path);
  if (!file) return null;

  const imports = new Map<string, NeighbourFacts>();
  const importedBy = new Map<string, NeighbourFacts>();

  for (const e of result.edges) {
    const outgoing = e.source === path;
    const incoming = e.target === path;
    if (!outgoing && !incoming) continue;

    if (outgoing) {
      const target = byPath.get(e.target);
      if (!target) throw new Error(`An edge of ${path} points at a file that isn't stored`);
      addNeighbour(imports, target, e.kind, e.typeOnly);
    }
    if (incoming) {
      const source = byPath.get(e.source);
      if (!source) throw new Error(`An edge of ${path} points at a file that isn't stored`);
      addNeighbour(importedBy, source, e.kind, e.typeOnly);
    }
  }

  const role = file.role ?? modelRoles[file.path] ?? null;
  const input: FileInput = {
    path: file.path,
    hash: file.hash,
    role,
    reachedBy: file.reachedBy,
    exports: file.exports,
    imports: sortedNeighbours(imports),
    importedBy: sortedNeighbours(importedBy),
  };

  const classify: ClassifyInput = {
    path: file.path,
    hash: file.hash,
    exports: file.exports,
    imports: input.imports.map((n) => ({ path: n.path, role: n.role })),
    importedBy: input.importedBy.map((n) => ({ path: n.path, role: n.role })),
  };

  return { file: { path: file.path, hash: file.hash }, input, classify };
}

export function buildGuestFolderInput(result: ParseResult, dir: string): FolderInput | null {
  const group = foldDirectories(result.files).groups.find((g) => g.dir === dir);
  if (!group) return null;

  const inside = new Set(group.files);
  const incoming = new Map<string, { from: string; to: string }>();
  const outgoing = new Map<string, { from: string; to: string }>();

  for (const e of result.edges) {
    if (!inside.has(e.source) && inside.has(e.target)) {
      incoming.set(`${e.source}\0${e.target}`, { from: e.source, to: e.target });
    }
    if (inside.has(e.source) && !inside.has(e.target)) {
      outgoing.set(`${e.source}\0${e.target}`, { from: e.source, to: e.target });
    }
  }

  const byPath = new Map(result.files.map((f) => [f.path, f]));
  const members: FolderFile[] = group.files.map((p) => {
    const f = byPath.get(p);
    if (!f) throw new Error(`Folded file ${p} isn't in the file list it was folded from`);
    // Only convention roles go into folder prompts, matching loadFolderInput.
    return { path: f.path, hash: f.hash, role: f.role, exports: f.exports, fanIn: f.fanIn, fanOut: f.fanOut };
  });

  const order = (a: { from: string; to: string }, b: { from: string; to: string }) =>
    a.from.localeCompare(b.from) || a.to.localeCompare(b.to);

  return {
    dir,
    files: members,
    incoming: [...incoming.values()].sort(order),
    outgoing: [...outgoing.values()].sort(order),
  };
}

function addNeighbour(into: Map<string, NeighbourFacts>, other: ParsedFile, kind: EdgeKind, typeOnly: boolean): void {
  const existing = into.get(other.path);
  if (!existing) {
    // Only convention roles go into neighbour facts, matching loadFileInput.
    into.set(other.path, {
      path: other.path,
      role: other.role,
      exports: other.exports,
      kinds: [kind],
      typeOnly,
    });
    return;
  }
  if (!existing.kinds.includes(kind)) existing.kinds.push(kind);
  existing.typeOnly &&= typeOnly;
}

function sortedNeighbours(map: Map<string, NeighbourFacts>): NeighbourFacts[] {
  return [...map.values()]
    .map((n) => ({ ...n, kinds: EDGE_KINDS.filter((k) => n.kinds.includes(k)) }))
    .sort((a, b) => a.path.localeCompare(b.path));
}
