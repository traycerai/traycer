import {
  closeReconnectDesktopBridge,
  desktopMain,
  landingMain,
  landingRequests,
  landingSends,
} from "./chat-tile-reconnect-send-desktop-bridge-setup";
import "./chat-tile-evicted-send-stubs";
import {
  afterAll,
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
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  parseMirroredDraftRow,
  type LandingSendsRequest,
} from "@traycer-clients/shared/landing-send-operations";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  openStream,
  resetEvictedSendFixture,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textInContent,
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";

const WINDOW_ID = "chat-reconnect-window";
type TrackChatDraft = Extract<
  LandingSendsRequest,
  { readonly kind: "track-chat-draft-send" }
>;
type RefuseChatDraft = Extract<
  LandingSendsRequest,
  { readonly kind: "refuse-chat-draft-send" }
>;

function trackedDrafts(): TrackChatDraft[] {
  return landingRequests.filter(
    (request): request is TrackChatDraft =>
      request.kind === "track-chat-draft-send",
  );
}

function refusedDrafts(): RefuseChatDraft[] {
  return landingRequests.filter(
    (request): request is RefuseChatDraft =>
      request.kind === "refuse-chat-draft-send",
  );
}

function waitingRows(): HTMLElement[] {
  return screen.queryAllByText("Sends when reconnected");
}

function mainDraftContent(tracked: TrackChatDraft): unknown {
  const address = tracked.send.drafts[0]?.source?.address;
  if (!address) throw new Error("expected a desktop draft address");
  const id = desktopMain.service.currentDraftSlotId(address);
  if (id === null) return null;
  return parseMirroredDraftRow(desktopMain.service.composerSlotRow(address, id))
    ?.content;
}

function draftParagraphText(
  content: Parameters<typeof textInContent>[0],
): string {
  return content.content?.map(textInContent).join("\n") ?? "";
}

function putText(text: string): void {
  act(() => {
    useComposerDraftStore
      .getState()
      .replaceDraft(CHAT_ADDRESS, textOnlyDraftOf(text), null);
  });
}

function rowFor(text: string): HTMLElement {
  const row = screen.getByText(text).closest<HTMLElement>("[data-row-key]");
  if (row === null) throw new Error(`expected a transcript row for ${text}`);
  return row;
}

async function parkFromEnter(text: string): Promise<TrackChatDraft> {
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  act(() => {
    streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
  });
  putText(text);
  fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
  await waitFor(() => expect(waitingRows()).toHaveLength(1));
  const tracked = trackedDrafts();
  expect(tracked).toHaveLength(1);
  expect(tracked[0].send.drafts).toHaveLength(1);
  expect(tracked[0].send.drafts[0]?.source).toBeDefined();
  expect(sendFramesOf(streams[0])).toEqual([]);
  return tracked[0];
}

beforeAll(settleEvictedSendHostTier);

beforeEach(() => {
  landingRequests.splice(0);
  resetEvictedSendFixture();
});

afterEach(teardownEvictedSendFixture);

afterAll(async () => {
  cleanup();
  await closeReconnectDesktopBridge();
});

