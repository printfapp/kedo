// `kedo mcp`: a Model Context Protocol server over stdio (newline-delimited
// JSON-RPC 2.0). Tools are the @kedo/ops operations; their input schemas come
// from the same zod definitions the CLI uses, never written by hand.
import { createInterface } from "node:readline";
import { type Ctx, OPS, type Op, OpError } from "@kedo/ops";
import { z } from "zod";

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export const toolName = (op: Op) => `kedo_${op.name}`;

export function toolList() {
  return OPS.map((op) => {
    const { $schema: _drop, ...schema } = z.toJSONSchema(op.input) as Record<string, unknown>;
    return {
      name: toolName(op),
      title: op.title,
      description: op.description,
      inputSchema: schema,
      annotations: {
        title: op.title,
        readOnlyHint: !!op.readOnly,
        destructiveHint: !!op.destructive,
        openWorldHint: false,
      },
    };
  });
}

const INSTRUCTIONS = [
  "kedo is a minute-accurate planner (tasks, links, people, tags, timers, routines).",
  "To plan a day: call kedo_agenda first to see what is there, then kedo_add with one quick-add line per task (see its description for the syntax), then kedo_agenda again to show the result.",
  "Tasks are referred to by WBS number (from kedo_tasks / kedo_agenda), text id or name. Times are in the project's time zone.",
  "Routines repeat (↻). A routine's day is <routine>@<day>, e.g. wake@today or 4@2026-12-10, as kedo_agenda shows; check/done/log/start act on that day. kedo_update on a day takes scope: day (default), following or all. A task added under a routine (^routine) is a part of each day.",
  "Ask before deleting tasks or applying an import that deletes tasks.",
].join("\n");

type Json = Record<string, unknown>;

export async function serveMcp(getCtx: () => Promise<Ctx>, version: string): Promise<void> {
  const send = (msg: Json) => process.stdout.write(`${JSON.stringify(msg)}\n`);
  const reply = (id: unknown, result: unknown) => send({ jsonrpc: "2.0", id, result });
  const fail = (id: unknown, code: number, message: string) => send({ jsonrpc: "2.0", id, error: { code, message } });
  let ctx: Ctx | null = null;

  const call = async (name: string, args: unknown) => {
    const op = OPS.find((o) => toolName(o) === name);
    if (!op) return { content: [{ type: "text", text: `Unknown tool ${name}.` }], isError: true };
    const parsed = op.input.safeParse(args ?? {});
    if (!parsed.success)
      return {
        content: [{ type: "text", text: `Invalid arguments: ${z.prettifyError(parsed.error)}` }],
        isError: true,
      };
    try {
      // Each call: the workspace may have changed (the app opened another file).
      ctx = await getCtx();
      const r = await op.run(ctx, parsed.data);
      const structured = r.data && typeof r.data === "object" && !Array.isArray(r.data) ? r.data : { result: r.data };
      return { content: [{ type: "text", text: r.text }], structuredContent: structured };
    } catch (e) {
      const msg = e instanceof OpError ? e.message : `kedo: ${(e as Error).message}`;
      if (!(e instanceof OpError)) ctx = null; // e.g. expired sign-in: try again next time
      return { content: [{ type: "text", text: msg }], isError: true };
    }
  };

  const rl = createInterface({ input: process.stdin });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg: Json;
    try {
      msg = JSON.parse(line) as Json;
    } catch {
      fail(null, -32700, "Parse error");
      continue;
    }
    const { id, method, params } = msg as { id?: unknown; method?: string; params?: Json };
    if (id === undefined) continue; // notifications (initialized, cancelled…)
    try {
      if (method === "initialize") {
        const asked = String(params?.protocolVersion ?? "");
        reply(id, {
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "kedo", title: "kedo", version },
          instructions: INSTRUCTIONS,
        });
      } else if (method === "ping") reply(id, {});
      else if (method === "tools/list") reply(id, { tools: toolList() });
      else if (method === "tools/call") reply(id, await call(String(params?.name ?? ""), params?.arguments));
      else if (method === "resources/list") reply(id, { resources: [] });
      else if (method === "prompts/list") reply(id, { prompts: [] });
      else fail(id, -32601, `Method not found: ${method}`);
    } catch (e) {
      fail(id, -32603, (e as Error).message);
    }
  }
}
