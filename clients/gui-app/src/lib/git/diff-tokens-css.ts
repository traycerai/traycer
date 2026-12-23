/** App surface tokens surround syntax and diff colors from the active theme. */
export const DIFF_PANEL_UNSAFE_CSS = `
  :host, [data-diffs-host] {
    --diffs-font-family: var(--font-mono);
    --diffs-header-font-family: var(--font-sans);
    --diffs-font-size: calc(var(--code-font-size, 12px) * 1.0833);
  }

  [data-code] {
    --diffs-bg: var(--canvas);
    --diffs-fg: var(--canvas-foreground);
  }

  /* Wrapped lines never scroll sideways, so no empty scrollbar under them. */
  [data-overflow="wrap"] {
    --diffs-overflow-override: clip;
  }

  /* Syntax colours are picked for the plain canvas. On a changed line's fill,
     and the stronger fill of its changed words, each keeps its hue and is held
     to a lightness that reads there. The text fill, since the highlighter
     writes each colour inline. */
  [data-line][data-line-type^="change"] {
    --diffs-bg-addition-emphasis: light-dark(rgb(from var(--diffs-addition-base) r g b / .15), rgb(from var(--diffs-addition-base) r g b / .12));
    --diffs-bg-deletion-emphasis: light-dark(rgb(from var(--diffs-deletion-base) r g b / .15), rgb(from var(--diffs-deletion-base) r g b / .12));
  }

  [data-line][data-line-type^="change"] span {
    -webkit-text-fill-color: light-dark(
      oklch(from currentcolor min(l, 0.44) c h),
      oklch(from currentcolor max(l, 0.82) c h)
    );
  }

  [data-interactive-lines] [data-line] {
    cursor: text;
  }
`;
