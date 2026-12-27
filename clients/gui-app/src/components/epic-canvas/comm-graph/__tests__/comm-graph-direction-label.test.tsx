import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  CommGraphDirectionLabel,
  type CommGraphEndpointAction,
} from "@/components/epic-canvas/comm-graph/comm-graph-direction-label";

const LINK: CommGraphEndpointAction = {
  onOpen: () => undefined,
  scrollSuffix: null,
};
const PLAIN_END: CommGraphEndpointAction = {
  onOpen: null,
  scrollSuffix: null,
};

afterEach(cleanup);

describe("CommGraphDirectionLabel", () => {
  it.each([
    { name: "Sam", asked: "Sam" },
    { name: "Bots", asked: "Bots" },
    { name: "Scout", asked: "Scou\u2026" },
    // Letters of two code units each, none of them cut in half.
    { name: "𝒜𝒷𝒸𝒹ℯ", asked: "𝒜𝒷𝒸𝒹\u2026" },
  ])(
    "asks for '$asked' of '$name', at a link and at a plain end",
    ({ name, asked }) => {
      const { container } = render(
        <CommGraphDirectionLabel
          labelRef={() => undefined}
          senderLabel={name}
          receiverLabel={name}
          senderAction={LINK}
          receiverAction={PLAIN_END}
          className={undefined}
          testIdPrefix={undefined}
        />,
      );

      expect(
        Array.from(container.querySelectorAll("[data-least]"), (least) =>
          least.getAttribute("data-least"),
        ),
      ).toEqual([asked, asked]);
    },
  );
});
