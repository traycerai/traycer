import { cleanup, render, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  ChatTitleKindContext,
  useTileChatTitleKind,
} from "../chat-title-kind-context";

afterEach(cleanup);

function Probe(): ReactNode {
  return <span data-testid="kind">{useTileChatTitleKind()}</span>;
}

describe("useTileChatTitleKind", () => {
  it("reads chat outside any chat tile", () => {
    const { result } = renderHook(() => useTileChatTitleKind());
    expect(result.current).toBe("chat");
  });

  it.each(["bot", "thread", "agent"] as const)(
    "reads the kind a tile provides: %s",
    (kind) => {
      const view = render(
        <ChatTitleKindContext value={kind}>
          <Probe />
        </ChatTitleKindContext>,
      );
      expect(view.getByTestId("kind").textContent).toBe(kind);
    },
  );

  it("reads the nearest provider", () => {
    const view = render(
      <ChatTitleKindContext value="bot">
        <ChatTitleKindContext value="thread">
          <Probe />
        </ChatTitleKindContext>
      </ChatTitleKindContext>,
    );
    expect(view.getByTestId("kind").textContent).toBe("thread");
  });
});
