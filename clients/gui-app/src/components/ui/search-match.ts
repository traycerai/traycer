/**
 * Text that answers the query, wherever results echo it: one mark and a
 * text colour that reads on it (`--search-match`, `index.css`). The light mark
 * is too faint to be the only sign, and a forced palette takes either away, so
 * both are underlined. As wide as its
 * letters: padding would move the word as it starts to match, or cover the
 * letters beside it in dark, where the mark is solid.
 */
export const SEARCH_MATCH_CLASS =
  "rounded-xs bg-search-match box-decoration-clone text-search-match-foreground underline underline-offset-2 dark:not-forced-colors:no-underline";