describe("a reconnecting send backed by the desktop draft bridge", () => {
  it("tracks the stored draft at Enter and dispatches without taking it a second time", async () => {
    const tracked = await parkFromEnter(FIRST_TEXT);

    openStream(
      streams[0],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => expect(sendFramesOf(streams[0])).toHaveLength(1));
    await settleLegendList();

    expect(tracked.send.drafts[0]?.draftId.length).toBeGreaterThan(0);
    expect(sendFramesOf(streams[0])).toHaveLength(1);
    const frame = sendFramesOf(streams[0])[0];
    const trackRequests = trackedDrafts();
    expect(
      trackRequests.filter((request) => request.send.drafts.length > 0),
    ).toEqual([tracked]);
    const noDraftTracks = trackRequests.filter(
      (request) => request.send.drafts.length === 0,
    );
    expect(noDraftTracks).toHaveLength(1);
    const dispatchTrack = noDraftTracks.at(0);
    if (dispatchTrack === undefined)
      throw new Error("expected the dispatch's empty desktop draft take");
    expect(dispatchTrack.send.messageId).toBe(frame.messageId);
    expect(
      refusedDrafts().filter(
        (request) => request.messageId === tracked.send.messageId,
      ),
    ).toHaveLength(1);
  });

  it("edits the desktop take above existing text and returns its slot once", async () => {
    const tracked = await parkFromEnter(FIRST_TEXT);
    putText(SECOND_TEXT);

    fireEvent.click(
      within(rowFor(FIRST_TEXT)).getByRole("button", { name: "Edit" }),
    );
    await waitFor(() => {
      const draft =
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
      expect(draft).toBeDefined();
      expect(draft === undefined ? "" : draftParagraphText(draft.content)).toBe(
        `${FIRST_TEXT}\n\n${SECOND_TEXT}`,
      );
      expect(waitingRows()).toHaveLength(0);
    });

    expect(
      refusedDrafts().filter(
        (request) =>
          request.messageId === tracked.send.messageId &&
          request.savedHandBack === true,
      ),
    ).toHaveLength(1);
    expect(sendFramesOf(streams[0])).toEqual([]);
  });

  it("removes the waiting row and retires the desktop draft without dispatch", async () => {
    const tracked = await parkFromEnter(FIRST_TEXT);

    fireEvent.click(
      within(rowFor(FIRST_TEXT)).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => expect(waitingRows()).toHaveLength(0));

    expect(
      draftParagraphText(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content ?? textOnlyDraftOf(""),
      ),
    ).toBe("");
    expect(
      refusedDrafts().filter(
        (request) =>
          request.messageId === tracked.send.messageId &&
          request.savedHandBack === true,
      ),
    ).toHaveLength(1);
    expect(sendFramesOf(streams[0])).toEqual([]);
  });

  it("returns a parked desktop draft once when the page closes", async () => {
    const tracked = await parkFromEnter(FIRST_TEXT);

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    await waitFor(() => {
      const draft =
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
      expect(draft === undefined ? "" : draftParagraphText(draft.content)).toBe(
        FIRST_TEXT,
      );
    });
    cleanup();

    expect(
      refusedDrafts().filter(
        (request) =>
          request.messageId === tracked.send.messageId &&
          request.savedHandBack === true,
      ),
    ).toHaveLength(1);
    expect(sendFramesOf(streams[0])).toEqual([]);
  });

  it("preserves newer text when the parked desktop draft closes", async () => {
    const tracked = await parkFromEnter(FIRST_TEXT);
    putText(SECOND_TEXT);

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    await waitFor(() => {
      const draft =
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
      expect(draft === undefined ? "" : draftParagraphText(draft.content)).toBe(
        `${FIRST_TEXT}\n\n${SECOND_TEXT}`,
      );
    });

    expect(
      refusedDrafts().filter(
        (request) =>
          request.messageId === tracked.send.messageId &&
          request.savedHandBack === true,
      ),
    ).toHaveLength(1);
    expect(sendFramesOf(streams[0])).toEqual([]);
  });

  it("keeps Edit and Remove available when the restore cannot reach main", async () => {
    const tracked = await parkFromEnter(FIRST_TEXT);
    const before = mainDraftContent(tracked);
    const row = rowFor(FIRST_TEXT);
    const call = landingSends.call.bind(landingSends);
    const refusal = vi
      .spyOn(landingSends, "call")
      .mockImplementation((request) =>
        request.kind === "restore-draft"
          ? { kind: "unavailable", reason: "main unavailable" }
          : call(request),
      );
    try {
      fireEvent.click(within(row).getByRole("button", { name: "Edit" }));
    } finally {
      refusal.mockRestore();
    }
    expect(mainDraftContent(tracked)).toEqual(before);
    await waitFor(() => {
      expect(
        within(row).getByText("Couldn’t open it to edit. Try again."),
      ).not.toBeNull();
    });
    expect(waitingRows()).toHaveLength(1);
    expect(within(row).getByRole("button", { name: "Edit" })).not.toBeNull();
    expect(within(row).getByRole("button", { name: "Remove" })).not.toBeNull();

    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(waitingRows()).toHaveLength(0));
    expect(sendFramesOf(streams[0])).toEqual([]);
    expect(trackedDrafts()).toHaveLength(1);
    expect(
      refusedDrafts().filter(
        (request) => request.messageId === tracked.send.messageId,
      ),
    ).toHaveLength(1);
  });

  it("keeps one desktop draft and never dispatches the row if Edit loses the reply after main saved it", async () => {
    const tracked = await parkFromEnter(FIRST_TEXT);
    putText(SECOND_TEXT);
    const expected = {
      type: "doc",
      content: [
        ...(textOnlyDraftOf(FIRST_TEXT).content ?? []),
        { type: "paragraph" },
        ...(textOnlyDraftOf(SECOND_TEXT).content ?? []),
      ],
    };
    // Hold the next service turn without delaying the synchronous draft take.
    const hold = Promise.withResolvers<void>();
    const paused = desktopMain.service["turn"](() => hold.promise);
    try {
      landingMain.loseNextReply(WINDOW_ID, "restore-draft");
      fireEvent.click(
        within(rowFor(FIRST_TEXT)).getByRole("button", { name: "Edit" }),
      );
      await waitFor(() => expect(waitingRows()).toHaveLength(0));
      expect(mainDraftContent(tracked)).toEqual(expected);
      await settleLegendList();
      const box = screen.getByTestId("composer-editor");
      expect(box.textContent).toBe("");
    } finally {
      await act(async () => {
        hold.resolve();
        await paused;
        await desktopMain.flush();
      });
    }
    await waitFor(() => {
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(expected);
    });
    openStream(
      streams[0],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await settleLegendList();
    expect(sendFramesOf(streams[0])).toEqual([]);
    expect(mainDraftContent(tracked)).toEqual(expected);
    expect(
      refusedDrafts().filter(
        (request) =>
          request.messageId === tracked.send.messageId &&
          request.savedHandBack === true,
      ),
    ).toHaveLength(1);
  });
});
