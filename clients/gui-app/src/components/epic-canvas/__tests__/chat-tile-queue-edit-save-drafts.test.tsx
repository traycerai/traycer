import "./chat-tile-queue-edit-save-test-support";
import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { landingLiveImageRootHashes } from "@/lib/composer/landing-image-budget";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import {
  chatHarness,
  LOCAL_PICK,
  SHELL_UNDER_A,
  editRow,
  pickInEdit,
  saveEdit,
  queueEditFrames,
} from "./chat-tile-queue-edit-harness";
import {
  CHAT_ADDRESS,
  composerText,
  draftText,
  editEnded,
  typeAtEnd,
} from "./chat-tile-queue-edit-row-test-support";

describe("chat-tile saving a queued message's folders while a chat shell runs where the chat is bound", () => {
  it("saves from the real composer and restores the prior text and selection without an ordinary send", async () => {
    const original = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "earlier draft" }],
        },
      ],
    };
    useComposerDraftStore.getState().replaceDraft(CHAT_ADDRESS, original, {
      from: 4,
      to: 4,
    });
    await editRow(null, []);
    await typeAtEnd(", corrected");
    const editor = await screen.findByTestId("composer-editor");

    fireEvent.keyDown(editor, { key: "Enter" });

    await waitFor(() => expect(queueEditFrames()).toHaveLength(1));
    await editEnded();
    const restored =
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
    expect(draftText()).toBe("earlier draft");
    expect(restored?.selection).toEqual({ from: 4, to: 4 });
    expect(queueEditFrames()).toHaveLength(1);
    expect(queueEditFrames()[0]).toMatchObject({
      kind: "queueEdit",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "edited queue item, corrected" }],
          },
        ],
      },
    });
    expect(chatHarness.sent.filter((frame) => frame.kind === "send")).toEqual(
      [],
    );
  });

  it("uses one phone tap to save an edit and leaves the restored draft unsent", async () => {
    useComposerDraftStore.getState().replaceDraft(
      CHAT_ADDRESS,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "draft after phone save" }],
          },
        ],
      },
      { from: 3, to: 3 },
    );
    setPhoneLayoutOnly(true);
    try {
      await editRow(null, []);
      const queue = await screen.findByRole("button", { name: "Queue" });

      fireEvent.pointerDown(queue, { pointerType: "touch" });
      fireEvent.pointerUp(queue, { pointerType: "touch" });
      fireEvent.click(queue, { detail: 1 });

      await waitFor(() => expect(queueEditFrames()).toHaveLength(1));
      await editEnded();
      expect(draftText()).toBe("draft after phone save");
      expect(chatHarness.sent.filter((frame) => frame.kind === "send")).toEqual(
        [],
      );
    } finally {
      setPhoneLayoutOnly(false);
    }
  });

  it("restores the prior draft after a real Save waits for folder confirmation", async () => {
    useComposerDraftStore.getState().replaceDraft(
      CHAT_ADDRESS,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "draft behind delayed save" }],
          },
        ],
      },
      { from: 2, to: 2 },
    );
    await editRow(null, [SHELL_UNDER_A]);
    pickInEdit(LOCAL_PICK);
    const editor = await screen.findByTestId("composer-editor");

    fireEvent.keyDown(editor, { key: "Enter" });
    await screen.findByTestId("teardown-commit-dialog");
    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));

    await waitFor(() => expect(queueEditFrames()).toHaveLength(1));
    await editEnded();
    expect(draftText()).toBe("draft behind delayed save");
    expect(chatHarness.sent.filter((frame) => frame.kind === "send")).toEqual(
      [],
    );
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.selection,
    ).toEqual({ from: 2, to: 2 });
  });

  it("restores the draft through the real accepted Save and keeps its image rooted", async () => {
    const imageHash = "e".repeat(64);
    useComposerDraftStore.getState().replaceDraft(
      CHAT_ADDRESS,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "my other message" }],
          },
          {
            type: "imageAttachment",
            attrs: {
              id: "saved-draft-image",
              fileName: "notes.png",
              mimeType: "image/png",
              size: 128,
              hash: imageHash,
            },
          },
        ],
      },
      { from: 3, to: 3 },
    );
    await editRow(null, []);

    expect(await saveEdit(submitCapture.onSubmitMessage)).toBe(true);
    await editEnded();

    expect(composerText()).toContain("my other message");
    expect(draftText()).toContain("my other message");
    expect(landingLiveImageRootHashes().has(imageHash)).toBe(true);
  });
});
