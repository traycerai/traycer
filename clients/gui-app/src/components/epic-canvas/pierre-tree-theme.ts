import type { CSSProperties } from "react";

// `@pierre/trees` exposes a parameterized theme through CSS custom
// properties. These values pass into the library's internal row layout and
// match the File Tree panel's compact sidebar treatment.
export const PIERRE_FILE_TREE_THEME_STYLE = {
  height: "100%",
  "--trees-font-size-override": "var(--text-ui-sm)",
  "--trees-font-family-override": "inherit",
  "--trees-item-padding-x-override": "0.5rem",
  "--trees-padding-inline-override": "0px",
  "--trees-border-radius-override": "0.375rem",
  "--trees-icon-width-override": "14px",
  "--trees-scrollbar-gutter-override": "0px",
  // Pierre paints this on the list container, on every row, and on the sticky
  // overlay - so it must be the surface the tree is actually sitting on, not a
  // fixed token. The desktop sidebar is `bg-background`, which is why the
  // fallback is `--background` and desktop renders identically; a host on any
  // other surface (the mobile switcher sheet is `bg-popover`) declares
  // `--pierre-tree-surface` and the tree stops painting a slab of the wrong
  // colour over it. Not `transparent`: the sticky-header overlay and the rows
  // repainted while scrolling are opaque on purpose, to mask the content
  // passing underneath them.
  "--trees-bg-override": "var(--pierre-tree-surface, var(--background))",
  "--trees-fg-override":
    "color-mix(in oklab, var(--foreground) 75%, transparent)",
  "--trees-fg-muted-override": "var(--muted-foreground)",
  "--trees-accent-override": "var(--accent)",
  // `LIST_ROW_SELECTED_CLASS`, mixed onto the surface because rows are opaque.
  "--trees-selected-bg-override":
    "color-mix(in srgb, var(--foreground) 8%, var(--pierre-tree-surface, var(--background)))",
  "--trees-selected-fg-override": "var(--foreground)",
  "--trees-selected-focused-border-color-override": "transparent",
  "--trees-border-color-override": "var(--border)",
} as CSSProperties;

export const GIT_PANEL_PIERRE_FILE_TREE_THEME_STYLE = {
  ...PIERRE_FILE_TREE_THEME_STYLE,
  // Set in as the flat list's rows are.
  "--trees-padding-inline-override": "0.5rem",
  "--trees-item-padding-x-override": "0.25rem",
} as CSSProperties;

/**
 * Pierre detects middle-truncation by asking whether a hidden measurement
 * container is taller than one line. At fractional browser zoom levels that
 * measurement can exceed `1lh` by a subpixel even when the name fits, which
 * makes the library paint both ellipsis markers over otherwise roomy rows.
 *
 * Keep the workaround at the library boundary: `unsafeCSS` is injected after
 * Pierre's own styles, so this repeats its marker rule with a one-physical-px
 * rounding allowance. A genuinely wrapped name is taller by a full line and
 * still clears the threshold.
 */
export const PIERRE_FILE_TREE_TRUNCATION_TOLERANCE_CSS = `
[data-truncate-marker] {
  opacity: 0;
}

@container measure (height > calc(1lh + 1px)) {
  [data-truncate-marker] {
    opacity: 1;
  }
}
`;

export const PIERRE_FILE_TREE_REVEAL_HIGHLIGHT_CSS = `
:host([data-sidebar-reveal-highlighted="true"]) [data-item-selected="true"] {
  background: color-mix(in oklab, var(--primary) 15%, transparent) !important;
  box-shadow: inset 0 0 0 2px color-mix(in oklab, var(--primary) 80%, transparent);
  animation: sidebar-reveal-pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite;
}

@keyframes sidebar-reveal-pulse {
  50% { opacity: 0.5; }
}

@media (prefers-reduced-motion: reduce) {
  :host([data-sidebar-reveal-highlighted="true"]) [data-item-selected="true"] {
    animation: none;
  }
}
`;

