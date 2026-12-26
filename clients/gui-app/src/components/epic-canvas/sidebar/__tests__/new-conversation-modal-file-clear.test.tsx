import { testState } from "./new-conversation-modal-test-mocks";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  fileTransfer,
  pdfFile,
  attachedFileNames,
} from "@/lib/composer/__tests__/file-drop-fixtures";
import {
  putOnlyRequester,
  waitForSettled,
} from "@/lib/composer/__tests__/file-attachment-fixtures";
import { fileAttachmentAttrsOf } from "@/lib/composer/file-attachments";
import { openModalWindow } from "./new-conversation-modal-desktop-window";

it("does not send a mounted modal's pending file attachment after another window Clears", async () => {
  window.localStorage.clear();
  testState.editorRef = null;
  testState.localHostId = "other-host";
  testState.client = putOnlyRequester(testState.putBlob);
  testState.putBlob.mockReset();
  testState.putBlob.mockResolvedValue({ ok: true });
  const main = await DesktopStateTestMain.create();
  onTestFinished(() => main.close());
  const openWindow = main.openWindow.bind(main);
  const parked: Array<() => void> = [];
  const open = vi.spyOn(main, "openWindow").mockImplementation((id) => {
    const bridge = openWindow(id);
    if (id !== "w2") return bridge;
    bridge.holdCleared = true;
    const onAdmission = bridge.onAdmission.bind(bridge);
    vi.spyOn(bridge, "onAdmission").mockImplementation((handler) =>
      onAdmission((admission) => parked.push(() => handler(admission))),
    );
    parked.push(() => bridge.releaseCleared());
    return bridge;
  });
  const modal = await openModalWindow(
    main,
    {
      // A person's own computer takes a file while the message is written.
      install: async () => {
        const { installHostDirectoryRows, sandboxHostEntry } =
          await import("@/lib/sandboxes/__tests__/sandbox-host-directory-fixture");
        installHostDirectoryRows([
          sandboxHostEntry(testState.placementHostId, null),
        ]);
      },
    },
    onTestFinished,
  );
  open.mockRestore();

  const { readFileAttachmentUploadStatus } =
    await import("@/lib/composer/file-attachment-upload");
  const file = pdfFile("queued.pdf");
  const bytes = await file.arrayBuffer();
  const read = Promise.withResolvers<void>();
  const release = Promise.withResolvers<ArrayBuffer>();
  vi.spyOn(file, "arrayBuffer")
    .mockResolvedValueOnce(bytes)
    .mockImplementationOnce(() => {
      read.resolve();
      return release.promise;
    });
  fireEvent.drop(screen.getByTestId("composer-editor"), {
    dataTransfer: fileTransfer([file]),
  });
  await read.promise;
  const editorJSON = () => {
    const json = testState.editorRef?.current?.getJSON();
    if (json === undefined) throw new Error("expected mounted editor");
    return json;
  };
  expect(attachedFileNames(editorJSON())).toEqual(["queued.pdf"]);
  const node = editorJSON()
    .content?.flatMap(({ content }) => content ?? [])
    .map((leaf) => fileAttachmentAttrsOf(leaf.attrs))
    .find((attrs) => attrs !== null);
  if (node === undefined) throw new Error("expected attached node");
  expect(readFileAttachmentUploadStatus(node.id)).toBe("uploading");
  expect(testState.putBlob).not.toHaveBeenCalled();

  await modal.clearInAnotherWindow();
  expect(parked).toHaveLength(2);
  expect(attachedFileNames(editorJSON())).toEqual(["queued.pdf"]);
  release.resolve(bytes);
  await waitForSettled(node.id, readFileAttachmentUploadStatus);
  expect(readFileAttachmentUploadStatus(node.id)).toBe("cancelled");
  expect(testState.putBlob).not.toHaveBeenCalled();

  modal.act(() => {
    for (const deliver of parked) deliver();
  });
  expect(attachedFileNames(editorJSON())).toEqual([]);
  fireEvent.drop(screen.getByTestId("composer-editor"), {
    dataTransfer: fileTransfer([pdfFile("fresh.pdf")]),
  });
  await waitFor(() => {
    expect(testState.putBlob).toHaveBeenCalledTimes(1);
    expect(testState.putBlob.mock.lastCall?.slice(0, 2)).toMatchObject([
      "drafts.putBlob",
      { kind: "file", fileName: "fresh.pdf" },
    ]);
    expect(testState.putBlob.mock.lastCall?.[2].dispatchSignal).toBeInstanceOf(
      AbortSignal,
    );
  });
  expect(attachedFileNames(editorJSON())).toEqual(["fresh.pdf"]);
});
