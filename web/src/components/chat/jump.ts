/** A search hit's row (`?seq=N`): in the middle of the screen, outlined for a moment. */
export function showRow(el: Element | null | undefined) {
  if (!(el instanceof HTMLElement)) return;
  el.scrollIntoView({ block: "center" });
  el.animate(
    [
      { outline: "2px solid var(--accent)", outlineOffset: "6px", borderRadius: "14px" },
      { outline: "2px solid transparent", outlineOffset: "6px", borderRadius: "14px" },
    ],
    { duration: 2400, easing: "ease-in" },
  );
}
