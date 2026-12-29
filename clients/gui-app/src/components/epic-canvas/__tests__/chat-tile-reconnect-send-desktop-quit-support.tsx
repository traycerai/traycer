import {
  desktopMain,
  desktopSession,
  landingMain,
  landingRequests,
  failClaimedRead,
  firstTrackedDraft,
  flushDesktop,
  mainDraftContent,
  rowFor,
  holdProjections,
  WINDOW_ID,
} from "./chat-tile-reconnect-send-desktop-controls";
import { expect, onTestFinished } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { parseMirroredDraftRow } from "@traycer-clients/shared/landing-send-operations";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { authorComposerCommand } from "@/lib/composer/composer-authored-edit";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { saveBeforeQuit } from "@/lib/windows/window-going";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  draftOf,
  mountOnItsHost,
  sendFramesOf,
  streams,
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";
import { installDeliveryFixture } from "./chat-tile-reconnect-delivery-support";

installDeliveryFixture();

export async function quitWithWaitingMessages(
  order: "ordinary" | "lost quit replies" | "saved second",
) {
  let main = desktopMain;
  let ledger = landingMain;
  onTestFinished(async () => {
    await ledger.close();
    await main.close();
  });

  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  const stream = streams[0];
  const first = textOnlyDraftOf(FIRST_TEXT);
  act(() => {
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    useComposerDraftStore.getState().replaceDraft(CHAT_ADDRESS, first, null);
  });
  const box = screen.getByTestId("composer-editor");
  fireEvent.keyDown(box, { key: "Enter" });
  await screen.findByText("Sends when reconnected");

  const picture = draftOf(SECOND_TEXT);
  const prompt =
    order === "saved second"
      ? textOnlyDraftOf(SECOND_TEXT)
      : {
          ...picture,
          content: [
            ...(picture.content ?? []),
            {
              type: "paragraph",
              content: [
                {
                  type: "mention",
                  attrs: {
                    contextType: "file",
                    path: "src/app.tsx",
                    relPath: "src/app.tsx",
                    pathKind: "file",
                  },
                },
              ],
            },
          ],
        };
  const editor = editorOf(box);
  act(() => {
    authorComposerCommand(editor, () => editor.commands.setContent(prompt));
  });
  const second = editor.getJSON();
  expect(second).toMatchObject(prompt);
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() =>
    expect(screen.queryAllByText("Sends when reconnected")).toHaveLength(2),
  );
  const later = textOnlyDraftOf("keep typing");
  if (order !== "saved second")
    act(() => {
      useComposerDraftStore.getState().replaceDraft(CHAT_ADDRESS, later, null);
    });
  const transfer = firstTrackedDraft();
  const address = transfer.send.drafts[0]?.source?.address;
  if (!address) throw new Error("expected the saved draft address");
  const read = {
    kind: "read-chat-draft-takes" as const,
    accountId: transfer.send.accountId,
  };
  const before = ledger.openWindow("second").landingSends.call(read);
  if (before.kind !== "chat-draft-takes")
    throw new Error("expected desktop takes");
  expect(before.takes).toHaveLength(2);

  if (order === "saved second") {
    await flushDesktop();
    expect(editor.getText()).toBe("");
    const projections = holdProjections();
    onTestFinished(() => {
      projections.drop();
    });
    const failed = failClaimedRead();
    ledger.loseNextReply(WINDOW_ID, "restore-draft");
    try {
      const row = rowFor(SECOND_TEXT);
      fireEvent.click(within(row).getByRole("button", { name: "Edit" }));
      await within(row).findByText("Couldn’t open it to edit. Try again.");
      expect(mainDraftContent(transfer)).toEqual(second);
      expect(
        landingRequests.filter((r) => r.kind === "read-claimed-draft"),
      ).toHaveLength(1);
    } finally {
      failed.mockRestore();
    }
    act(() => saveBeforeQuit());
  } else if (order === "lost quit replies") {
    const failed = failClaimedRead();
    const projections = holdProjections();
    onTestFinished(() => {
      failed.mockRestore();
      projections.drop();
    });
    ledger.loseNextReply(WINDOW_ID, "restore-draft");
    act(() => saveBeforeQuit());
    expect(
      landingRequests.some((request) => request.kind === "read-claimed-draft"),
    ).toBe(true);
    expect(
      landingRequests.filter(
        (request) =>
          request.kind === "refuse-chat-draft-send" && request.savedHandBack,
      ),
    ).toHaveLength(2);
  } else {
    act(() => saveBeforeQuit());
  }
  await main.flush();
  await ledger.store.flushChatDraftsAtQuit((drafts) =>
    main.service.removeSubmittedDraftVersions(drafts),
  );
  await ledger.close();
  act(() => {
    window.dispatchEvent(new Event("pagehide"));
  });
  expect(sendFramesOf(stream)).toEqual([]);

  main = await main.relaunch();
  ledger = await LandingSendsTestMain.attachWithDraftAccount(
    main.service,
    main.directory,
    new ManualSendsClock(),
    desktopSession,
  );
  const id = main.service.currentDraftSlotId(address);
  if (id === null) throw new Error("missing draft after quit");
  expect(
    parseMirroredDraftRow(main.service.composerSlotRow(address, id))?.content,
  ).toEqual({
    type: "doc",
    content: [
      ...(first.content ?? []),
      { type: "paragraph" },
      ...second.content,
      ...(order === "saved second"
        ? []
        : [{ type: "paragraph" }, ...(later.content ?? [])]),
    ],
  });
  const sibling = ledger.openWindow("second").landingSends;
  expect(sibling.call(read)).toEqual({ kind: "chat-draft-takes", takes: [] });
}
