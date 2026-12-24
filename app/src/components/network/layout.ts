// ELK "layered" layout for the Network view: tasks flow left → right along
// their links; with grouping on, parent tasks become frames around their
// children (compound nodes, positions relative to the frame).
import ELK, { type ElkNode } from "elkjs/lib/elk.bundled.js";

export const NODE_W = 220;
export const NODE_H = 66;
const GROUP_PAD = "[top=34,left=14,bottom=14,right=14]";

export interface NetTask {
  id: string;
  parentId: string | null;
}
export interface NetLink {
  id: string;
  predId: string;
  succId: string;
}
export interface Placed {
  id: string;
  /** Relative to the frame when parentId is set. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Frame (parent task) this box sits in; grouping only. */
  parentId: string | null;
  group: boolean;
}

const SPACING = {
  "elk.layered.spacing.nodeNodeBetweenLayers": "64",
  "elk.spacing.nodeNode": "22",
  "elk.layered.spacing.edgeNodeBetweenLayers": "24",
};

const elk = new ELK();

/** Tasks in grid order; `groups` = ids drawn as frames (summaries, when grouping). */
export async function layoutNetwork(
  tasks: readonly NetTask[],
  links: readonly NetLink[],
  groups: ReadonlySet<string>,
): Promise<Placed[]> {
  const shown = new Set(tasks.map((t) => t.id));
  const kids = new Map<string | null, NetTask[]>();
  for (const t of tasks) {
    const p = t.parentId && groups.has(t.parentId) && shown.has(t.parentId) ? t.parentId : null;
    kids.set(p, [...(kids.get(p) ?? []), t]);
  }
  const build = (t: NetTask): ElkNode =>
    groups.has(t.id) && kids.has(t.id)
      ? {
          id: t.id,
          layoutOptions: { "elk.padding": GROUP_PAD, ...SPACING },
          children: (kids.get(t.id) ?? []).map(build),
        }
      : { id: t.id, width: NODE_W, height: NODE_H };

  const graph: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      ...SPACING,
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "elk.edgeRouting": "SPLINES",
    },
    children: (kids.get(null) ?? []).map(build),
    edges: links
      .filter((l) => shown.has(l.predId) && shown.has(l.succId))
      .map((l) => ({ id: l.id, sources: [l.predId], targets: [l.succId] })),
  };

  const out = await elk.layout(graph);
  const placed: Placed[] = [];
  const walk = (n: ElkNode, parentId: string | null) => {
    for (const c of n.children ?? []) {
      // Parents first: React Flow needs a frame before its children.
      placed.push({
        id: c.id,
        x: c.x ?? 0,
        y: c.y ?? 0,
        w: c.width ?? NODE_W,
        h: c.height ?? NODE_H,
        parentId,
        group: c.children != null && c.children.length > 0,
      });
      walk(c, c.id);
    }
  };
  walk(out, null);
  return placed;
}
