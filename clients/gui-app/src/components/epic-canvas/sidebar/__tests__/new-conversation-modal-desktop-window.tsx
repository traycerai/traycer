import type { ComponentType } from "react";
import { Selection } from "@tiptap/pm/state";
import { editorOf } from "@/__tests__/tiptap-editor-of";
import { expect, onTestFinished } from "vitest";
import type { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  launchDesktopDraftWindow,
  launchDesktopDraftWindowAttachingLate,
} from "@/lib/persist/__tests__/desktop-draft-window";
import { testState } from "./new-conversation-modal-test-mocks";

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
    | {
        readonly install: () => Promise<void>;
        readonly windowId?: string;
      },
  setCleanup: (cleanup: () => void) => void,
) {
  let attachLate: (key: string) => Promise<void> = async () => {};
  const windowId =
    typeof mountAt === "object" ? (mountAt.windowId ?? "w2") : "w2";
  if (mountAt !== "before-preferences-attach") {
    await launchDesktopDraftWindow(clearing, windowId, null);
    if (typeof mountAt === "object") await mountAt.install();
  } else {
    ({ attach: attachLate } = await launchDesktopDraftWindowAttachingLate(
      clearing,
      windowId,
      () => undefined,
    ));
  }
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  if (useAuthStore.getState().contextMetadata === null) {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "tester" },
      profile: {
        userId: "user-1",
        userName: "tester",
        email: "tester@example.test",
      },
    });
  }
  const React = await import("react");
  const rtl = await import("@testing-library/react");
  const { QueryClient, QueryClientProvider } =
    await import("@tanstack/react-query");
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
  const box =
    await import("@/components/chat/composer/__tests__/composer-editor-dom-support");

  const Modal: ComponentType = () => {
    const [transient] = React.useState(() => ({
      pickerStore: createComposerPickerStore(),
    }));
    const dismissPickerRef = React.useRef<(() => boolean) | null>(null);
    const [queryClient] = React.useState(() => new QueryClient());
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
  const previousInputs = new Set(
    document.querySelectorAll<HTMLElement>("[contenteditable=true]"),
  );
  const ready = Promise.withResolvers<void>();
  testState.editorReady = ready.resolve;
  const clearReady = (): void => {
    if (testState.editorReady === ready.resolve) testState.editorReady = null;
  };
  onTestFinished(clearReady);
  const { unmount } = rtl.render(<Modal />);
  setCleanup(unmount);
  await ready.promise;
  clearReady();
  expect(testState.editorRef?.current?.isReady()).toBe(true);
  const editorRef = testState.editorRef;
  const input = () => {
    const found = [
      ...document.querySelectorAll<HTMLElement>("[contenteditable=true]"),
    ].find((element) => !previousInputs.has(element));
    if (found === undefined) throw new Error("the modal editor is unavailable");
    return found;
  };
  return {
    unmount,
    act: rtl.act,
    submit: () =>
      rtl.act(() =>
        Promise.resolve(
          editorRef === null ? undefined : testState.submits.get(editorRef)?.(),
        ),
      ),
    type: (text: string) => box.typeInto(input(), text),
    typeAuthor: (text: string) => {
      const { view } = editorOf(input());
      rtl.act(() => {
        // jsdom has no contenteditable default insert. Give ProseMirror the
        // text and the default transaction the browser input would provide.
        const position = Selection.atEnd(view.state.doc).to;
        const insert = () => view.state.tr.insertText(text, position);
        const handled = view.someProp("handleTextInput", (handler) =>
          handler(view, position, position, text, insert),
        );
        if (!handled) view.dispatch(insert());
      });
    },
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
      const handle = editorRef?.current ?? null;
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
      attachLate(persistKey(STORE_KEYS.newConversationDraft)),
    clearInAnotherWindow: () =>
      rtl.act(async () => {
        await clearing.service.clear({ requestId: "clear" });
      }),
  };
}
