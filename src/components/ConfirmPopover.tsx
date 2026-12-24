/**
 * One confirm pattern for destructive or irreversible actions (24 Dec audit, A58).
 *
 * The browser's `window.confirm` (aptitude's Leave, the course library's Take down) and one-click "Discard this
 * plan" gave three different answers to "are you sure?". This is the one: anchored to the button that asked, a
 * title, the consequence in one sentence, the action and a safe default. Focus starts on the safe default (so Enter
 * never destroys by accident), Escape and a click outside cancel, and focus goes back to the button.
 *
 * A popover is for undoable or contained actions (End, Leave, Discard, Remove). Deleting a resume or everything
 * gets a proper dialog that names what goes (A58, as agreed).
 *
 *   <ConfirmPopover title="End this interview?" consequence="You'll get notes on what you answered."
 *     confirmLabel="End interview" onConfirm={end}>
 *     {(trigger) => <button {...trigger}>End interview</button>}
 *   </ConfirmPopover>
 */
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";

export interface ConfirmTrigger {
  ref: RefObject<HTMLButtonElement | null>;
  onClick: () => void;
  "aria-expanded": boolean;
  "aria-haspopup": "dialog";
}

export function ConfirmPopover({
  title,
  consequence,
  confirmLabel,
  cancelLabel = "Cancel",
  onConfirm,
  align = "right",
  destructive = true,
  className = "",
  children,
}: {
  title: string;
  /** One sentence: what happens, and what is kept. */
  consequence: ReactNode;
  confirmLabel: string;
  /** The safe default, focused first: "Keep going", "Stay", "Cancel". */
  cancelLabel?: string;
  onConfirm: () => void;
  /** Which edge of the button the popover lines up with. */
  align?: "left" | "right";
  /** Destructive actions read in the contested ink; a neutral one (Leave a section) in the plain ink. */
  destructive?: boolean;
  /** Extra classes for the wrapper, e.g. "w-full" when the trigger fills its column. */
  className?: string;
  children: (trigger: ConfirmTrigger) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const safe = useRef<HTMLButtonElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const titleId = useId();

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) opener.current?.focus();
  };

  useEffect(() => {
    if (!open) return undefined;
    safe.current?.focus();
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (box.current?.contains(target) || opener.current?.contains(target)) return;
      close(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  return (
    <span className={`relative inline-flex ${className}`}>
      {children({ ref: opener, onClick: () => setOpen((o) => !o), "aria-expanded": open, "aria-haspopup": "dialog" })}
      {open && (
        <div
          ref={box}
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          className={`confirm-pop absolute top-full z-40 mt-2 w-72 rounded-xl border border-line bg-surface p-4 text-left shadow-raised ${
            align === "right" ? "right-0 origin-top-right" : "left-0 origin-top-left"
          }`}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              close();
            }
          }}
        >
          <p id={titleId} className="text-sm font-semibold text-ink">
            {title}
          </p>
          <p className="mt-1 text-sm text-ink-soft">{consequence}</p>
          <div className="mt-3 flex items-center gap-2">
            <button
              ref={safe}
              type="button"
              onClick={() => close()}
              className="h-9 rounded-full border border-line-strong px-4 text-sm font-medium text-ink hover:bg-surface-sunken"
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              onClick={() => {
                close(false);
                onConfirm();
              }}
              className={`h-9 rounded-full px-3 text-sm font-medium hover:underline ${destructive ? "text-contested" : "text-ink"}`}
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      )}
    </span>
  );
}
