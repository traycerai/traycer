import {
  installCutoff,
  openReturningChat,
  openWithoutWriteReport,
  required,
} from "./chat-return-cutoff-support";
import { it, expect } from "vitest";
import {
  chatHarness,
  CHAT_ARTIFACT,
  EPIC_ID,
  HOST_ID,
} from "./chat-tile-test-support";
import { act, screen, fireEvent } from "@testing-library/react";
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

it.each(["at expiry", "after retention", "at the next expiry"])(
  "applies ordinary access on refusal and restoration %s",
  async (order) => {
    const chat = await openReturningChat();
    await chat.content("Recovered", true);
    const change = {
      kind: "accessPublicationChanged" as const,
      hasBinaryPayload: false as const,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      chatRole: { kind: "bot" as const },
      publication: { kind: "published" as const },
    };
    const refuse = () =>
      chat.owner.onAccessPublicationChanged({
        ...change,
        accessVerdict: { kind: "refused", code: "not-owner" },
      });
    const allow = () =>
      chat.owner.onAccessPublicationChanged({
        ...change,
        accessVerdict: { kind: "allowed" },
      });
    if (order !== "after retention") {
      let deadline = chat.deadline;
      if (order === "at the next expiry") {
        await chat.expire();
        chat.check();
        act(chat.lose);
        await advanceLegendListTime(0);
        deadline = required(
          chat.authority
            .snapshot()
            .editorRecoveries?.find((item) => item.hostId === HOST_ID),
        ).deadline;
        expect(deadline).toBeGreaterThan(chat.deadline);
        act(() => {
          chat.time.mockReturnValue(deadline - 60000);
          chat.authority.advance(30000);
          chat.authority.connectComputer(HOST_ID);
        });
        act(chat.reconnect);
        await chat.content("Recovered again", true);
        chat.check();
      }
      act(() => {
        chat.time.mockReturnValue(deadline);
        chat.authority.advance(60000);
        refuse();
      });
      await advanceLegendListTime(0);
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      expect(chat.entry()?.demand).toBe(2);
      act(allow);
      await advanceLegendListTime(0);
      expect(chat.entry()?.session === chat.handle).toBe(true);
      expect(chat.entry()?.demand).toBe(2);
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "kept words",
      );
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(chatHarness.sent.filter((f) => f.kind === "send")).toHaveLength(1);
    } else {
      await chat.expire();
      chat.check();
      act(() => {
        refuse();
        allow();
      });
      await advanceLegendListTime(0);
      expect(chat.entry()?.demand).toBe(1);
      expect(chatHarness.sent).toHaveLength(0);
    }
    expect(chatHarness.streamCreations()).toBe(
      order === "after retention" ? 2 : 1,
    );
  },
);

it("an endpoint token without a primary write time cannot qualify", async () => {
  const chat = await openReturningChat();
  const send = required(chat.handle.primarySend);
  expect(send.localEndpointToken).toBeDefined();
  send.writtenAt = null;
  await chat.content("Recovered", true);
  await chat.expire();
  chat.released();
});
