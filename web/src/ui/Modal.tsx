import { useEffect, useRef, type ReactNode } from "react";

const FOCUSABLE = "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex='-1'])";

// Dialog stack: only the topmost modal may close on Escape. A modal registered later
// than another window-level Escape listener (the meeting view) also stops the event
// from reaching listeners registered before it on the same target.
const stack: symbol[] = [];

/** Dialog frame variant: "game" is the in-world pixel window (settings, profile, shortcuts),
 *  "system" is the clean paper window for account surfaces. Visuals live in the stylesheets. */
export type ModalVariant = "game" | "system";

export function Modal({ title, onClose, children, wide, variant }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; variant?: ModalVariant }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const token = useRef(Symbol());
  useEffect(() => {
    stack.push(token.current);
    // contract for the office HUD (status menu, drawers): a dialog just took the layer
    window.dispatchEvent(new Event("tilework:modal-open"));
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // only the topmost dialog owns Escape; anything below it in the stack keeps its layer
        if (stack[stack.length - 1] !== token.current) return;
        e.stopImmediatePropagation();
        return close.current();
      }
      if (e.key !== "Tab" || !ref.current) return;
      // keep keyboard focus inside the dialog
      const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || !ref.current.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !ref.current.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", k);
    return () => {
      const i = stack.indexOf(token.current);
      if (i >= 0) stack.splice(i, 1);
      window.removeEventListener("keydown", k);
      prev?.focus?.();
    };
  }, []); // typing or changing tools must not reset focus in an already-open dialog
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={"modal" + (wide ? " wide" : "") + (variant ? " " + variant : "")} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}
