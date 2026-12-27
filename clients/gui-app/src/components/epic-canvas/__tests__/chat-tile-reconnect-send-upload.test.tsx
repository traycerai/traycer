import "./chat-tile-evicted-send-stubs";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { messageFiles } from "@/lib/composer/message-files";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  readFileAttachmentUploadStatus,
  resumeFileAttachmentUpload,
  type FileNodeSettle,
  type PutFileBlob,
} from "@/lib/composer/file-attachment-upload";
import { settleFileNodeInContent } from "@/lib/composer/file-attachments";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { deviceFile } from "@/lib/composer/__tests__/file-computer-fixtures";
import { withFileOnDevice } from "@/lib/composer/landing-image-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  fileNodeAttrs,
  targetFor,
  testWritePress,
} from "@/lib/composer/__tests__/file-attachment-fixtures";
import {
  CHAT_ADDRESS,
  FIRST_TEXT,
  PERSONAL_SANDBOX,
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
} from "./chat-tile-evicted-send-support";
import {
  findFilesTestState,
  HOST_ID,
  SAVED_CREATOR_USER_ID,
} from "./chat-tile-evicted-send-mock-state";

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

describe("a file still uploading when Send is pressed during reconnect", () => {
  it("keeps the text and file, then sends once after upload and reconnect finish", async () => {
    installFreshIndexedDb();
    findFilesTestState.answer = () =>
      Promise.resolve({ missing: [], unread: [] });
    onTestFinished(() => {
      findFilesTestState.answer = null;
    });
    await mountOnItsHost(
      {
        role: "owner",
        ownerUserId: SAVED_CREATOR_USER_ID,
        canAct: true,
      },
      PERSONAL_SANDBOX.source,
    );
    const file = await deviceFile("report.pdf");
    await withFileOnDevice(file.hash, file.bytes, () => Promise.resolve());
    let resolvePut: ((result: { readonly ok: true }) => void) | null = null;
    const putResult = new Promise<{ readonly ok: true }>((resolve) => {
      resolvePut = resolve;
    });
    let resolveUploadStarted: (() => void) | null = null;
    const uploadStarted = new Promise<void>((resolve) => {
      resolveUploadStarted = resolve;
    });
    const finishPut = (): void => {
      resolvePut?.({ ok: true });
    };
    onTestFinished(finishPut);
    const put: PutFileBlob = () => {
      resolveUploadStarted?.();
      return putResult;
    };
    const press = testWritePress();
    onTestFinished(() => press.end());
    const attrs = fileNodeAttrs({
      id: "reconnect-upload-file",
      hash: file.hash,
      fileName: "report.pdf",
      mediaType: "application/pdf",
      uploadState: "pending",
    });
    const fileDraft: JsonContent = {
      ...textOnlyDraftOf(FIRST_TEXT),
      content: [
        ...(textOnlyDraftOf(FIRST_TEXT).content ?? []),
        {
          type: "paragraph",
          content: [{ type: "fileAttachment", attrs: { ...attrs } }],
        },
      ],
    };
    const settle: FileNodeSettle = (nodeId, settlement) => {
      const current =
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
      if (current === undefined) return;
      const content = settleFileNodeInContent(
        current.content,
        nodeId,
        settlement,
      );
      if (content === null) return;
      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(CHAT_ADDRESS, content, null);
      });
    };
    const upload = resumeFileAttachmentUpload({
      attrs,
      target: targetFor(HOST_ID),
      put,
      settle,
      press: press.press,
      uploadAdmission: undefined,
    });
    await act(() => uploadStarted);
    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("uploading");
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(CHAT_ADDRESS, fileDraft, null);
    });

    act(() => {
      streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    const send = screen.getByRole("button", { name: "Send" });
    expect(send.hasAttribute("disabled")).toBe(false);
    clickSend();
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
    expect(sendFramesOf(streams[0])).toEqual([]);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(fileDraft);
    expect(
      toast.getToasts().map((entry) => ("title" in entry ? entry.title : null)),
    ).toContain("Your file is still uploading. Send again when it's done.");

    finishPut();
    await upload;
    await waitFor(() => {
      expect(readFileAttachmentUploadStatus(attrs.id)).toBe("stored");
    });
    clickSend();
    expect(sendFramesOf(streams[0])).toEqual([]);
    await waitFor(() => {
      expect(screen.queryAllByText("Sends when reconnected")).toHaveLength(1);
    });
    openStream(
      streams[0],
      {
        role: "owner",
        ownerUserId: SAVED_CREATOR_USER_ID,
        canAct: true,
      },
      undefined,
      SAVED_CREATOR_USER_ID,
    );
    await waitFor(() => expect(sendFramesOf(streams[0])).toHaveLength(1));
    expect(textInContent(sendFramesOf(streams[0])[0].content)).toBe(FIRST_TEXT);
    expect(messageFiles(sendFramesOf(streams[0])[0].content)).toMatchObject([
      { fileName: "report.pdf", hash: attrs.hash },
    ]);
  });
});
