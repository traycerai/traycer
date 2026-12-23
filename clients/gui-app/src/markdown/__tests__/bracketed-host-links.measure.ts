/**
 * A BUDGET, not a benchmark: trimming a long run of trailing punctuation off a
 * bracketed-host URL costs time linear in the run. A trim that rescans the
 * text for each character it drops is quadratic, which at these lengths is
 * seconds of a stalled chat; the linear trim takes a few milliseconds.
 */
import { expect, it } from "vitest";
import {
  LONG_TAILS,
  linkParagraph,
  linkedParagraph,
} from "./bracketed-host-link-tails";

const BUDGET_MS = 50;

it.each(LONG_TAILS)(
  "trims a tail of $tail within its budget",
  ({ url, rest }) => {
    const startedAt = performance.now();
    const children = linkParagraph(`${url}${rest}`);
    const elapsedMs = performance.now() - startedAt;

    expect(children).toEqual(linkedParagraph(url, rest));
    expect(elapsedMs).toBeLessThan(BUDGET_MS);
  },
);
