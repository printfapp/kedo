// Settings › Command line (desktop app): put the `kedo` command shipped inside
// the app on the PATH, or take it off, and how to start.
import { useEffect, useState } from "react";
import { addons } from "@/lib/addons";
import { type CliStatus, cli } from "@/lib/desktop";
import { connection, inFile } from "@/lib/kedo";
import { Button } from "./button";

export const quote = (p: string) => (/\s/.test(p) ? `"${p}"` : p);

export function Line({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded bg-chip px-1.5 py-0.5 text-xs select-all" title={text}>
        {text}
      </code>
      <button
        type="button"
        className="text-xs text-muted hover:text-ink"
        onClick={() => {
          void navigator.clipboard.writeText(text).then(() => setCopied(true));
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function CommandLineSection() {
  const [st, setSt] = useState<CliStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const Other = addons.CommandLine;
  useEffect(() => {
    cli.status().then(setSt, (e) => setError(String(e)));
  }, []);
  const act = async (f: () => Promise<CliStatus>) => {
    setBusy(true);
    setError("");
    try {
      setSt(await f());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  if (!st)
    return error ? (
      <section aria-label="Command line" className="flex flex-col gap-1.5 border-t border-line pt-2">
        <span className="text-[11px] font-semibold tracking-wide text-muted uppercase">Command line</span>
        <div role="alert" className="text-xs text-red-700">
          {error}
        </div>
      </section>
    ) : null;
  const dir = st.path.replace(/[\\/][^\\/]+$/, "");
  return (
    <section aria-label="Command line" className="flex flex-col gap-1.5 border-t border-line pt-2">
      <span className="text-[11px] font-semibold tracking-wide text-muted uppercase">Command line</span>
      {!st.bundled ? (
        <div className="text-xs text-muted">This build has no {st.name} command inside.</div>
      ) : st.installed ? (
        <>
          <div className="flex items-center gap-2 text-xs">
            <span className="flex-1">
              <code>{st.name}</code> is installed: {st.path}
            </span>
            <Button variant="ghost" disabled={busy} onClick={() => void act(cli.remove)}>
              Remove
            </Button>
          </div>
          {!st.onPath && (
            <div className="text-xs text-amber-700">
              {dir} isn't on your PATH yet: open a new terminal (or sign out and in), or add it to your PATH.
            </div>
          )}
          {inFile ? (
            // The command follows the file open in the app; --file pins one.
            <>
              <div className="text-xs text-muted">
                It works on the file open here, as you do (changes show up here as they're made). Let Claude use it
                (MCP):
              </div>
              <Line text={`claude mcp add ${st.name} -- ${quote(st.path)} mcp`} />
              <div className="text-xs text-muted">
                Always this file, whatever is open: add <code>--file {quote(connection.path ?? "")}</code>.
              </div>
            </>
          ) : (
            Other && <Other name={st.name} path={st.path} />
          )}
          <div className="text-xs text-muted">
            <code>{st.name} help</code> lists the commands.
          </div>
        </>
      ) : (
        <>
          <div className="text-xs text-muted">
            Use kedo from a terminal, and from AI assistants such as Claude (MCP). It goes in {dir}.
          </div>
          {st.other && (
            <div className="text-xs text-amber-700">
              {st.path} already exists and isn't kedo's: remove or rename it first.
            </div>
          )}
          <Button className="self-start" disabled={busy || st.other} onClick={() => void act(cli.install)}>
            Install the {st.name} command
          </Button>
        </>
      )}
      {error && (
        <div role="alert" className="text-xs text-red-700">
          {error}
        </div>
      )}
    </section>
  );
}
