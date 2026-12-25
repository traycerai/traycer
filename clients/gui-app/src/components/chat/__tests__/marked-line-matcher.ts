import type { Matcher } from "@testing-library/react";

/**
 * A line of a card part of which find marks in an element of its own, to count
 * it or to leave it out, so no single text node reads the whole line.
 */
export function markedLine(line: string | RegExp): Matcher {
  return (_content, element) => {
    const marked = ":scope > [data-chat-find-unit], :scope > [data-find-skip]";
    if (element?.querySelector(marked) === null) return false;
    const text = element?.textContent ?? "";
    return typeof line === "string" ? text === line : line.test(text);
  };
}
