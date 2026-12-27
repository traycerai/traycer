/**
 * The wizard is one component on two surfaces: the setup's import step, where
 * it fills a panel over the building, and a Settings dialog.
 *
 * Both take their colours from the theme around them, so there is one colour
 * bundle rather than one per surface. The surface is still carried, because
 * COPY differs by it: "they're in your task list" is a lie during the setup,
 * where no task list is in sight.
 *
 * The colours deliberately avoid `bg-muted` fills: on a raised surface
 * `--muted` collapses into the surface in every preset theme's dark variant
 * (see gui-app AGENTS.md), so tints are alphas of the foreground, which cannot
 * collapse.
 */
export type SessionImportSurface = "onboarding" | "dialog";

export interface SessionImportTone {
  /** The ground this bundle was built for; drives copy, not colour. */
  readonly surface: SessionImportSurface;
  /** Row and header titles. */
  readonly strong: string;
  /** Secondary metadata: counts, dates, paths. */
  readonly muted: string;
  /** Tertiary: disabled rows, hints. */
  readonly faint: string;
  readonly border: string;
  readonly rowHover: string;
  /** The collapsed group header's own fill. */
  readonly groupSurface: string;
  readonly warningSurface: string;
  /** A provider pill whose work is in scope, and one switched out of it. */
  readonly pillOn: string;
  readonly pillOff: string;
  /** The ticked/indeterminate checkbox fill. */
  readonly checkboxFilled: string;
}

const THEME_COLOURS = {
  strong: "text-foreground",
  muted: "text-muted-foreground",
  faint: "text-muted-foreground/70",
  border: "border-border/60",
  rowHover: "hover:bg-foreground/6",
  groupSurface: "bg-foreground/[0.04]",
  warningSurface: "bg-warning/10 text-warning-foreground",
  pillOn: "border-transparent bg-foreground/10 text-foreground",
  pillOff:
    "border-border/60 text-muted-foreground/70 hover:bg-foreground/6 hover:text-muted-foreground",
  checkboxFilled: "border-primary bg-primary text-primary-foreground",
} as const;

export function sessionImportTone(
  surface: SessionImportSurface,
): SessionImportTone {
  return { surface, ...THEME_COLOURS };
}
