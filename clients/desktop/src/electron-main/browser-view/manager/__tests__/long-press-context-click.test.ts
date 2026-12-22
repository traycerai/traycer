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

async function clickAnswered(result: BrowserCdpResult) {
  const sent: Array<{
    readonly command: BrowserCdpInputCommand;
    readonly issuedAt: number;
  }> = [];
  await dispatchLongPressContextClick(
    async (command, issuedAt) => {
      sent.push({ command, issuedAt });
      return result;
    },
    ISSUED_AT,
    POINT.x,
    POINT.y,
  );
  return sent;
}

describe("dispatchLongPressContextClick", () => {
  it("follows a delivered right press with its release under the same reset count", async () => {
    await expect(
      clickAnswered({ kind: "cdpDispatchPointerEvent", ok: true }),
    ).resolves.toEqual([
      { command: expect.objectContaining(PRESS), issuedAt: ISSUED_AT },
      { command: expect.objectContaining(RELEASE), issuedAt: ISSUED_AT },
    ]);
  });

  it("sends no release after a press that was not delivered", async () => {
    await expect(
      clickAnswered({
        kind: "cdpDispatchPointerEvent",
        ok: false,
        error: { kind: "cdp_error", message: "Input not sent", code: null },
      }),
    ).resolves.toEqual([
      { command: expect.objectContaining(PRESS), issuedAt: ISSUED_AT },
    ]);
  });
});