export const PIERRE_FILE_TREE_DESKTOP_TYPOGRAPHY_CSS = `
@media (min-width: 768px) {
  :host {
    --trees-font-family: var(--traycer-font-ui);
    --trees-git-modified-color: var(--warning-foreground);
    --trees-git-added-color: var(--success-foreground);
    --trees-git-untracked-color: var(--success-foreground);
    --trees-git-deleted-color: var(--git-removed-text);
    --trees-git-renamed-color: var(--git-renamed-text);
  }
}
`;

const GIT_PANEL_DESKTOP_CSS = `
@media (min-width: 768px) {
  :host {
    --git-delta-added: var(--success-foreground);
    --git-delta-deleted: var(--trees-git-deleted-color);
  }
  [data-item-type="file"] > [data-item-section="git"] {
    order: 1;
    height: 1.25rem;
    border-radius: 0.25rem;
    font-size: var(--text-micro);
    font-weight: 700;
    line-height: 1;
  }
  [data-item-type="file"] > [data-item-section="icon"] { order: 2; }
  [data-item-type="file"] > [data-item-section="content"] { order: 3; min-width: 0; flex: 1 1 0%; }
  [data-item-type="file"] > [data-item-section="decoration"] { order: 4; flex: 0 0 auto; min-width: 3.5rem; }
  [data-item-type="file"] > [data-item-section="action"] { order: 5; }
  [data-item-git-status="modified"] > [data-item-section="git"] {
    color: var(--warning-foreground);
    background: color-mix(in srgb, var(--warning) 10%, transparent);
  }
  [data-item-git-status="added"] > [data-item-section="git"],
  [data-item-git-status="untracked"] > [data-item-section="git"] {
    color: var(--success-foreground);
    background: color-mix(in srgb, var(--success) 10%, transparent);
  }
  [data-item-git-status="deleted"] > [data-item-section="git"] {
    color: var(--trees-git-deleted-color);
    background: color-mix(in srgb, var(--destructive) 10%, transparent);
  }
  [data-item-git-status="renamed"] > [data-item-section="git"] {
    color: var(--trees-git-renamed-color);
    background: color-mix(in srgb, var(--primary) 10%, transparent);
  }
}
`;

const GIT_PANEL_SHARED_CSS = `
[data-item-type="file"] [data-item-section="icon"] {
  opacity: 0.9;
}

[data-item-type="file"] [data-item-section="content"] {
  color: color-mix(in oklab, var(--foreground) 90%, transparent);
  font-weight: 400;
}

[data-item-type="directory"] [data-item-section="icon"] {
  opacity: 0.55;
}

[data-item-type="directory"] [data-item-section="content"] {
  color: color-mix(in oklab, var(--muted-foreground) 70%, transparent);
  font-size: var(--text-ui-xs);
  font-weight: 400;
}

[data-item-section="decoration"] {
  color: var(--muted-foreground);
  font-size: var(--text-ui-xs);
  font-variant-numeric: tabular-nums;
  font-weight: 500;
}

[data-item-section="git"] {
  min-width: 1.25rem;
}

button[data-type="item"]:hover,
[data-item-selected="true"] {
  background: color-mix(in oklab, var(--accent) 50%, transparent) !important;
}
`;

export const GIT_PANEL_PIERRE_FILE_TREE_PHONE_CSS = `${PIERRE_FILE_TREE_TRUNCATION_TOLERANCE_CSS}\n${PIERRE_FILE_TREE_REVEAL_HIGHLIGHT_CSS}\n${GIT_PANEL_SHARED_CSS}`;
export const GIT_PANEL_PIERRE_FILE_TREE_UNSAFE_CSS = `${GIT_PANEL_PIERRE_FILE_TREE_PHONE_CSS}\n${PIERRE_FILE_TREE_DESKTOP_TYPOGRAPHY_CSS}\n${GIT_PANEL_DESKTOP_CSS}`;
