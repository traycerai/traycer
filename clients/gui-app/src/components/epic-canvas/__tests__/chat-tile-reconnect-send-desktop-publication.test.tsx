import {
  landingMain,
  WINDOW_ID,
  holdPublication,
  holdProjections,
  type TrackChatDraft,
  draftParagraphText,
  parkFromEnter,
  installDesktopFixture,
  mainDraftContent,
  putText,
  rowFor,
  waitingRows,
} from "./chat-tile-reconnect-send-desktop-controls";
import { describe, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";

import {
  editorOf,
  typeInto,
} from "@/components/chat/composer/__tests__/composer-editor-dom-support";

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
