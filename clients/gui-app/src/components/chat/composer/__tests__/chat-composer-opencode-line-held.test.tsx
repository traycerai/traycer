import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { OpencodeLineHeld } from "@traycer/protocol/common/opencode-line";
import { ChatComposerOpencodeLineHeld } from "@/components/chat/composer/chat-composer-opencode-line-held";
import { ChatOpencodeLineHeldContext } from "@/hooks/harnesses/chat-opencode-line-context";
import {
  ChatRetirementHoldContext,
  RETIREMENT_HOLD_SHORT,
} from "@/components/chat/composer/chat-retirement-hold-context";
import { CourierWorkingStatus } from "@/components/courier/courier-working-line";

function renderHeld(held: OpencodeLineHeld | null): void {
  render(
    <ChatOpencodeLineHeldContext.Provider value={held}>
      <ChatComposerOpencodeLineHeld />
    </ChatOpencodeLineHeldContext.Provider>,
  );
}

describe("ChatComposerOpencodeLineHeld", () => {
  afterEach(cleanup);

  it.each([
    [
      { line: 1, reason: "background_work" },
      "Stays on OpenCode 1.x until its background work ends.",
    ],
    [
      { line: 1, reason: "model_unavailable" },
      "Stays on OpenCode 1.x because OpenCode 2.x can't run this message.",
    ],
    [
      { line: 1, reason: "binary_unavailable" },
      "Stays on OpenCode 1.x until the OpenCode you picked is ready.",
    ],
    [
      { line: 2, reason: "background_work" },
      "Stays on OpenCode 2.x until its background work ends.",
    ],
    [
      { line: 2, reason: "model_unavailable" },
      "Stays on OpenCode 2.x because OpenCode 1.x can't run this message.",
    ],
    [
      { line: 2, reason: "binary_unavailable" },
      "Stays on OpenCode 2.x until the OpenCode you picked is ready.",
    ],
  ] as const)("says why a chat held as %o stays put", (held, copy) => {
    renderHeld(held);
    expect(screen.getByRole("status").textContent).toBe(copy);
  });

  it("renders nothing when no hold applies", () => {
    renderHeld(null);
    expect(screen.queryByTestId("chat-composer-opencode-line-held")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

it("shows Waiting with the retirement hold detail in CourierWorkingStatus and clears when released", () => {
  const view = render(
    <ChatRetirementHoldContext value>
      <CourierWorkingStatus working={false} workers={0} />
    </ChatRetirementHoldContext>,
  );
  const status = screen.getByTestId("courier-working-status");
  expect(status.textContent).toBe("Waiting");
  expect(status.getAttribute("aria-label")).toBe(RETIREMENT_HOLD_SHORT);
  view.rerender(
    <ChatRetirementHoldContext value={false}>
      <CourierWorkingStatus working={false} workers={0} />
    </ChatRetirementHoldContext>,
  );
  expect(screen.queryByTestId("courier-working-status")).toBeNull();
  cleanup();
});
