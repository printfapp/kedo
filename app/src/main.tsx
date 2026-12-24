// The add-ons of this build first: they fill in lib/addons.ts before anything is shown.
import "@addons";
import { FileStore } from "@kedo/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { TrackerPage } from "./components/trackers/TrackerPage";
import { TrackersPage } from "./components/trackers/TrackersPage";
import { AskDialog } from "./components/ui/AskDialog";
import { FrameMenus } from "./components/ui/FrameMenus";
import "./index.css";
import { addons } from "./lib/addons";
import { desktop } from "./lib/desktop";
import { chooseWorkspace, flushWrites, kedo, openWorkspace, pickWorkspace } from "./lib/kedo";
import { installPlainInputs } from "./lib/plainInputs";
import { installRightButton } from "./lib/rightButton";
import { type ToTab, tabKey, toStrip } from "./lib/tabs";
import { startTheme } from "./lib/theme";
import { MissingFile, StartScreen } from "./routes/Start";
import { Shell } from "./routes/shell";
import { TabStrip } from "./routes/TabStrip";
import { HomePage, ProjectViewPage } from "./routes/views";

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } });

/** An add-on's wrapper around every page (to check something first), else none. */
const Gate = ({ children }: { children: React.ReactNode }) =>
  addons.Gate ? <addons.Gate>{children}</addons.Gate> : children;
const Dialogs = () => (addons.Dialogs ? <addons.Dialogs /> : null);

const rootRoute = createRootRoute({
  component: () => (
    <>
      <Gate>
        <Outlet />
      </Gate>
      <Dialogs />
      <AskDialog />
    </>
  ),
});

// The one place that picks a layout: another one an add-on has for this
// device (picked once at start), else the desktop's Shell and its routes.
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_app",
  beforeLoad: () => addons.beforeApp?.(),
  component: () => {
    const other = addons.layout;
    if (other?.active) return <other.App />;
    return (
      <>
        <Shell />
        {other?.Back && <other.Back />}
      </>
    );
  },
});

const homeRoute = createRoute({ getParentRoute: () => appRoute, path: "/", component: HomePage });

const projectViewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/p/$projectId/$view",
  component: ProjectViewPage,
});

const trackersRoute = createRoute({ getParentRoute: () => appRoute, path: "/trackers", component: TrackersPage });

const trackerRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/trackers/$trackerId",
  component: function TrackerRoute() {
    const { trackerId } = trackerRoute.useParams();
    return <TrackerPage trackerId={trackerId} />;
  },
});

const theirs = addons.routes?.({ root: rootRoute, app: appRoute }) ?? { root: [], app: [] };
const router = createRouter({
  routeTree: rootRoute.addChildren([
    ...(theirs.root as []),
    appRoute.addChildren([homeRoute, projectViewRoute, trackersRoute, trackerRoute, ...(theirs.app as [])]),
  ]),
  defaultPreload: "intent",
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("#root missing");
startTheme();
installRightButton();
installPlainInputs();

/** What shows before the app: the start screen, or why the file can't open (with the dialogs they use). */
const Before = ({ children }: { children: React.ReactNode }) => (
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {children}
      {/* The strip's kedo menu (a tab showing Start, or a file it can't find). */}
      {tabKey && <FrameMenus workspace={false} />}
      <Dialogs />
      <AskDialog />
    </QueryClientProvider>
  </StrictMode>
);

async function boot() {
  const app = createRoot(root as HTMLElement);
  pickWorkspace();
  // The desktop app's window: the tab strip, each tab a frame running this app for one workspace.
  if (desktop && !tabKey)
    return app.render(
      <StrictMode>
        <TabStrip />
      </StrictMode>,
    );
  // A tab closing: every change written first.
  window.addEventListener("message", (e) => {
    if (e.source === window.parent && (e.data as ToTab)?.type === "kedo:flush")
      void flushWrites().finally(() => toStrip({ type: "kedo:flushed" }));
  });
  if (chooseWorkspace)
    return app.render(
      <Before>
        <StartScreen />
      </Before>,
    );
  const opened = await openWorkspace();
  if (opened !== "ready")
    return app.render(
      <Before>
        <MissingFile error={opened === "missing" ? undefined : opened.error} />
      </Before>,
    );
  addons.onStart?.(queryClient);
  // Changes made elsewhere (the kedo command, Claude through MCP, a sync service):
  // looked for every 1.5 s and when the window comes back; then everything shown reloads.
  if (kedo instanceof FileStore) {
    const store = kedo;
    store.onReload(() => void queryClient.invalidateQueries());
    const look = () => void store.refresh().catch(() => {});
    setInterval(() => document.visibilityState === "visible" && look(), 1500);
    window.addEventListener("focus", look);
  }
  app.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
}
void boot();
