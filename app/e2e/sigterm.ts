// Imported by the Playwright configs. A stop with SIGTERM (cmdbook's Stop, a process
// manager) is treated as Ctrl+C. Playwright stops its webServers (Vite, a throwaway test
// server, which then deletes its data) on SIGINT only. On SIGTERM it just exits,
// and the servers, in process groups of their own, are left holding their ports.
// Only in the runner (workers have TEST_WORKER_INDEX). A SIGTERM often comes twice (to
// the process group, and passed on by pnpm or npx): the first becomes one SIGINT, and
// later ones are ignored rather than killing the runner halfway through stopping.
// (A second SIGINT would make Playwright quit without stopping them; the config can
// also be loaded more than once, hence the flag.)
const g = globalThis as { __kedoSigterm?: "on" | "sent" };
if (!process.env.TEST_WORKER_INDEX && !g.__kedoSigterm) {
  g.__kedoSigterm = "on";
  process.on("SIGTERM", () => {
    if (g.__kedoSigterm === "sent") return;
    g.__kedoSigterm = "sent";
    process.kill(process.pid, "SIGINT");
  });
}
