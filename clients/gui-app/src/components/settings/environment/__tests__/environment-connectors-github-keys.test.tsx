import { fireEvent } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  mount,
  openPart,
  press,
  tab,
} from "./environment-connectors-github-parts-support";

describe("a key on the list's switch", () => {
  it.each([
    { key: "ArrowRight", from: "Your connectors", part: "add" },
    { key: "End", from: "Your connectors", part: "add" },
    { key: "ArrowLeft", from: "Add a connector", part: "yours" },
    { key: "Home", from: "Add a connector", part: "yours" },
    { key: "PageUp", from: "Add a connector", part: "yours" },
    { key: "PageDown", from: "Your connectors", part: "add" },
  ] as const)(
    "$key opens the part it moves to",
    async ({ key, from, part }) => {
      await mount([], false);
      press(from);

      fireEvent.keyDown(tab(from), { key });

      expect(openPart()).toBe(part);
    },
  );
});
