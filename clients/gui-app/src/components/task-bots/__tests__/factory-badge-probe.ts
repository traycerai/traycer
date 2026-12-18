const FACTORY_BADGE_PATH = "M6 18V7h3v4.5l4-3v3l4-3V18z";

export interface FactoryBadgeElement {
  readonly svg: SVGSVGElement;
  readonly fill: string | null;
}

/**
 * Locates the rendered `<FactoryBadge>` SVG and its tile fill colour inside
 * `container`, or returns `null` when no factory badge is present.
 */
export function findFactoryBadge(
  container: ParentNode,
): FactoryBadgeElement | null {
  for (const svg of container.querySelectorAll("svg")) {
    const rect = svg.querySelector("rect");
    if (
      rect !== null &&
      svg.querySelector(`path[d="${FACTORY_BADGE_PATH}"]`) !== null
    ) {
      return { svg, fill: rect.getAttribute("fill") };
    }
  }
  return null;
}

/** Like {@link findFactoryBadge}, throwing when absent so assertions run unconditionally. */
export function requireFactoryBadge(
  container: ParentNode,
): FactoryBadgeElement {
  const badge = findFactoryBadge(container);
  if (badge === null) {
    throw new Error("expected a rendered FactoryBadge");
  }
  return badge;
}
