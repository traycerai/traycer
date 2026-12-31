import { it, expect } from "vitest";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { act, screen, fireEvent } from "@testing-library/react";
import {
  hidePersonalRow,
  installCutoff,
  retainReader,
  required,
} from "./chat-return-cutoff-support";
import { CHAT_ARTIFACT, EPIC_ID, chatHarness } from "./chat-tile-test-support";

installCutoff();

it.each(["before", "after"])(
  "a grant restored %s the personal row cannot revive the expired reader",
  async (order) => {
    const chat = await retainReader();
    let restore: (() => void) | undefined;
    act(() => {
      restore = hidePersonalRow();
    });
    expect(chat.authority.snapshot().editorRecoveries ?? []).toHaveLength(0);
    expect(
      screen.getByRole("button", { name: "Send" }).hasAttribute("disabled"),
    ).toBe(true);
    const publication = {
      kind: "accessPublicationChanged" as const,
      hasBinaryPayload: false as const,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      publication: { kind: "published" as const },
      chatRole: { kind: "bot" as const },
    };
    act(() =>
      chat.owner.onAccessPublicationChanged({
        ...publication,
        accessVerdict: { kind: "refused", code: "not-owner" },
      }),
    );
    await advanceLegendListTime(0);
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    const grant = () =>
      chat.owner.onAccessPublicationChanged({
        ...publication,
        accessVerdict: { kind: "allowed" },
      });
    const row = required(restore);
    act(order === "before" ? grant : row);
    chat.released();
    act(order === "before" ? row : grant);
    await advanceLegendListTime(0);
    const send = screen.queryByRole("button", { name: "Send" });
    if (send) fireEvent.click(send);
    chat.released();
    expect(chatHarness.sent).toHaveLength(0);
  },
);
