import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
import {
  installHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { CHAT_ADDRESS, textInContent } from "./chat-tile-evicted-send-support";
import { HOST_ID } from "./chat-tile-evicted-send-mock-state";

export function ownedBy(team: string | null): void {
  act(() =>
    installHostDirectoryRows([
      sandboxHostEntry(
        HOST_ID,
        team === null ? null : { id: team, name: team },
      ),
    ]),
  );
}

export function boxText(): string {
  return (
    readComposerDraftSnapshot(CHAT_ADDRESS)
      .content.content?.map(textInContent)
      .join("\n") ?? ""
  );
}

/** `text` shows once, as "Not sent" with the reason, and is saved once. */
export async function expectNotSent(text: string, box: string): Promise<void> {
  await waitFor(() =>
    expect(
      Object.values(useUnsentMessageStore.getState().messages),
    ).toMatchObject([{ ...CHAT_ADDRESS, reason: HOST_OWNER_CHANGED_MESSAGE }]),
  );
  await settleLegendList();
  expect(rowOf(text).textContent).toContain(HOST_OWNER_CHANGED_MESSAGE);
  expect(boxText()).toBe(box);
  expect(useLandingDraftStore.getState().drafts).toEqual([]);
}

function rowOf(text: string): HTMLElement {
  const rows = screen
    .getAllByText(text)
    .flatMap((shown) => shown.closest<HTMLElement>("[data-row-key]") ?? []);
  expect(rows).toHaveLength(1);
  return rows[0];
}

/** Edit takes the row away and leaves its text in the box. */
export async function editNotSent(text: string, box: string): Promise<void> {
  const row = within(rowOf(text));
  for (const name of ["Retry", "Delete"])
    row.getByRole("button", { name: `${name} unsent message` });
  fireEvent.click(row.getByRole("button", { name: "Edit unsent message" }));
  await waitFor(() => expect(boxText()).toBe(box));
  await waitFor(() =>
    expect(useUnsentMessageStore.getState().messages).toEqual({}),
  );
}
