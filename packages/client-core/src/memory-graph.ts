import type {
  MemoryGraphEdgeKind,
  MemoryGraphNode,
  MemoryType,
  MethodParams,
  MethodResults,
} from "@pibot/protocol";

export const memoryGraphEdgeKinds: MemoryGraphEdgeKind[] = [
  "revision",
  "source",
  "co_used",
  "ownership",
  "lexical",
  "semantic",
  "conflict",
];

export const memoryGraphTypes: MemoryType[] = [
  "preference",
  "semantic",
  "episodic",
  "procedural",
  "constraint",
];

export const memoryGraphTone = {
  preference: "pink",
  semantic: "blue",
  episodic: "violet",
  procedural: "teal",
  constraint: "orange",
} as const satisfies Record<MemoryType, string>;

/** A graph label has a fixed slot; wide scripts consume two columns per character. */
export function memoryGraphLabel(text: string, columns: number) {
  let measured = 0;
  let label = "";
  for (const char of text) {
    const width =
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}]/u.test(
        char,
      )
        ? 2
        : 1;
    if (measured + width > columns - 1) return `${label}…`;
    measured += width;
    label += char;
  }
  return label;
}

export function memoryGraphRadius(node: MemoryGraphNode) {
  return Math.min(17, 6 + Math.log2(1 + node.usedCount) * 2.1);
}

export type MemoryGraphPage = MethodResults["memory.graph.list"];
type GraphScope = Pick<MethodParams["memory.graph.list"], "scope" | "ownerId">;

export async function* memoryGraphPages(
  read: (params: MethodParams["memory.graph.list"]) => Promise<MemoryGraphPage>,
  scope: GraphScope,
  signal: AbortSignal,
) {
  let nodesAfter: string | null | undefined;
  let edgesAfter: string | null | undefined;
  do {
    signal.throwIfAborted();
    const page = await read({
      ...scope,
      nodesLimit: nodesAfter === null ? 0 : 200,
      edgesLimit: edgesAfter === null ? 0 : 500,
      ...(nodesAfter ? { nodesAfter } : {}),
      ...(edgesAfter ? { edgesAfter } : {}),
    });
    if (
      (page.nextNodesAfter && page.nextNodesAfter === nodesAfter) ||
      (page.nextEdgesAfter && page.nextEdgesAfter === edgesAfter)
    )
      throw new Error("memory_graph_cursor_stalled");
    nodesAfter = page.nextNodesAfter;
    edgesAfter = page.nextEdgesAfter;
    yield page;
  } while (nodesAfter || edgesAfter);
}

export function memoryGraphLayout(
  nodes: readonly MemoryGraphNode[],
  width: number,
  collapsed: ReadonlySet<string>,
) {
  const buckets = new Map<string, { name: string | null; notes: MemoryGraphNode[] }>();
  for (const node of nodes) {
    const id = node.community?.id ?? `scope:${node.scope}:${node.ownerId}`;
    let bucket = buckets.get(id);
    if (!bucket) {
      bucket = { name: node.community?.name ?? null, notes: [] };
      buckets.set(id, bucket);
    }
    bucket.notes.push(node);
  }
  const points = new Map<string, { node: MemoryGraphNode; x: number; y: number }>();
  const groups: {
    id: string;
    name: string;
    x: number;
    y: number;
    rx: number;
    ry: number;
    count: number;
  }[] = [];
  let top = 24;
  let left = 24;
  let row = 0;
  const sorted = [...buckets].sort(
    (a, b) => Number(!!b[1].name) - Number(!!a[1].name) || b[1].notes.length - a[1].notes.length,
  );
  for (const [id, { name, notes }] of sorted) {
    const folded = collapsed.has(id);
    const count = notes.length;
    const cols = Math.min(
      folded ? 1 : Math.ceil(Math.sqrt(count * 1.5)),
      Math.max(1, Math.floor((width - 48) / 106)),
    );
    const rows = folded ? 0 : Math.ceil(count / cols);
    const boxW = cols * 106 + 24;
    const boxH = Math.max(68, rows * 74 + 46);
    if (left > 24 && left + boxW > width - 24) {
      top += row + 20;
      left = 24;
      row = 0;
    }
    const middle = left + boxW / 2;
    if (id && name)
      groups.push({ id, name, x: middle, y: top + boxH / 2, rx: boxW / 2, ry: boxH / 2, count });
    if (!folded)
      notes.forEach((node, index) => {
        const down = Math.floor(index / cols);
        const across = index % cols;
        const rowCount = Math.min(cols, count - down * cols);
        points.set(node.id, {
          node,
          x: middle + (across - (rowCount - 1) / 2) * 92 + (down % 2 ? 9 : -9),
          y: top + 44 + down * 74 + (across % 2 ? 10 : 0),
        });
      });
    left += boxW + 18;
    row = Math.max(row, boxH);
  }
  return { points, groups, height: Math.max(335, top + row + 24) };
}
