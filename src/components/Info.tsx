import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icon";

/**
 * A small "i" beside a label: the explanation stays out of the way until someone taps it. Tapping anywhere
 * else, or Escape, puts it away again.
 */
export function Info({ about, children }: { about: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const [shift, setShift] = useState(0);

  // Opened near the right edge of a phone, the note slides left until it fits on the screen.
  useLayoutEffect(() => {
    if (!open || !tip.current) return setShift(0);
    // The visible width: on phones, anything overflowing (this note included) widens window.innerWidth.
    const width = Math.min(window.visualViewport?.width ?? Infinity, document.documentElement.clientWidth);
    const over = tip.current.getBoundingClientRect().right - (width - 12);
    if (over > 0) setShift(-over);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <span className="info" ref={box}>
      <button
        type="button"
        className="info__button"
        aria-label={`About ${about}`}
        aria-expanded={open}
        aria-controls={id}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      >
        <Icon name="info" size={16} />
      </button>
      {open && (
        <span id={id} ref={tip} role="note" className="info__tip" style={shift ? { transform: `translateX(${shift}px)` } : undefined}>
          {children}
        </span>
      )}
    </span>
  );
}
