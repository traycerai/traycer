import { testState } from "./new-conversation-modal-test-mocks";
import { useRef, useState, type ComponentType } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { Selection } from "@tiptap/pm/state";
import { expect } from "vitest";
import {
  clearPrestartHosts,
  installPrestartHost,
} from "@/lib/epics/__tests__/new-chat-prestart-host-mocks";
import {
  FakePrestartClient,
  prestartHostEntry,
} from "@/lib/epics/__tests__/new-chat-prestart-fixtures";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { putOnlyRequester } from "@/lib/composer/__tests__/file-attachment-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";

export const MODAL_EPIC_ID = "epic-1";
export const MODAL_HOST_ID = "host-a";

/** The placement host's stream client and the transport pins its early agents hold. */
export const modalPrestart = {
  client: new FakePrestartClient("modal-client"),
  pins: { held: 0 },
};

/** Gives the modal's host a fresh stream client; call before each test. */
export function installModalPrestartHost(): void {
  modalPrestart.client = new FakePrestartClient("modal-client");
  modalPrestart.pins.held = 0;
  installPrestartHost(MODAL_HOST_ID, modalPrestart.client, modalPrestart.pins);
  testState.client = {
    ...putOnlyRequester(testState.putBlob),
    getActiveHost: () => prestartHostEntry(MODAL_HOST_ID),
    getActiveHostId: () => MODAL_HOST_ID,
  };
  testState.editorRef = null;
  testState.createChat.mockReset();
  testState.titleWriteError = null;
  useAuthStore.setState({
    profile: { userId: "user-1", userName: "Tester", email: "t@example.com" },
  });
  useNewConversationModalStore.getState().resetForTests();
}

export async function resetModalPrestartHost(): Promise<void> {
  const { closeAllNewChatPrestarts } =
    await import("@/lib/epics/new-chat-prestart");
  closeAllNewChatPrestarts();
  clearPrestartHosts();
  useStagedSandboxStore.setState({ bySurface: {} });
  useAuthStore.setState({ profile: null });
  useNewConversationModalStore.getState().resetForTests();
}

/**
 * The real modal body over the real editor, mounted once its editor is ready.
 * The modal is loaded here, not at the top of the file, so a case may
 * un-mock a store before the modal first reads it.
 */
export async function mountPrestartModal(): Promise<void> {
  const { createAppQueryClient } = await import("@/lib/query-client");
  const { SurfacePresentationBoundary } =
    await import("@/components/layout/surface-presentation-boundary");
  const { Dialog, DialogContent } = await import("@/components/ui/dialog");
  const { createComposerPickerStore } =
    await import("@/components/chat/composer/picker/composer-picker-store");
  const { NewConversationModalBody } =
    await import("../new-conversation-modal");
  const { NewConversationTransientContext } =
    await import("../new-conversation-transient-context");

  const Modal: ComponentType = () => {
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
                  epicId={MODAL_EPIC_ID}
                  tabId="tab-1"
                  placement={null}
                  parentId={null}
                  hostId={null}
                  dismissPickerRef={dismissPickerRef}
                  inTile={false}
                  onSubmitted={() => undefined}
                />
              </NewConversationTransientContext.Provider>
            </DialogContent>
          </Dialog>
        </SurfacePresentationBoundary>
      </QueryClientProvider>
    );
  };
  render(<Modal />);
  await waitFor(() => {
    expect(screen.getByTestId("composer-editor")).toBeTruthy();
    expect(testState.editorRef?.current?.isReady()).toBe(true);
  });
}

/** Types as the person does: the editor reports the edit as theirs. */
export function typeAsPerson(text: string): void {
  const input = document.querySelector<HTMLElement>("[contenteditable=true]");
  if (input === null) throw new Error("the modal editor is unavailable");
  const { view } = editorOf(input);
  act(() => {
    const position = Selection.atEnd(view.state.doc).to;
    const insert = () => view.state.tr.insertText(text, position);
    const handled = view.someProp("handleTextInput", (handler) =>
      handler(view, position, position, text, insert),
    );
    if (!handled) view.dispatch(insert());
  });
}

export function pressSend(): void {
  act(() => {
    testState.bodySubmit?.();
  });
}
