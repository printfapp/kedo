// Runs a command (a webServer of the Playwright configs, e.g. Vite) for as long as
// whoever started this is there. Playwright stops its webServers when it stops
// properly; killed instead (SIGKILL, its terminal closed), it can't, and Vite would
// hold its port until stopped by hand. This notices and stops the command too.
//   node e2e/while-parent.mjs node_modules/.bin/vite --port 1431 …
// The command itself, not through pnpm, so stopping it stops the server. It stays in this
// process group, which is what Playwright kills when it stops a webServer.
import { spawn } from "node:child_process";

const [cmd, ...args] = process.argv.slice(2);
const child = spawn(cmd, args, { stdio: "inherit" });
const signal = (s) => {
  try {
    child.kill(s);
  } catch {}
};
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  signal("SIGTERM");
  setTimeout(() => {
    signal("SIGKILL");
    process.exit(0);
  }, 2000).unref();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
child.on("exit", (code, sig) => process.exit(code ?? (sig ? 1 : 0)));
const parent = process.ppid;
setInterval(() => process.ppid !== parent && stop(), 1000).unref();
