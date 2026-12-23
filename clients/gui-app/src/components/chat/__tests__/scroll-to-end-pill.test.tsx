import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ScrollToEndPillState } from "@/components/chat/chat-scroll-to-end-pill-state";
import { ScrollToEndPill } from "@/components/chat/scroll-to-end-pill";

afterEach(() => {
  cleanup();
});

describe("ScrollToEndPill", () => {
  it("says its action in its name across plain, streaming, new-reply, and hidden", () => {
    const states: ReadonlyArray<ScrollToEndPillState> = [
      { kind: "plain" },
      { kind: "streaming" },
      { kind: "new-reply" },
      { kind: "hidden" },
    ];

    for (const state of states) {
      const { unmount } = render(
        <ScrollToEndPill
          state={state}
          onClick={() => undefined}
          bottomOffsetPx={84}
        />,
      );
      expect(
        screen.getByRole("button", { hidden: true }).getAttribute("aria-label"),
      ).toMatch(/jump to latest/i);
      unmount();
    }
  });
});
