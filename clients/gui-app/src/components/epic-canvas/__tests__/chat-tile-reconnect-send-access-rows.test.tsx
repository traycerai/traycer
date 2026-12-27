import "./chat-tile-evicted-send-stubs";
import {
  installFakeWebLocks,
  nextFakeWebLocksClient,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  persistKey,
  recordMapStorageKey,
  STORE_KEYS,
} from "@/lib/persist/keys";
import {
  useUnsentMessageStore,
  readUnsentMessage,
} from "@/stores/chats/unsent-message-store";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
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
import { containsPendingInlineImageNode } from "@/lib/composer/image-atoms";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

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
  await useUnsentMessageStore.persist.rehydrate();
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

function removeOtherRow() {
  const key = recordMapStorageKey(
    persistKey(STORE_KEYS.unsentMessages),
    "other",
  );
  localStorage.setItem(key, "null");
  window.dispatchEvent(new StorageEvent("storage", { key, newValue: "null" }));
}

it.each(["pending image", "journal full"] as const)(
  "keeps the first row waiting in order when Edit fails with %s",
  async (fault) => {
    await parkTwoMessages();
    if (fault === "pending image") {
      act(() =>
        useComposerDraftStore.getState().replaceDraft(
          CHAT_ADDRESS,
          {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  {
                    type: "imageAttachment",
                    attrs: {
                      id: "paste",
                      mimeType: "image/png",
                      b64content: "iVBORw0KGgo=",
                      hash: null,
                      fileName: "new.png",
                      size: 8,
                    },
                  },
                ],
              },
            ],
          },
          null,
        ),
      );
      expect(
        containsPendingInlineImageNode(
          readComposerDraftSnapshot(CHAT_ADDRESS).content,
        ),
      ).toBe(true);
    }
    const localWrite = localStorage.setItem.bind(localStorage);
    const sessionWrite = sessionStorage.setItem.bind(sessionStorage);
    let marker = false;
    let refused = false;
    const storage = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, name, value) {
        if (value.includes('"editing":true')) marker = true;
        if (
          fault === "journal full" &&
          value.includes(":restore:") &&
          value.includes('"changes"')
        ) {
          removeOtherRow();
          refused = true;
          throw new DOMException("full", "QuotaExceededError");
        }
        if (this === sessionStorage) sessionWrite(name, value);
        else localWrite(name, value);
      });
    try {
      await act(() =>
        Promise.resolve(
          fireEvent.click(
            within(messageRowFor(FIRST_TEXT)).getByRole("button", {
              name: "Edit",
            }),
          ),
        ),
      );
      if (fault === "journal full")
        expect({ marker, refused }).toEqual({ marker: true, refused: true });
      expect(
        within(messageRowFor(FIRST_TEXT)).getByText(
          "Couldn’t open it to edit. Try again.",
        ),
      ).not.toBeNull();
      expect(waitingRows()).toHaveLength(2);
      expect(screen.queryByText("Send again")).toBeNull();
      expect(
        Object.values(useUnsentMessageStore.getState().messages).some(
          (message) => message.editing,
        ),
      ).toBe(false);
    } finally {
      storage.mockRestore();
    }
    openStream(
      streams[0],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => expect(sendFramesOf(streams[0])).toHaveLength(1));
    expect(textInContent(sendFramesOf(streams[0])[0].content)).toBe(FIRST_TEXT);
  },
);

it("does not send a waiting message after its journal append commits but publication fails", async () => {
  await parkTwoMessages();
  const localWrite = localStorage.setItem.bind(localStorage);
  const sessionWrite = sessionStorage.setItem.bind(sessionStorage);
  let lost = false;
  const storage = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(function (this: Storage, name, value) {
      if (this === sessionStorage) sessionWrite(name, value);
      else localWrite(name, value);
      if (!lost && value.includes(":restore:") && value.includes('"changes"')) {
        lost = true;
        throw new Error("lost the append result");
      }
    });
  try {
    await act(() =>
      Promise.resolve(
        fireEvent.click(
          within(messageRowFor(FIRST_TEXT)).getByRole("button", {
            name: "Edit",
          }),
        ),
      ),
    );
    expect(lost).toBe(true);
    expect(waitingRows()).toHaveLength(1);
  } finally {
    storage.mockRestore();
  }
  openStream(
    streams[0],
    ADMITTED_SAVED_CREATOR_ACCESS,
    undefined,
    TEAM_ENVIRONMENT_OWNER_ID,
  );
  await waitFor(() => expect(sendFramesOf(streams[0])).toHaveLength(1));
  expect(textInContent(sendFramesOf(streams[0])[0].content)).toBe(SECOND_TEXT);
});

it.each(["grant", "close", "lost marker"] as const)(
  "keeps one copy of the first waiting message across a sibling refresh and %s",
  async (outcome) => {
    await parkTwoMessages();
    const locks = installFakeWebLocks();
    const hold = Promise.withResolvers<void>();
    const busy = Promise.withResolvers<void>();
    const other = navigator.locks.request(
      "traycer-account-retirement",
      async () => {
        busy.resolve();
        await hold.promise;
      },
    );
    await busy.promise;
    nextFakeWebLocksClient();
    try {
      await act(() => {
        fireEvent.click(
          within(messageRowFor(FIRST_TEXT)).getByRole("button", {
            name: "Edit",
          }),
        );
        return Promise.resolve();
      });
      const marker = Object.values(
        useUnsentMessageStore.getState().messages,
      ).find((m) => m.editing && textInContent(m.content) === FIRST_TEXT);
      if (!marker)
        throw new Error("Expected the first message to be held for Edit");
      const name = persistKey(STORE_KEYS.unsentMessages);
      act(removeOtherRow);
      expect(readUnsentMessage(marker.messageId)).toEqual(marker);
      expect(waitingRows()).toHaveLength(2);
      if (outcome === "lost marker")
        localStorage.removeItem(recordMapStorageKey(name, marker.messageId));
      if (outcome !== "grant")
        act(() => {
          window.dispatchEvent(new Event("pagehide"));
        });
      await act(async () => {
        hold.resolve();
        await other;
      });
      const draft = draftParagraphText(
        readComposerDraftSnapshot(CHAT_ADDRESS).content,
      );
      if (outcome === "grant") {
        expect(draft).toBe(FIRST_TEXT);
        expect(waitingRows()).toHaveLength(1);
        expect(screen.getByText(SECOND_TEXT)).toBeTruthy();
        expect(readUnsentMessage(marker.messageId)).toBeNull();
      } else if (outcome === "close") {
        expect(draft).toBe(SECOND_TEXT);
        expect(readUnsentMessage(marker.messageId)).toEqual(marker);
        expect(
          localStorage.getItem(recordMapStorageKey(name, marker.messageId)),
        ).toBe(JSON.stringify(marker));
      } else {
        expect(draft).toBe(FIRST_TEXT + "\n\n" + SECOND_TEXT);
        expect(readUnsentMessage(marker.messageId)).toBeNull();
      }
      expect(sendFramesOf(streams[0])).toEqual([]);
    } finally {
      hold.resolve();
      await other;
      locks.restore();
    }
  },
);
