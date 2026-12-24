// The desktop app before a workspace is open: the start screen (New
// workspace…, Open…, Recent; an add-on's own under it), and "Can't find
// <file>" when the file in use isn't there any more.
import { FileStore, newWorkspace } from "@kedo/client";
import { FilePlus2, FileText, FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { addons } from "@/lib/addons";
import {
  type Connection,
  fileName,
  forgetFile,
  leaveWorkspace,
  moveFile,
  openFile,
  recentFiles,
} from "@/lib/connections";
import { files } from "@/lib/desktop";
import { fmtDur } from "@/lib/format";
import { connection } from "@/lib/kedo";
import { cn } from "@/lib/utils";

/**
 * Makes a new .kedo file where the person says, and opens it: "Me", the ready-made
 * trackers, and a first project named after the file, starting at the next whole
 * hour, so it opens on that project's Gantt (no empty page first).
 */
export async function newWorkspaceFile(): Promise<void> {
  const path = await files.pickSave("My plans.kedo");
  if (!path) return;
  const store = new FileStore(newWorkspace());
  await store.createProject({ name: fileName(path) || "My plans", startAt: Math.ceil(Date.now() / 3_600_000) * 60 });
  await files.write(path, store.toText());
  openFile(path);
}

/** Asks for a .kedo file and opens it. */
export async function openWorkspaceFile(): Promise<void> {
  const path = await files.pickOpen();
  if (path) openFile(path);
}

/** "2h ago". */
const ago = (ms: number) => {
  const min = Math.floor((Date.now() - ms) / 60000);
  return min < 1 ? "just now" : `${fmtDur(min)} ago`;
};

export function StartScreen() {
  const [recent, setRecent] = useState<(Connection & { missing?: boolean })[]>(() => recentFiles());
  const [error, setError] = useState("");
  // Which recent files are there now.
  useEffect(() => {
    const list = recentFiles();
    if (!list.length) return;
    void files
      .exist(list.map((c) => c.path ?? ""))
      .then((there) => setRecent(list.map((c, i) => ({ ...c, missing: !there[i] }))))
      .catch(() => {});
  }, []);
  const run = (f: () => Promise<void>) => () => void f().catch((e) => setError(String(e)));
  const More = addons.startScreen?.More;

  return (
    <div className="flex h-full items-center justify-center bg-ground p-6">
      <div className="flex w-[640px] max-w-full flex-col gap-5 rounded-2xl bg-panel p-7 shadow-sm ring-1 ring-line">
        <div className="flex flex-col gap-1.5">
          <h1 className="m-0 text-[22px] font-bold tracking-tight">Welcome to kedo</h1>
          <p className="m-0 leading-normal text-muted">
            Your plans, people and trackers live in a workspace: a <strong className="text-ink">.kedo file</strong> on
            this computer{addons.startScreen?.intro}.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Tile
            icon={<FilePlus2 size={26} aria-hidden />}
            title="New workspace…"
            sub="A new .kedo file"
            onClick={run(newWorkspaceFile)}
          />
          <Tile
            icon={<FolderOpen size={26} aria-hidden />}
            title="Open…"
            sub="A .kedo file"
            onClick={run(openWorkspaceFile)}
          />
        </div>
        {error && (
          <div role="alert" className="rounded-md bg-warn-bg px-3 py-2 text-warn-fg">
            {error}
          </div>
        )}
        {recent.length > 0 && (
          <section aria-label="Recent" className="flex flex-col gap-1">
            <div className="px-2.5 text-[11px] font-semibold tracking-wide text-muted uppercase">Recent</div>
            {recent.map((c) => (
              <RecentRow
                key={c.id}
                c={c}
                gone={() => {
                  forgetFile(c.id);
                  setRecent(recent.filter((x) => x.id !== c.id));
                }}
                located={(path) => {
                  moveFile(c.id, path);
                  openFile(path);
                }}
              />
            ))}
          </section>
        )}
        {More && <More />}
      </div>
    </div>
  );
}

function Tile(p: { icon: React.ReactNode; title: string; sub: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={p.onClick}
      className="flex items-center gap-3 rounded-xl border border-line bg-panel px-4 py-3.5 text-left text-accent hover:border-accent hover:bg-accent-soft"
    >
      {p.icon}
      <span className="flex flex-col gap-0.5">
        <span className="text-[14px] font-semibold text-ink">{p.title}</span>
        <span className="text-[12px] text-muted">{p.sub}</span>
      </span>
    </button>
  );
}

function RecentRow({
  c,
  gone,
  located,
}: {
  c: Connection & { missing?: boolean };
  gone: () => void;
  located: (p: string) => void;
}) {
  const path = c.path ?? "";
  const where = path.replace(/[\\/][^\\/]*$/, "");
  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={() => (c.missing ? undefined : openFile(path))}
        disabled={c.missing}
        title={c.missing ? `Can't find it at ${path}` : path}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-ground disabled:hover:bg-transparent"
      >
        <FileText size={16} aria-hidden className={cn("shrink-0", c.missing ? "text-muted" : "text-accent")} />
        <span className="font-semibold">{fileName(path)}</span>
        <span className="min-w-0 flex-1 truncate text-muted">{where}</span>
        <span className={cn("shrink-0 text-[12px]", c.missing ? "text-now" : "text-muted")}>
          {c.missing ? "Can't find it" : c.openedAt ? ago(c.openedAt) : ""}
        </span>
      </button>
      {c.missing && (
        <>
          <Button
            variant="ghost"
            size="sm"
            onClick={async () => {
              const p = await files.pickOpen();
              if (p) located(p);
            }}
          >
            Locate…
          </Button>
          <Button variant="ghost" size="sm" onClick={gone}>
            Remove
          </Button>
        </>
      )}
    </div>
  );
}

/** The file in use isn't there any more: find it, try again, or go back to the start. */
export function MissingFile({ error }: { error?: string }) {
  const path = connection.path ?? "";
  return (
    <div className="flex h-full items-center justify-center bg-ground p-6">
      <div
        role="alert"
        className="flex w-[520px] max-w-full flex-col gap-3 rounded-xl bg-panel p-6 shadow-sm ring-1 ring-line"
      >
        <h1 className="m-0 text-[17px] font-semibold">
          {error ? `Can't open ${fileName(path)}` : `Can't find ${fileName(path)}.kedo`}
        </h1>
        <p className="m-0 text-muted">
          {error ?? `It was at ${path}. Was it moved or renamed, or is its disk not connected?`}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            onClick={async () => {
              const p = await files.pickOpen();
              if (!p) return;
              moveFile(connection.id, p);
              openFile(p);
            }}
          >
            Locate…
          </Button>
          <Button onClick={() => window.location.reload()}>Try again</Button>
          <Button
            onClick={() => {
              forgetFile(connection.id);
              leaveWorkspace();
            }}
          >
            Remove from Recent
          </Button>
          <Button onClick={leaveWorkspace}>Other workspaces…</Button>
        </div>
      </div>
    </div>
  );
}
