import {
  installCutoff,
  openReturningChat,
  openWithoutWriteReport,
  required,
} from "./chat-return-cutoff-support";
import { it, expect } from "vitest";
import { chatHarness, CHAT_ARTIFACT, EPIC_ID } from "./chat-tile-test-support";
import { act, screen } from "@testing-library/react";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";

installCutoff();

it.each(["updating", "not-owner"] as const)(
  "a committed %s loss cannot erase the ended marker",
  async (code) => {
    const chat = await openReturningChat();
    await chat.content("Recovered", true);
    await chat.expire();
    const change = {
      kind: "accessPublicationChanged" as const,
      hasBinaryPayload: false as const,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      publication: { kind: "published" as const },
    };
    chat.check();
    act(() =>
      chat.owner.onAccessPublicationChanged({
        ...change,
        chatRole:
          code === "updating"
            ? { kind: "historical", historical: { state: "updating" } }
            : { kind: "bot" },
        accessVerdict: { kind: "refused", code },
      }),
    );
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(chatHarness.sent).toHaveLength(0);
    await advanceLegendListTime(0);
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(chat.entry()?.demand).toBe(1);
    expect(chatHarness.streamCreations()).toBe(2);
    act(() =>
      chat.owner.onAccessPublicationChanged({
        ...change,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "allowed" },
      }),
    );
    await advanceLegendListTime(0);
    expect(chat.entry()?.demand).toBe(1);
    expect(chatHarness.streamCreations()).toBe(2);
    expect(chatHarness.sent).toHaveLength(0);
  },
);

it("cannot retain with no evidence the primary wrote to this endpoint", async () => {
  const chat = await openWithoutWriteReport();
  await chat.content("Recovered", true);
  await chat.expire();
  chat.released();
});

it("an endpoint token without a primary write time cannot qualify", async () => {
  const chat = await openReturningChat();
  const send = required(chat.handle.primarySend);
  expect(send.localEndpointToken).toBeDefined();
  send.writtenAt = null;
  await chat.content("Recovered", true);
  await chat.expire();
  chat.released();
});
