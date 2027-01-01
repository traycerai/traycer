import { expect, it } from "vitest";
import { copiedAttachments } from "@/lib/composer/copied-pr-quotes";

it("copies a whole quote card before the words of a later, partly selected one", () => {
  const message = document.createElement("div");
  const cards = ["first quote", "second quote"].map((line) => {
    const card = document.createElement("div");
    card.setAttribute("data-copied-pr-quotes", JSON.stringify([[line]]));
    card.append(`Card of the ${line}`);
    message.append(card);
    return card;
  });
  const range = document.createRange();
  range.setStart(cards[0], 0);
  range.setEnd(cards[1].childNodes[0], "Card of".length);

  const { blocks, holdsQuote } = copiedAttachments(range, message);

  expect(blocks.map((block) => [block.tagName, block.textContent])).toEqual([
    ["BLOCKQUOTE", "first quote"],
    ["P", "Card of"],
  ]);
  expect(holdsQuote).toBe(true);
});
