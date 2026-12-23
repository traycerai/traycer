/** App surface tokens surround syntax and diff colors from the active theme. */
export const DIFF_PANEL_UNSAFE_CSS = `
  :host, [data-diffs-host] {
    --diffs-font-family: var(--font-mono);
    --diffs-header-font-family: var(--font-sans);
    --diffs-font-size: calc(var(--code-font-size, 12px) * 1.0833);
    /* On the host, so the padding around the code and the split view's empty
       number cells take it too, not only the lines. */
    --diffs-bg: var(--canvas);
    --diffs-fg: var(--canvas-foreground);
  }

  /* Wrapped lines never scroll sideways, so no empty scrollbar under them. */
  [data-overflow="wrap"] {
    --diffs-overflow-override: clip;
  }

  /* A wrapped line goes on two characters in from its own indent
     (hangWrappedLines). Not while the line is edited: the editor lays out
     its caret for lines that start at the edge. */
  [data-overflow="wrap"] [data-content]:not([contenteditable="true"]) [data-line] {
    --diff-hang: calc(var(--diff-line-indent, 0) * 1ch + 2ch);
    padding-inline-start: calc(1ch + var(--diff-hang));
    text-indent: calc(-1 * var(--diff-hang));
  }

  [data-overflow="wrap"][data-indicators="classic"] [data-content]:not([contenteditable="true"]) [data-line] {
    padding-inline-start: calc(2ch + var(--diff-hang));
  }

  /* One column holds both files' numbers, so a changed line says in it which
     file its number is from. Only a diff tile sets the signs. */
  [data-diff-type="single"][data-indicators="bars"]:not([data-disable-line-numbers]) [data-column-number][data-line-type^="change"]::after {
    position: absolute;
    top: 0;
    left: 0.625ch;
  }

  [data-diff-type="single"][data-indicators="bars"]:not([data-disable-line-numbers]) [data-column-number][data-line-type="change-addition"]::after {
    content: var(--diff-tile-sign-add, none);
  }

  [data-diff-type="single"][data-indicators="bars"]:not([data-disable-line-numbers]) [data-column-number][data-line-type="change-deletion"]::after {
    content: var(--diff-tile-sign-delete, none);
  }

  /* Syntax colours are picked for the plain canvas. On a changed line's fill,
     and the stronger fill of its changed words, each keeps its hue and is held
     to a lightness that reads there. The text fill, since the highlighter
     writes each colour inline. */
  [data-line][data-line-type^="change"] {
    --diffs-bg-addition-emphasis: light-dark(rgb(from var(--diffs-addition-base) r g b / .15), rgb(from var(--diffs-addition-base) r g b / .12));
    --diffs-bg-deletion-emphasis: light-dark(rgb(from var(--diffs-deletion-base) r g b / .15), rgb(from var(--diffs-deletion-base) r g b / .12));
  }

  /* The dark syntax theme draws punctuation too dim for the canvas. */
  [data-line] span {
    -webkit-text-fill-color: light-dark(
      currentcolor,
      oklch(from currentcolor max(l, 0.66) c h)
    );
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
