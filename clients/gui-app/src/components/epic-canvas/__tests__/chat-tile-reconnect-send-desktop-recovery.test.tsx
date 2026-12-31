import {
  landingMain,
  landingSends,
  landingRequests,
  WINDOW_ID,
  firstTrackedDraft,
  flushDesktop,
  holdProjections,
  installDesktopFixture,
  mainDraftContent,
  putText,
  rowFor,
  waitingRows,
} from "./chat-tile-reconnect-send-desktop-controls";
import { expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import {
  useComposerDraftStore,
  readComposerDraftSnapshot,
  restoreComposerDraftIdentity,
} from "@/stores/composer/composer-draft-store";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";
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
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";

import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";

installDesktopFixture();
const target = { hostId: "host-1", accountId: "owner-1" };
const CANVAS_CAPTURE: CanvasAnnotationRecord = {
  kind: "browser-annotation",
  annotationId: "canvas-capture",
  source: {
    kind: "canvas",
    artifactId: "artifact",
    artifactTitle: "Board",
    boardPath: "board.html",
    canvasPage: null,
  },
  capturedAt: 1,
  comment: "Check this element",
  counts: { elements: 0, regions: 1, strokes: 0 },
  elements: [],
  imageHash: null,
  imageFileName: null,
  droppedElementCount: 0,
};
const OWED_DELIVERY = {
  draftId: "owed-draft",
  target,
  sourceChatId: "other-chat",
};
function edit(text: string) {
  fireEvent.click(within(rowFor(text)).getByRole("button", { name: "Edit" }));
}
function box() {
  return screen.getByTestId("composer-editor");
}
async function start() {
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  act(() => {
    streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
  });
  putText(FIRST_TEXT);
}
async function park(count: number) {
  fireEvent.keyDown(box(), { key: "Enter" });
  await waitFor(() => expect(waitingRows()).toHaveLength(count));
}
it.each([false, true])(
  "restores the parked card and owed delivery after a lost reply (second card %s)",
  async (second) => {
    await start();
    act(() => {
      useComposerDraftStore
        .getState()
        .restoreBrowserAnnotations(CHAT_ADDRESS, [CANVAS_CAPTURE]);
      restoreComposerDraftIdentity(
        CHAT_ADDRESS,
        { draftDeliveries: [OWED_DELIVERY] },
        target.accountId,
      );
    });
    await flushDesktop();
    const { release } = holdProjections();
    try {
      await park(1);
      expect(firstTrackedDraft().send.drafts).toContainEqual(
        expect.objectContaining(OWED_DELIVERY),
      );
      expect(
        rowFor(FIRST_TEXT).querySelector(
          '[data-annotation-id="canvas-capture"]',
        ),
      ).not.toBeNull();
      putText(SECOND_TEXT);
      if (second)
        act(() => {
          useComposerDraftStore
            .getState()
            .restoreBrowserAnnotations(CHAT_ADDRESS, [
              {
                ...CANVAS_CAPTURE,
                annotationId: "canvas-B",
                comment: "Card B",
              },
            ]);
        });
      await flushDesktop();
      if (second)
        expect(
          document.querySelector('[data-annotation-id="canvas-B"]'),
        ).not.toBeNull();
      landingMain.loseNextReply(WINDOW_ID, "restore-draft");
      edit(FIRST_TEXT);
      await waitFor(() => expect(waitingRows()).toHaveLength(0));
    } finally {
      await release();
    }
    cleanup();
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    await flushDesktop();
    const expected = second
      ? ["canvas-B", "canvas-capture"]
      : ["canvas-capture"];
    const current = readComposerDraftSnapshot(CHAT_ADDRESS);
    expect(editorOf(box()).getText({ blockSeparator: "\n" })).toBe(
      `${FIRST_TEXT}\n\n${SECOND_TEXT}`,
    );
    expect(waitingRows()).toHaveLength(0);
    expect(
      current.browserAnnotations.map((card) => card.annotationId).sort(),
    ).toEqual(expected);
    // Two comments share one card in the box; each shows in the list it opens.
    if (second) {
      const group = screen.getByTestId("comment-group-card");
      expect(group.textContent).toContain("2 comments");
      fireEvent.click(group);
    }
    for (const id of expected)
      expect(
        document.querySelectorAll(`[data-annotation-id="${id}"]`),
      ).toHaveLength(1);
    expect(current.returnedDraftDeliveries).toEqual([OWED_DELIVERY]);
    expect(streams.flatMap(sendFramesOf)).toEqual([]);
  },
);
it("edits B then restores A on the first press even when A's reply is lost", async () => {
  await start();
  await park(1);
  putText(SECOND_TEXT);
  await park(2);
  const { release } = holdProjections();
  try {
    edit(SECOND_TEXT);
    await waitFor(() => expect(waitingRows()).toHaveLength(1));
    expect(editorOf(box()).getText()).toBe(SECOND_TEXT);
    landingMain.loseNextReply(WINDOW_ID, "restore-draft");
    edit(FIRST_TEXT);
  } finally {
    await release();
  }
  expect(waitingRows()).toHaveLength(0);
  expect(editorOf(box()).getText({ blockSeparator: "\n" })).toBe(
    `${FIRST_TEXT}\n\n${SECOND_TEXT}`,
  );
  expect(mainDraftContent(firstTrackedDraft())).toEqual(
    readComposerDraftSnapshot(CHAT_ADDRESS).content,
  );
  expect(streams.flatMap(sendFramesOf)).toEqual([]);
});

it.each([true, false])(
  "reconnect checks ownership after two lost restore answers (main saved %s)",
  async (saved) => {
    await start();
    await park(1);
    putText(SECOND_TEXT);
    await flushDesktop();
    const call = landingSends.call.bind(landingSends);
    let attempts = 0;
    const { release } = holdProjections();
    const replies = vi
      .spyOn(landingSends, "call")
      .mockImplementation((request) => {
        if (request.kind !== "restore-draft") return call(request);
        attempts++;
        if (saved) call(request);
        return { kind: "unavailable", reason: "reply lost" };
      });
    try {
      edit(FIRST_TEXT);
      expect(attempts).toBe(2);
      openStream(
        streams[0],
        ADMITTED_SAVED_CREATOR_ACCESS,
        undefined,
        TEAM_ENVIRONMENT_OWNER_ID,
      );
      await flushDesktop();
    } finally {
      replies.mockRestore();
      await release();
    }
    const frames = streams.flatMap(sendFramesOf);
    expect(frames).toHaveLength(saved ? 0 : 1);
    expect(editorOf(box()).getText({ blockSeparator: "\n" })).toBe(
      saved ? `${FIRST_TEXT}\n\n${SECOND_TEXT}` : SECOND_TEXT,
    );
  },
);

it("settles an unanswered Edit on its own publication and sends only a fresh Enter", async () => {
  await start();
  await park(1);
  putText(SECOND_TEXT);
  await flushDesktop();
  const original = firstTrackedDraft();
  const projection = holdProjections();
  const call = landingSends.call.bind(landingSends);
  const replies = vi
    .spyOn(landingSends, "call")
    .mockImplementation((request) => {
      if (request.kind === "read-claimed-draft")
        return { kind: "unavailable", reason: "read unavailable" };
      if (request.kind !== "restore-draft") return call(request);
      call(request);
      return { kind: "unavailable", reason: "reply lost" };
    });
  try {
    // Keep a real older publication from another chat to deliver first.
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(
          { ...CHAT_ADDRESS, chatId: "other-chat" },
          textOnlyDraftOf("unrelated"),
          null,
        );
    });
    await flushDesktop();
    const unrelated = projection.count();
    expect(unrelated).toBeGreaterThan(0);
    edit(FIRST_TEXT);
    expect(
      landingRequests.filter((r) => r.kind === "restore-draft"),
    ).toHaveLength(2);
    expect(
      landingRequests.filter((r) => r.kind === "read-claimed-draft"),
    ).toHaveLength(1);
    expect(waitingRows()).toHaveLength(1);
    expect(streams.flatMap(sendFramesOf)).toEqual([]);
    // An unrelated event cannot stand in for receipt evidence. Keep the read
    // unavailable for this event, then restore IPC for the real publication.
    projection.deliver(unrelated);
    await flushDesktop();
    expect(waitingRows()).toHaveLength(1);
    expect(editorOf(box()).getText()).toBe(SECOND_TEXT);
  } finally {
    replies.mockRestore();
    await projection.release();
  }
  expect(editorOf(box()).getText({ blockSeparator: "\n" })).toBe(
    `${FIRST_TEXT}\n\n${SECOND_TEXT}`,
  );
  expect(waitingRows()).toHaveLength(0);
  expect(streams.flatMap(sendFramesOf)).toEqual([]);
  const content = readComposerDraftSnapshot(CHAT_ADDRESS).content;
  await park(1);
  openStream(
    streams[0],
    ADMITTED_SAVED_CREATOR_ACCESS,
    undefined,
    TEAM_ENVIRONMENT_OWNER_ID,
  );
  await waitFor(() => expect(streams.flatMap(sendFramesOf)).toHaveLength(1));
  await flushDesktop();
  const frames = streams.flatMap(sendFramesOf);
  expect(frames).toHaveLength(1);
  expect(frames[0].messageId).not.toBe(original.send.messageId);
  expect(frames[0].content).toEqual(content);
});
