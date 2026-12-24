// The operations (ops.suite.ts) on a .kedo workspace, in memory.
import { FileStore } from "@kedo/client";
import { opsSuite } from "./ops.suite";

opsSuite([{ label: "a .kedo file", open: async () => ({ c: new FileStore(), close: async () => {} }) }]);
