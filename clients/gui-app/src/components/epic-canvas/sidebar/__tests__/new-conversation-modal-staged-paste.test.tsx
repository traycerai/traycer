import { testState } from "./new-conversation-modal-test-mocks";
import { useRef, useState } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { putOnlyRequester } from "@/lib/composer/__tests__/file-attachment-fixtures";
import {
  attachedFileNames,
  fileTransfer,
  pdfFile,
  typedPathSpans,
} from "@/lib/composer/__tests__/file-drop-fixtures";
import { createAppQueryClient } from "@/lib/query-client";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  STAGED_NEW_TARGET,
  stagedExistingTarget,
} from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { NewConversationModalBody } from "../new-conversation-modal";
import { NewConversationTransientContext } from "../new-conversation-transient-context";

/**
 * What a file dropped into the in-Epic new-conversation modal becomes while a
 * sandbox is staged on it.
 *
 * A staged sandbox is where the staged send runs the draft, though the
 * modal's placement has not moved. The placement host is this machine here, so
 * a path typed into the draft would be one the placement can read and the
 * sandbox cannot: the dropped file travels as an attachment instead.
 *
 * Nothing between the drop and the document is stubbed: the modal's own
 * `useComposerHashPaste` drives the real `ComposerPromptEditor` (through the
 * real `ComposerBody`, minus its shell and toolbar), whose document is read
 * back off the editor. What is answered is the modal's placement, this
 * renderer's own host id, the file-drop host and the placement client, whose
 * `drafts.putBlob` is the put this file observes.
 */

function Harness() {
  const [transient] = useState(() => ({
    pickerStore: createComposerPickerStore(),
  }));
  const dismissPickerRef = useRef<(() => boolean) | null>(null);
  const [queryClient] = useState(() => createAppQueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <SurfacePresentationBoundary visible focused>
        <Dialog open>
          <DialogContent>
            <NewConversationTransientContext.Provider value={transient}>
              <NewConversationModalBody
                epicId="epic-1"
                tabId="tab-1"
                placement={null}
                parentId={null}
                hostId={null}
                dismissPickerRef={dismissPickerRef}
                onSubmitted={() => undefined}
              />
            </NewConversationTransientContext.Provider>
          </DialogContent>
        </Dialog>
      </SurfacePresentationBoundary>
    </QueryClientProvider>
  );
}

const REPORT_PATH = "/Users/me/report.pdf";

function editorDocument(): JsonContent {
  const handle = testState.editorRef?.current ?? null;
  if (handle === null) throw new Error("the modal's editor is not mounted");
  return handle.getJSON();
}

async function mountModal(): Promise<void> {
  render(<Harness />);
  await waitFor(() => {
    expect(screen.getByTestId("composer-editor")).toBeTruthy();
    expect(testState.editorRef?.current?.isReady()).toBe(true);
  });
}

/** Stages `target` on the modal's own surface, as its host picker does. */
function stageOnModalSurface(target: StagedSandboxTarget): void {
  act(() => {
    useStagedSandboxStore
      .getState()
      .stage(newConversationSurfaceKey("epic-1"), target);
  });
}

function dropReport(): void {
  fireEvent.drop(screen.getByTestId("composer-editor"), {
    dataTransfer: fileTransfer([pdfFile("report.pdf")]),
  });
}

/** Resolves once the dropped file is in the draft, as a typed path or as an attachment. */
async function waitForDropToLand(): Promise<void> {
  await waitFor(() => {
    const draft = editorDocument();
    expect(
      typedPathSpans(draft).length + attachedFileNames(draft).length,
    ).toBeGreaterThan(0);
  });
}

beforeEach(() => {
  useNewConversationModalStore.getState().resetForTests();
  useNewConversationModalStore.getState().setComposerMode("epic-1", "chat");
  testState.placementHostId = "host-a";
  testState.localHostId = "host-a";
  testState.client = putOnlyRequester(testState.putBlob);
  testState.putBlob.mockReset();
  testState.putBlob.mockResolvedValue({ ok: true });
  testState.resolveDroppedFilePaths.mockReset();
  testState.resolveDroppedFilePaths.mockResolvedValue([REPORT_PATH]);
  testState.editorRef = null;
});

afterEach(() => {
  cleanup();
  useStagedSandboxStore.setState({ bySurface: {} });
  useNewConversationModalStore.getState().resetForTests();
});

describe("new-conversation modal: a file dropped while a sandbox is staged", () => {
  it("is typed as a path, and not uploaded, when nothing is staged", async () => {
    await mountModal();

    dropReport();
    await waitForDropToLand();

    expect(typedPathSpans(editorDocument())).toEqual([REPORT_PATH]);
    expect(attachedFileNames(editorDocument())).toEqual([]);
    expect(testState.putBlob).not.toHaveBeenCalled();
  });

  it.each([
    { staged: "a new sandbox", target: STAGED_NEW_TARGET },
    {
      staged: "a resting sandbox on another computer",
      target: stagedExistingTarget("sandbox-host"),
    },
  ])(
    "is uploaded as an attachment, with no path typed, when $staged is staged",
    async ({ target }) => {
      await mountModal();
      stageOnModalSurface(target);

      dropReport();
      await waitForDropToLand();

      expect(typedPathSpans(editorDocument())).toEqual([]);
      expect(attachedFileNames(editorDocument())).toEqual(["report.pdf"]);
      await waitFor(() => expect(testState.putBlob).toHaveBeenCalledTimes(1));
      expect(testState.putBlob.mock.calls[0][1]).toMatchObject({
        kind: "file",
        fileName: "report.pdf",
        mediaType: "application/pdf",
      });
    },
  );
});
