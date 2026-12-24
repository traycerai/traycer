import { describe, expect, it } from "vitest";
import type { BrowserCdpResult } from "@traycer/protocol/host/browser/cdp-contracts";
import type { BrowserCdpInputCommand } from "../browser-view-agent-focus";
import { dispatchLongPressContextClick } from "../long-press-context-click";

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
  result: BrowserCdpResult,
  refusal: () => string | null,
) {
  const sent: Array<{
    readonly command: BrowserCdpInputCommand;
    readonly issuedAt: number;
    readonly refused: string | null;
  }> = [];
  await dispatchLongPressContextClick(
    async (command, issuedAt, dispatchRefusal) => {
      sent.push({ command, issuedAt, refused: dispatchRefusal() });
      return result;
    },
    ISSUED_AT,
    refusal,
    POINT.x,
    POINT.y,
  );
  return sent;
}

describe("dispatchLongPressContextClick", () => {
  it("follows a delivered right press with its release under the same reset count", async () => {
    await expect(
      clickAnswered({ kind: "cdpDispatchPointerEvent", ok: true }, () => null),
    ).resolves.toEqual([
      {
        command: expect.objectContaining(PRESS),
        issuedAt: ISSUED_AT,
        refused: null,
      },
      {
        command: expect.objectContaining(RELEASE),
        issuedAt: ISSUED_AT,
        refused: null,
      },
    ]);
  });

  it("lets the caller refuse the press, but not the release of a delivered one", async () => {
    await expect(
      clickAnswered(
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
