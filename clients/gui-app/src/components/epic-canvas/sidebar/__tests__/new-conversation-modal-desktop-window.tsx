import type { ComponentType } from "react";
import { expect } from "vitest";
import type { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  launchDesktopDraftWindow,
  launchDesktopDraftWindowAttachingLate,
} from "@/lib/persist/__tests__/desktop-draft-window";
import { testState } from "./new-conversation-modal-test-mocks";

/**
 * The in-Epic new-conversation modal in a desktop window over `clearing`, a
 * main process. The REAL modal body and editor over the real drafts store,
 * loaded as the window loads them (after the window's launch, so the store
 * is the main process's). A suite imports `new-conversation-modal-test-mocks`
 * first, and opens one window per file: a second module graph in a file
 * keeps the first's mocked modules.
 */
/**
 * The window's modal for `epic-1`, mounted with its editor ready, in a window
 * whose preferences are open, or attach only on the retry of a first open
 * main did not answer (`attachPreferences`). `setCleanup` takes what unmounts it.
 */
export async function openModalWindow(
  clearing: DesktopStateTestMain,
  mountAt:
    | "preferences-open"
    | "before-preferences-attach"
    | { readonly install: () => Promise<void> },
  setCleanup: (cleanup: () => void) => void,
) {
  let attachLate: (key: string) => Promise<void> = async () => {};
  if (mountAt !== "before-preferences-attach") {
    await launchDesktopDraftWindow(clearing, "w2", null);
    if (typeof mountAt === "object") await mountAt.install();
  } else {
    ({ attach: attachLate } = await launchDesktopDraftWindowAttachingLate(
      clearing,
      "w2",
      () => undefined,
    ));
  }
  const React = await import("react");
  const rtl = await import("@testing-library/react");
  const { QueryClientProvider } = await import("@tanstack/react-query");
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
  const { useNewConversationModalStore } =
    await import("@/stores/epics/new-conversation-modal-store");
  const { extractPlainTextFromComposerJSONContent } =
    await import("@/lib/composer/tiptap-json-content");
  const { persistKey, STORE_KEYS } = await import("@/lib/persist");
  const box = await import("@/components/bots/__tests__/bot-box-test-support");
  useNewConversationModalStore.getState().setComposerMode("epic-1", "chat");

  const Modal: ComponentType = () => {
    const [transient] = React.useState(() => ({
      pickerStore: createComposerPickerStore(),
    }));
    const dismissPickerRef = React.useRef<(() => boolean) | null>(null);
    const [queryClient] = React.useState(() => createAppQueryClient());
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
  };
  setCleanup(rtl.cleanup);
  rtl.render(<Modal />);
  await rtl.waitFor(() => {
    expect(testState.editorRef?.current?.isReady()).toBe(true);
  });
  const input = () => box.editableIn(document.body);
  return {
    act: rtl.act,
    submit: () => rtl.act(() => Promise.resolve(testState.bodySubmit?.())),
    type: (text: string) => box.typeInto(input(), text),
    /** Undo, as the keyboard does. */
    undo: () => {
      rtl.act(() => {
        rtl.fireEvent.keyDown(input(), { key: "z", ctrlKey: true });
      });
    },
    /** Redo, as the keyboard does. */
    redo: () => {
      rtl.act(() => {
        rtl.fireEvent.keyDown(input(), {
          key: "z",
          ctrlKey: true,
          shiftKey: true,
        });
      });
    },
    editorText: (): string => {
      const handle = testState.editorRef?.current ?? null;
      if (handle === null) throw new Error("the modal's editor is not mounted");
      return extractPlainTextFromComposerJSONContent(handle.getJSON());
    },
    /** The text of the epic's kept draft; `null` while it keeps none. */
    draftText: (): string | null => {
      const content =
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
          ?.content ?? null;
      return content === null
        ? null
        : extractPlainTextFromComposerJSONContent(content);
    },
    attachPreferences: () =>
      rtl.act(async () => {
        await attachLate(persistKey(STORE_KEYS.newConversationDraft));
      }),
    clearInAnotherWindow: () =>
      rtl.act(async () => {
        await clearing.service.clear({ requestId: "clear" });
      }),
  };
}
