import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * A dialog: from the bottom edge on a phone, centred on a laptop. Drawn at the top of the page, so no
 * header or board layer can sit over it, and clear of the notch and the home bar. Without `onClose`
 * it stays until its own content is done with.
 */
export function Sheet({ labelledBy, onClose, children }: { labelledBy: string; onClose?: () => void; children: ReactNode }) {
  useEffect(() => {
    if (!onClose) return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  return createPortal(
    <div className="sheet" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby={labelledBy} className="sheet__panel slab" onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>,
    document.body
  );
}
