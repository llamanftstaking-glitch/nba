"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * A paragraph that shows two lines on a phone with a "More" control, and all of itself from 768px (Project
 * Pocket). The full text stays in the document for assistive technology and search; only the paint is clamped.
 * The control appears only when the text really is longer than two lines.
 */
export function Clamp({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLParagraphElement | null>(null);
  const [open, setOpen] = useState(false);
  // First guess from the text itself so the control is there on the first paint (no late shift); the measurement
  // below corrects it. About 80 characters fill two lines of body text on a phone.
  const [over, setOver] = useState(() => typeof children === "string" && children.length > 80);
  useEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const check = () => setOver(el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, children]);
  return (
    <div className="min-w-0" data-testid="clamp" data-open={open ? "1" : "0"}>
      <p ref={ref} className={cn(className, !open && "max-md:line-clamp-2")}>
        {children}
      </p>
      {(over || open) && (
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="link -mb-2 inline-flex min-h-[44px] items-center text-sm md:hidden" data-testid="clamp-toggle">
          {open ? "Show less" : "Read more"}
        </button>
      )}
    </div>
  );
}
