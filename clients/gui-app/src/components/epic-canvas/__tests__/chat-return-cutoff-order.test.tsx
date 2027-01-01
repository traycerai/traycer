import { it, expect } from "vitest";
import { act } from "@testing-library/react";
import { installCutoff, openReturningChat } from "./chat-return-cutoff-support";
import { chatHarness, poolWindowedSnapshot } from "./chat-tile-test-support";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";

installCutoff();

it.each(["cutoff", "answer"])(
  "a batched answer never qualifies even if %s arrives first",
  async (first) => {
    const chat = await openReturningChat();
    const cutoff = () => {
      chat.time.mockReturnValue(chat.deadline);
      chat.authority.advance(60000);
    };
    act(() => {
      if (first === "cutoff") cutoff();
      chat.owner.onConnectionStatus("open", null, null, null);
      chat.owner.onWindowedSnapshot(
        poolWindowedSnapshot({
          ownerUserId: "owner-1",
          messageText: "Late",
          canAct: true,
        }),
      );
      if (first === "answer") cutoff();
    });
    await advanceLegendListTime(0);
    chat.released();
    expect(chatHarness.sent).toHaveLength(0);
  },
);

it.each(["cutoff", "endpoint"])(
  "a batched change retires the reader when %s comes first",
  async (first) => {
    const chat = await openReturningChat();
    await chat.content("Reader", true);
    act(() => {
      if (first === "endpoint") chat.replace();
      chat.time.mockReturnValue(chat.deadline);
      chat.authority.advance(60000);
      if (first === "cutoff") chat.replace();
    });
    chat.released();
  },
);
