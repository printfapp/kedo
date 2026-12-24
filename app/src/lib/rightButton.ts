// The right mouse button, app-wide: while it's held the
// wheel moves through time and a drag pans, and neither may open a context menu.
// macOS fires "contextmenu" on press, before we know it's a drag or a scroll, so
// the menu is held back until release and shown only for a plain right-click.

const state = {
  down: false,
  moved: false,
  x: 0,
  y: 0,
  held: null as { target: EventTarget; x: number; y: number } | null,
};

/** True while the right button is held (pointer events, or the wheel event's own buttons). */
export function rightHeld(e?: { buttons?: number }): boolean {
  return state.down || !!(e && (e.buttons ?? 0) & 2);
}

/** A wheel or drag used the right button: no menu when it's released. */
export function rightUsed() {
  if (state.down) state.moved = true;
}

let installed = false;
export function installRightButton() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== 2) return;
      Object.assign(state, { down: true, moved: false, x: e.clientX, y: e.clientY, held: null });
    },
    true,
  );
  window.addEventListener(
    "pointermove",
    (e) => {
      if (state.down && Math.abs(e.clientX - state.x) + Math.abs(e.clientY - state.y) > 4) state.moved = true;
    },
    true,
  );
  // When a drag or wheel used the button: a menu arriving just after release
  // (Windows, Linux) is dropped too.
  let usedAt = 0;
  const release = (e: PointerEvent | MouseEvent) => {
    if (e.button !== 2 || !state.down) return;
    state.down = false;
    const held = state.held;
    state.held = null;
    if (state.moved) usedAt = performance.now();
    else if (held) {
      const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: held.x, clientY: held.y });
      (ev as MouseEvent & { kedoReplay?: boolean }).kedoReplay = true;
      held.target.dispatchEvent(ev);
    }
  };
  window.addEventListener("pointerup", release, true);
  window.addEventListener("mouseup", release, true);
  window.addEventListener(
    "contextmenu",
    (e) => {
      if ((e as MouseEvent & { kedoReplay?: boolean }).kedoReplay) return;
      if (state.down) {
        // Pressed, not released yet (macOS): wait for the release.
        e.preventDefault();
        e.stopPropagation();
        if (!state.held && e.target) state.held = { target: e.target, x: e.clientX, y: e.clientY };
      } else if (performance.now() - usedAt < 500) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );
  window.addEventListener("blur", () => Object.assign(state, { down: false, moved: false, held: null }));
}
