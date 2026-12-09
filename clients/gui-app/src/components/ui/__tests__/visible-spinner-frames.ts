/**
 * The glyphs of the spinner under `root` that would paint. `AgentSpinningDots`
 * keeps every frame of its preset in the DOM and shows one, so its text is not
 * what a person sees.
 *
 * jsdom loads no Tailwind, so the one utility that hides a frame is declared
 * here for the read; jsdom then resolves `visibility` through the cascade,
 * ancestors included.
 */
export function visibleSpinnerFrames(root: HTMLElement): string[] {
  const utility = document.createElement("style");
  utility.textContent = ".invisible { visibility: hidden; }";
  document.head.append(utility);
  const visible = Array.from(root.querySelectorAll("span"))
    .filter((span) => span.childElementCount === 0)
    .filter((span) => getComputedStyle(span).visibility === "visible")
    .map((span) => span.textContent);
  utility.remove();
  return visible;
}
