export interface ScrollableCardElement {
  scrollIntoView?: (options?: {
    behavior?: "auto" | "instant" | "smooth";
    block?: "start" | "center" | "end" | "nearest";
  }) => void;
}

/**
 * Smoothly top-justifies a collapsible `.field-shop-card` below the sticky
 * `.topbar` header after React commits the expand/collapse layout change.
 */
export function scrollCardToTop(cardEl: ScrollableCardElement | null): void {
  if (!cardEl || typeof cardEl.scrollIntoView !== "function") return;
  const g = globalThis as {
    requestAnimationFrame?: (cb: (time: number) => void) => number;
  };
  const schedule =
    typeof g.requestAnimationFrame === "function"
      ? g.requestAnimationFrame
      : (cb: (time: number) => void) => {
          cb(0);
          return 0;
        };
  setTimeout(() => {
    schedule(() => {
      cardEl.scrollIntoView?.({ behavior: "smooth", block: "start" });
    });
  }, 32);
}
