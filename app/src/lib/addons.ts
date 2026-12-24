// What the app can be given beyond .kedo files: workspaces kept somewhere else,
// pages and dialogs of their own, and things shown in the app's own screens.
// `src/addons.ts` fills this in at start, before anything is shown; a build
// without it (src/addons.none.ts) is the desktop app on .kedo files, and every
// place below simply shows nothing.
//
// The app's code reads it only inside functions and components (never while
// its modules load), as the add-ons' own modules use the app's.
import type { KedoStore, User } from "@kedo/client";
import type { Project } from "@kedo/core";
import type { QueryClient } from "@tanstack/react-query";
import type { AnyRoute } from "@tanstack/react-router";
import type { ComponentType, ReactNode } from "react";
import type { Connection } from "./connections";

/** A menu item's run: closes the menu, runs it, says what went wrong. */
export type Act = (f: () => unknown) => () => void;

export interface Addons {
  // ---- workspaces that aren't .kedo files ----

  /** The saved workspace a browser page (not the desktop app) starts with. */
  webConnection?: () => Connection;
  /** The store of a workspace that isn't a file; called once, before the app shows. */
  openStore?: (c: Connection) => KedoStore;
  /** Once the store is open, before the app shows. */
  onStart?: (qc: QueryClient) => void;
  /** Before the app's pages (not the add-on's own): throws a redirect when they can't show yet. */
  beforeApp?: () => void;
  /** Pages of its own: under the root, and inside the app's frame. */
  routes?: (parents: { root: AnyRoute; app: AnyRoute }) => { root: AnyRoute[]; app: AnyRoute[] };
  /** Around every page (to check something first). */
  Gate?: ComponentType<{ children: ReactNode }>;
  /** Next to every page and the start screen: its dialogs. */
  Dialogs?: ComponentType;
  /** Who is signed in (null: no one yet); undefined for a file ("Me"). */
  useUser?: () => User | null | undefined;
  /** Whether there's room for more; when not, says why and returns false. */
  useRoom?: () => (more: { workspaces?: number; projects?: number }) => boolean;
  /** After projects are made or deleted. */
  projectsChanged?: (qc: QueryClient) => void;

  // ---- places in the app's screens ----

  /** Above the page. */
  Banner?: ComponentType;
  /** The workspace menu: its name (a workspace that isn't a file), more places to switch to, more actions. */
  workspaceMenu?: {
    useLabel: () => { name: string; title: string; icon: ReactNode };
    Places: ComponentType<{ act: Act }>;
    Actions: ComponentType<{ act: Act }>;
  };
  /** In the avatar's menu, above Settings. */
  AccountMenu?: ComponentType<{ close: () => void }>;
  /** At the bottom of the sidebar. */
  SidebarEnd?: ComponentType;
  /** In Settings, after the app's own, in this order. */
  settingsSections?: ComponentType[];
  /** A dot on the avatar and its Settings item: an update is there ("available") or installed ("ready"). */
  useBadge?: () => "available" | "ready" | null;
  /** In a project's Import / Export, after the export. */
  ProjectShare?: ComponentType<{ project: Project }>;
  /** Settings › Command line, for a workspace that isn't a file. */
  CommandLine?: ComponentType<{ name: string; path: string }>;
  /** The start screen: a line after "Your plans … in a workspace", and more under Recent. */
  startScreen?: { intro?: ReactNode; More?: ComponentType };
  /** A tab of a workspace that isn't a file. */
  tabs?: { label: (c: Connection) => string; title: (c: Connection) => string; icon: ReactNode };
  /**
   * Another layout for this device, picked once at start. `Back`: shown over
   * the desktop layout when it was chosen instead (a way back to this one).
   */
  layout?: { active: boolean; App: ComponentType; Back?: ComponentType };
}

export const addons: Addons = {};

/** Who is signed in: an add-on's account, else "Me" (a file). */
const ME: User = { id: "me", email: "", name: "Me" };
export function useUser(): User | null {
  const u = (addons.useUser ?? (() => undefined))();
  return u === undefined ? ME : u;
}

/** Whether there's room for more (an add-on may limit it); says why not. */
export function useRoom(): (more: { workspaces?: number; projects?: number }) => boolean {
  return (addons.useRoom ?? (() => () => true))();
}
