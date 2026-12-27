import {
  desktopMain,
  desktopSession,
  landingMain,
  landingRequests,
} from "./chat-tile-reconnect-send-desktop-bridge-setup";
import "./chat-tile-evicted-send-stubs";
import { expect, it, onTestFinished } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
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

it("returns waiting messages in order before desktop quit stops accepting writes", async () => {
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
  const prompt = {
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
  act(() => {
    useComposerDraftStore.getState().replaceDraft(CHAT_ADDRESS, later, null);
  });
  const transfer = landingRequests.find(
    (request) => request.kind === "track-chat-draft-send",
  );
  const address = transfer?.send.drafts[0]?.source?.address;
  if (!transfer || !address)
    throw new Error("expected the saved draft address");
  const read = {
    kind: "read-chat-draft-takes" as const,
    accountId: transfer.send.accountId,
  };
  const before = ledger.openWindow("second").landingSends.call(read);
  if (before.kind !== "chat-draft-takes")
    throw new Error("expected desktop takes");
  expect(before.takes).toHaveLength(2);

  act(() => saveBeforeQuit());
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
      { type: "paragraph" },
      ...(later.content ?? []),
    ],
  });
  const sibling = ledger.openWindow("second").landingSends;
  expect(sibling.call(read)).toEqual({ kind: "chat-draft-takes", takes: [] });
});
