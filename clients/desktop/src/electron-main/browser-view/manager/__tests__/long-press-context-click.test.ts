import { describe, expect, it } from "vitest";
import type { BrowserCdpResult } from "@traycer/protocol/host/browser/cdp-contracts";
import type { BrowserCdpInputCommand } from "../browser-view-agent-focus";
import { dispatchPageClick } from "../long-press-context-click";

const ISSUED_AT = 7;
const POINT = { x: 40, y: 170 };
const PRESS = { type: "mousePressed", button: "right", buttons: 2, ...POINT };
const RELEASE = {
  type: "mouseReleased",
  button: "right",
  buttons: 0,
  ...POINT,
};

async function clickAnswered(
  button: "left" | "right",
  result: BrowserCdpResult,
  refusal: () => string | null,
) {
  const sent: Array<{
    readonly command: BrowserCdpInputCommand;
    readonly issuedAt: number;
    readonly refused: string | null;
  }> = [];
  await dispatchPageClick(
    async (command, issuedAt, dispatchRefusal) => {
      sent.push({ command, issuedAt, refused: dispatchRefusal() });
      return result;
    },
    ISSUED_AT,
    refusal,
    POINT.x,
    POINT.y,
    button,
  );
  return sent;
}

describe("dispatchPageClick", () => {
  it.each([
    { button: "right", buttons: 2 },
    { button: "left", buttons: 1 },
  ] as const)(
    "follows a delivered $button press with its release under the same reset count",
    async ({ button, buttons }) => {
      await expect(
        clickAnswered(
          button,
          { kind: "cdpDispatchPointerEvent", ok: true },
          () => null,
        ),
      ).resolves.toEqual([
        {
          command: expect.objectContaining({ ...PRESS, button, buttons }),
          issuedAt: ISSUED_AT,
          refused: null,
        },
        {
          command: expect.objectContaining({ ...RELEASE, button }),
          issuedAt: ISSUED_AT,
          refused: null,
        },
      ]);
    },
  );

  it("lets the caller refuse the press, but not the release of a delivered one", async () => {
    await expect(
      clickAnswered(
        "right",
        { kind: "cdpDispatchPointerEvent", ok: true },
        () => "the tab was handed back",
      ),
    ).resolves.toMatchObject([
      { command: PRESS, refused: "the tab was handed back" },
      { command: RELEASE, refused: null },
    ]);
  });

  it("sends no release after a press that was not delivered", async () => {
    await expect(
      clickAnswered(
        "right",
        {
          kind: "cdpDispatchPointerEvent",
          ok: false,
          error: { kind: "cdp_error", message: "Input not sent", code: null },
        },
        () => null,
      ),
    ).resolves.toEqual([
      {
        command: expect.objectContaining(PRESS),
        issuedAt: ISSUED_AT,
        refused: null,
      },
    ]);
  });
});
