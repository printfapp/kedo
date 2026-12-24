// A dialog moved by dragging its header, and put back with a double-click there.
// Where it was left is kept per dialog while the app is open, so it opens there
// again. Some of it always stays on screen, its top edge too (the header to drag).
//
//   const move = useMovable(ref, "new-task");
//   <dialog ref={ref}>…<div {...move} className="cursor-move …">header</div>
//
// Buttons, fields and links in the header work as before: a press on them
// doesn't start a drag.
import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useLayoutEffect,
} from "react";

interface Offset {
  x: number;
  y: number;
}

const where = new Map<string, Offset>();
/** How much of the dialog stays on screen at least (px). */
const KEEP = 48;
const INTERACTIVE = "button, input, select, textarea, a, label, [role='button']";

const place = (el: HTMLElement, p: Offset) => {
  el.style.translate = p.x || p.y ? `${p.x}px ${p.y}px` : "";
};
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** Props for a dialog's header: drag it to move the dialog, double-click it to put it back. */
export function useMovable(ref: RefObject<HTMLElement | null>, key: string) {
  // Every render: a dialog that was moved opens where it was left.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) place(el, where.get(key) ?? { x: 0, y: 0 });
  });

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const el = ref.current;
      if (!el || e.button !== 0 || (e.target as HTMLElement).closest(INTERACTIVE)) return;
      e.preventDefault();
      const start = where.get(key) ?? { x: 0, y: 0 };
      // Where it would be unmoved, to keep it on screen.
      const r = el.getBoundingClientRect();
      const left = r.left - start.x;
      const top = r.top - start.y;
      const x0 = e.clientX;
      const y0 = e.clientY;
      const move = (ev: PointerEvent) => {
        const p = {
          x: clamp(start.x + ev.clientX - x0, KEEP - left - r.width, window.innerWidth - left - KEEP),
          y: clamp(start.y + ev.clientY - y0, -top, window.innerHeight - top - KEEP),
        };
        where.set(key, p);
        place(el, p);
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        document.body.style.cursor = "";
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      document.body.style.cursor = "grabbing";
    },
    [ref, key],
  );

  const onDoubleClick = useCallback(
    (e: ReactMouseEvent<HTMLElement>) => {
      const el = ref.current;
      if (!el || (e.target as HTMLElement).closest(INTERACTIVE)) return;
      where.delete(key);
      place(el, { x: 0, y: 0 });
    },
    [ref, key],
  );

  return { onPointerDown, onDoubleClick, title: "Drag to move · double-click to put it back", "data-movable": "" };
}
