import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  HOST_VIEWER_ACCESS,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  clickSend,
  mountOnItsHost,
  openStream,
  resetEvictedSendFixture,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textInContent,
  textOnlyDraftOf,
  chatArchivedAt,
} from "./chat-tile-evicted-send-support";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";

const NEWER_DRAFT = "also check the release notes";

function waitingRows(): HTMLElement[] {
  return screen.queryAllByText("Sends when reconnected");
}

function messageRowFor(text: string): HTMLElement {
  const row = screen.getByText(text).closest<HTMLElement>("[data-row-key]");
  if (row === null) throw new Error(`expected a row for ${text}`);
  return row;
}

function draftParagraphText(
  content: Parameters<typeof textInContent>[0],
): string {
  return content.content?.map(textInContent).join("\n") ?? "";
}

function setDraft(text: string): void {
  act(() => {
    useComposerDraftStore
      .getState()
      .replaceDraft(CHAT_ADDRESS, textOnlyDraftOf(text), null);
  });
}

function warningTitles(): string[] {
  return toast.getToasts().flatMap((entry) => {
    const title: unknown = "title" in entry ? entry.title : null;
    return typeof title === "string" ? [title] : [];
  });
}

async function parkTwoMessages(): Promise<void> {
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  act(() => {
    streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
  });
  setDraft(FIRST_TEXT);
  clickSend();
  setDraft(SECOND_TEXT);
  clickSend();
  await waitFor(() => expect(waitingRows()).toHaveLength(2));
}

async function refuseWithFreshSnapshot(
  access: typeof HOST_VIEWER_ACCESS,
): Promise<void> {
  openStream(streams[0], access, undefined, TEAM_ENVIRONMENT_OWNER_ID);
  await waitFor(() => expect(waitingRows()).toHaveLength(0));
}

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

describe("fresh access and chat state while sends wait for reconnect", () => {
  it("returns the ordered messages to the draft when a fresh snapshot refuses access", async () => {
    await parkTwoMessages();

    await refuseWithFreshSnapshot(HOST_VIEWER_ACCESS);

    const draft =
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
    expect(draft).toBeDefined();
    expect(draft === undefined ? "" : draftParagraphText(draft.content)).toBe(
      `${FIRST_TEXT}\n\n${SECOND_TEXT}`,
    );
    expect(warningTitles()).toContain(
      "This message wasn't sent: you no longer have access to this chat.",
    );
    expect(sendFramesOf(streams[0])).toEqual([]);
  });

  it("returns the ordered messages when a fresh snapshot says the chat is archived", async () => {
    await parkTwoMessages();
    chatArchivedAt.current = 100;

    await refuseWithFreshSnapshot(ADMITTED_SAVED_CREATOR_ACCESS);

    const draft =
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
    expect(draft).toBeDefined();
    expect(draft === undefined ? "" : draftParagraphText(draft.content)).toBe(
      `${FIRST_TEXT}\n\n${SECOND_TEXT}`,
    );
    expect(warningTitles()).toContain(
      "This message wasn't sent: this chat was closed.",
    );
    expect(sendFramesOf(streams[0])).toEqual([]);
  });

  it("edits the selected waiting message above a newer draft and leaves the later row parked", async () => {
    await parkTwoMessages();
    setDraft(NEWER_DRAFT);

    const firstRow = messageRowFor(FIRST_TEXT);
    fireEvent.click(within(firstRow).getByRole("button", { name: "Edit" }));

    await waitFor(() => {
      const draft =
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
      expect(draft).toBeDefined();
      expect(draft === undefined ? "" : draftParagraphText(draft.content)).toBe(
        `${FIRST_TEXT}\n\n${NEWER_DRAFT}`,
      );
      expect(waitingRows()).toHaveLength(1);
    });
    expect(sendFramesOf(streams[0])).toEqual([]);
  });

  it("removes one waiting message without sending or disturbing the other", async () => {
    await parkTwoMessages();

    const firstRow = messageRowFor(FIRST_TEXT);
    fireEvent.click(within(firstRow).getByRole("button", { name: "Remove" }));

    await waitFor(() => expect(waitingRows()).toHaveLength(1));
    expect(screen.getByText(SECOND_TEXT)).not.toBeNull();
    expect(sendFramesOf(streams[0])).toEqual([]);
  });
});
