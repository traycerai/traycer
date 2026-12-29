import {
  landingMain,
  landingRequests,
  failClaimedRead,
  flushDesktop,
  holdPublication,
  installDesktopFixture,
  rowFor,
  WINDOW_ID,
} from "./chat-tile-reconnect-send-desktop-controls";
import { expect, it, onTestFinished } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  deviceFile,
  docOfDeviceFiles,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import { withFileOnDevice } from "@/lib/composer/landing-image-store";
import {
  useComposerDraftStore,
  readComposerDraftSnapshot,
} from "@/stores/composer/composer-draft-store";
import {
  findFilesTestState,
  TEAM_ENVIRONMENT_OWNER_ID,
} from "./chat-tile-evicted-send-mock-state";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  openStream,
  runningShell,
  sendFramesOf,
  stageRebind,
  streams,
  textInContent,
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";

installDesktopFixture();

it.each(["file", "folder"] as const)(
  "disarms an in-progress %s send when Edit saved but the read failed",
  async (kind) => {
    const files = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    let draft = textOnlyDraftOf(FIRST_TEXT);
    if (kind === "folder") stageRebind();
    else {
      installFreshIndexedDb();
      const file = await deviceFile("report.pdf");
      await withFileOnDevice(file.hash, file.bytes, () => Promise.resolve());
      draft = {
        ...draft,
        content: [
          ...(draft.content ?? []),
          ...(docOfDeviceFiles([file]).content ?? []),
        ],
      };
      findFilesTestState.answer = async () => {
        started.resolve();
        await files.promise;
        return { missing: [], unread: [] };
      };
      onTestFinished(() => {
        files.resolve();
        findFilesTestState.answer = null;
      });
    }
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
      useComposerDraftStore.getState().replaceDraft(CHAT_ADDRESS, draft, null);
    });
    const box = screen.getByTestId("composer-editor");
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByText("Sends when reconnected");
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(CHAT_ADDRESS, textOnlyDraftOf(SECOND_TEXT), null);
    });
    await flushDesktop();
    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      kind === "folder" ? [runningShell()] : undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    if (kind === "file") await started.promise;
    else await screen.findByTestId("teardown-commit-dialog");
    expect(sendFramesOf(stream)).toEqual([]);
    const row = rowFor(FIRST_TEXT);
    const refusal = failClaimedRead();
    const release = holdPublication();
    try {
      landingMain.loseNextReply(WINDOW_ID, "restore-draft");
      // The consent modal hides the row from accessibility queries. Drive
      // its pending Edit directly to exercise the already armed callback.
      fireEvent.click(
        within(row).getByRole("button", { name: "Edit", hidden: true }),
      );
      await within(row).findByText("Couldn’t open it to edit. Try again.");
      expect(
        landingRequests.some(
          (request) => request.kind === "read-claimed-draft",
        ),
      ).toBe(true);
      await act(async () => {
        files.resolve();
        await files.promise;
        const consent = screen.queryByTestId("teardown-commit-immediate");
        if (consent) fireEvent.click(consent);
      });
      expect(sendFramesOf(stream)).toEqual([]);
      expect(screen.queryByTestId("teardown-commit-dialog")).toBeNull();
      expect(editorOf(box).getText()).toBe(SECOND_TEXT);
      expect(
        textInContent(readComposerDraftSnapshot(CHAT_ADDRESS).content),
      ).toBe(SECOND_TEXT);
      expect(
        within(row)
          .getByRole("button", { name: "Edit" })
          .hasAttribute("disabled"),
      ).toBe(false);
      expect(
        within(row)
          .getByRole("button", { name: "Remove" })
          .hasAttribute("disabled"),
      ).toBe(false);
    } finally {
      refusal.mockRestore();
      files.resolve();
      await release();
    }
    expect(sendFramesOf(stream)).toEqual([]);
  },
);
