import { describe, expect, it } from "vitest";
import { chatOpencodeLine } from "@/lib/chat/opencode-line";

type ChainArg = Parameters<typeof chatOpencodeLine>[0]["activeSessionChain"];

function chain(harnessId: string): NonNullable<ChainArg> {
  return { harnessId } as NonNullable<ChainArg>;
}

describe("chatOpencodeLine", () => {
  it("returns the recorded line over everything else", () => {
    expect(
      chatOpencodeLine({
        opencodeLine: 2,
        activeSessionChain: chain("opencode"),
      }),
    ).toBe(2);
    expect(
      chatOpencodeLine({ opencodeLine: 1, activeSessionChain: null }),
    ).toBe(1);
  });

  it.each(["opencode", "traycer", "openrouter", "huggingface"])(
    "reads a pre-line %s session as line 1",
    (harnessId) => {
      expect(chatOpencodeLine({ activeSessionChain: chain(harnessId) })).toBe(
        1,
      );
    },
  );

  it("is null for a chat with no OpenCode-family session", () => {
    expect(chatOpencodeLine({ activeSessionChain: null })).toBeNull();
    expect(
      chatOpencodeLine({ activeSessionChain: chain("claude-code") }),
    ).toBeNull();
  });
});
