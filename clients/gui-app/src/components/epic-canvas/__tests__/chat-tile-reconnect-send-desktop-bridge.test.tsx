import {
  desktopMain,
  landingMain,
  landingRequests,
  landingSends,
  WINDOW_ID,
  flushDesktop,
  holdPublication,
  holdProjections,
  installDesktopFixture,
  mainDraftContent,
  putText,
  rowFor,
  waitingRows,
} from "./chat-tile-reconnect-send-desktop-controls";
import { describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { type LandingSendsRequest } from "@traycer-clients/shared/landing-send-operations";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  openStream,
  sendFramesOf,
  streams,
  textInContent,
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";

import {
  editorOf,
  typeInto,
} from "@/components/chat/composer/__tests__/composer-editor-dom-support";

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

function draftParagraphText(
  content: Parameters<typeof textInContent>[0],
): string {
  return content.content?.map(textInContent).join("\n") ?? "";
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

const combinedText = `${FIRST_TEXT}\n\n${SECOND_TEXT}`;

function combinedDraft() {
  return {
    type: "doc",
    content: [
      ...(textOnlyDraftOf(FIRST_TEXT).content ?? []),
      { type: "paragraph" },
      ...(textOnlyDraftOf(SECOND_TEXT).content ?? []),
    ],
  };
}

function storeText(): string {
  const draft =
    useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
  return draft ? draftParagraphText(draft.content) : "";
}

async function editLosingReply() {
  landingMain.loseNextReply(WINDOW_ID, "restore-draft");
  fireEvent.click(
    within(rowFor(FIRST_TEXT)).getByRole("button", { name: "Edit" }),
  );
  await waitFor(() => expect(waitingRows()).toHaveLength(0));
  await settleLegendList();
}

function expectCombined(tracked: TrackChatDraft, suffix: string) {
  expect(
    editorOf(screen.getByTestId("composer-editor")).getText({
      blockSeparator: "\n",
    }),
  ).toBe(combinedText + suffix);
  expect(storeText()).toBe(combinedText + suffix);
  expect(mainDraftContent(tracked)).toEqual(
    useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
      ?.content,
  );
  expect(waitingRows()).toHaveLength(0);
}

function typeX() {
  const box = screen.getByTestId("composer-editor");
  fireEvent.keyDown(box, { key: "x", code: "KeyX" });
  typeInto(box, " x");
}

function reopenStream() {
  openStream(
    streams[0],
    ADMITTED_SAVED_CREATOR_ACCESS,
    undefined,
    TEAM_ENVIRONMENT_OWNER_ID,
  );
}

installDesktopFixture();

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
    await flushDesktop();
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
    await flushDesktop();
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
    await flushDesktop();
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
    landingMain.loseNextReply(WINDOW_ID, "restore-draft");
    fireEvent.click(
      within(rowFor(FIRST_TEXT)).getByRole("button", { name: "Edit" }),
    );
    await waitFor(() => expect(waitingRows()).toHaveLength(0));
    const expected = {
      type: "doc",
      content: [
        ...(textOnlyDraftOf(FIRST_TEXT).content ?? []),
        { type: "paragraph" },
        ...(textOnlyDraftOf(SECOND_TEXT).content ?? []),
      ],
    };
    expect(mainDraftContent(tracked)).toEqual(expected);
    // Main updates the slot before its queued turn publishes the draft to the window.
    await act(async () => {
      await desktopMain.flush();
    });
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

  it("keeps the box and store populated through late take records and shows Edit before publication", async () => {
    const tracked = await parkFromEnter(FIRST_TEXT);
    putText(SECOND_TEXT);
    const editor = editorOf(screen.getByTestId("composer-editor"));
    const box = () => editor.getText({ blockSeparator: "\n" });
    const samples = { box: [box()], store: [storeText()] };
    const sampleBox = () => {
      samples.box.push(box());
    };
    editor.on("transaction", sampleBox);
    const unsubscribe = useComposerDraftStore.subscribe(() => {
      samples.store.push(storeText());
    });
    const release = holdPublication();
    try {
      await editLosingReply();
      expect(mainDraftContent(tracked)).toEqual(combinedDraft());
      expect(samples.box).not.toContain("");
      expect(samples.store).not.toContain("");
      expect(box()).toBe(combinedText);
      expect(storeText()).toBe(combinedText);
    } finally {
      try {
        await release();
      } finally {
        editor.off("transaction", sampleBox);
        unsubscribe();
      }
    }
    expect(samples.box).not.toContain("");
    expect(samples.store).not.toContain("");
    expectCombined(tracked, "");
  });

  it("shows both paragraphs even if main's combined publication is dropped", async () => {
    const tracked = await parkFromEnter(FIRST_TEXT);
    putText(SECOND_TEXT);
    const release = holdPublication();
    try {
      await editLosingReply();
    } finally {
      const projection = holdProjections();
      try {
        await release();
      } finally {
        projection.drop();
      }
      expect(projection.count()).toBeGreaterThan(0);
    }
    expectCombined(tracked, "");
  });

  it("appends typing to the combined draft during the hold and keeps it on release", async () => {
    const tracked = await parkFromEnter(FIRST_TEXT);
    putText(SECOND_TEXT);
    const release = holdPublication();
    try {
      await editLosingReply();
      const beforeTyping = editorOf(
        screen.getByTestId("composer-editor"),
      ).getText({ blockSeparator: "\n" });
      typeX();
      expectCombined(tracked, " x");
      expect(beforeTyping).toBe(combinedText);
    } finally {
      await release();
    }
    expectCombined(tracked, " x");
  });

  it("sends the edited draft with new typing once and never restores it on release", async () => {
    const tracked = await parkFromEnter(FIRST_TEXT);
    putText(SECOND_TEXT);
    const release = holdPublication();
    const checkSent = () => {
      const frames = streams.flatMap(sendFramesOf);
      expect(frames).toHaveLength(1);
      expect(draftParagraphText(frames[0].content)).toBe(combinedText + " x");
      expect(waitingRows()).toHaveLength(0);
      expect(mainDraftContent(tracked)).toBeNull();
    };
    try {
      await editLosingReply();
      const beforeTyping = editorOf(
        screen.getByTestId("composer-editor"),
      ).getText({ blockSeparator: "\n" });
      typeX();
      const beforeEnter = storeText();
      reopenStream();
      fireEvent.keyDown(screen.getByTestId("composer-editor"), {
        key: "Enter",
      });
      await waitFor(() =>
        expect(streams.flatMap(sendFramesOf)).toHaveLength(1),
      );
      checkSent();
      expect(beforeEnter).toBe(combinedText + " x");
      expect(beforeTyping).toBe(combinedText);
    } finally {
      await release();
    }
    checkSent();
  });

  it("shows the combined draft on reopening the tile while publication is held", async () => {
    const tracked = await parkFromEnter(FIRST_TEXT);
    putText(SECOND_TEXT);
    const release = holdPublication();
    try {
      await editLosingReply();
      cleanup();
      await mountOnItsHost(
        ADMITTED_SAVED_CREATOR_ACCESS,
        TEAM_CREATOR_CHAT_SOURCE,
      );
      expectCombined(tracked, "");
    } finally {
      await release();
    }
    expectCombined(tracked, "");
  });
});
