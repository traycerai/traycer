import { testState } from "./new-conversation-modal-test-mocks";
import type { ComponentType } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { launchDesktopDraftWindow } from "@/lib/persist/__tests__/desktop-draft-window";

/**
 * The in-Epic new-conversation modal in a desktop window that hears another
 * window's Clear local app state. Owner rulings: "All windows show the
 * clear" and, for unsent drafts, "Clear them in every window". The REAL
 * modal body and editor over the real drafts store, loaded as the window
 * loads them (after the window's launch, so the store is the main process's)
 * and served by a main process the clear runs in.
 */

let main: DesktopStateTestMain | null = null;
let cleanup: () => void = () => {};

beforeEach(() => {
  window.localStorage.clear();
  testState.editorRef = null;
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await main?.close();
  main = null;
});

/** The window's modal for `epic-1`, mounted with its editor ready. */
async function openModal() {
  const clearing = await DesktopStateTestMain.create();
  main = clearing;
  await launchDesktopDraftWindow(clearing, "w2", null);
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
  cleanup = rtl.cleanup;
  rtl.render(<Modal />);
  await rtl.waitFor(() => {
    expect(testState.editorRef?.current?.isReady()).toBe(true);
  });
  const input = () => box.editableIn(document.body);
  return {
    act: rtl.act,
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
    clearInAnotherWindow: () =>
      rtl.act(async () => {
        await clearing.service.clear({ requestId: "clear" });
      }),
  };
}

it("empties the open editor when its window hears another window's Clear, and neither undo nor its next keystroke brings the draft back", async () => {
  const modal = await openModal();
  // History groups edits made close together: a minute apart, the typing
  // and the clear are separate undo steps.
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
  modal.type("before the clear");
  expect(modal.draftText()).toBe("before the clear");
  now.mockReturnValue(61_000);

  await modal.clearInAnotherWindow();

  expect(modal.draftText()).toBeNull();
  expect(modal.editorText()).toBe("");
  modal.undo();
  expect(modal.editorText()).toBe("");
  expect(modal.draftText()).toBeNull();
  modal.redo();
  expect(modal.editorText()).toBe("");
  expect(modal.draftText()).toBeNull();
  modal.type("after");
  expect(modal.draftText()).toBe("after");
});
