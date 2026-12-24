import { useCallback, useRef, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import {
  installComposerWebLocks,
  removeComposerWebLocks,
  type ComposerWebLocks,
} from "@/stores/composer/__tests__/composer-web-locks-fixture";

const KEY = "draft-intro-choice-submit";
const DRAFT = { epicId: "task-intro-choice-submit", chatId: KEY } as const;
const HOST_ID = "host-intro-choice-submit";
const CHOICE = "Review the latest changes";
const MODEL = "claude-sonnet";

interface Modules {
  readonly chooseIntroChoice: typeof import("../intro-choices").chooseIntroChoice;
  readonly useIntroChoiceSubmit: typeof import("../intro-choices").useIntroChoiceSubmit;
  readonly ComposerPromptEditor: typeof import("@/components/chat/composer/composer-prompt-editor").ComposerPromptEditor;
  readonly useChatComposerDraft: typeof import("@/components/chat/composer/use-chat-composer-draft").useChatComposerDraft;
  readonly createComposerPickerStore: typeof import("@/components/chat/composer/picker/composer-picker-store").createComposerPickerStore;
  readonly createComposerToolbarStore: typeof import("@/stores/composer/composer-toolbar-store").createComposerToolbarStore;
  readonly useComposerDraftStore: typeof import("@/stores/composer/composer-draft-store").useComposerDraftStore;
  readonly composerDisplayPlainText: typeof import("@/lib/composer/composer-clipboard").composerDisplayPlainText;
  readonly composerModelUnresolved: typeof import("@/lib/chats/composer-send-gates").composerModelUnresolved;
}

/** Every module of the choices and their composer, evaluated fresh: a reload. */
async function loadModules(): Promise<Modules> {
  vi.resetModules();
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
    profile: {
      userId: "user-1",
      userName: "user-1",
      email: "user-1@example.test",
    },
  });
  const [
    choices,
    editor,
    draft,
    picker,
    toolbar,
    draftStore,
    clipboard,
    gates,
  ] = await Promise.all([
    import("../intro-choices"),
    import("@/components/chat/composer/composer-prompt-editor"),
    import("@/components/chat/composer/use-chat-composer-draft"),
    import("@/components/chat/composer/picker/composer-picker-store"),
    import("@/stores/composer/composer-toolbar-store"),
    import("@/stores/composer/composer-draft-store"),
    import("@/lib/composer/composer-clipboard"),
    import("@/lib/chats/composer-send-gates"),
  ]);
  await locks.idle();
  return {
    chooseIntroChoice: choices.chooseIntroChoice,
    useIntroChoiceSubmit: choices.useIntroChoiceSubmit,
    ComposerPromptEditor: editor.ComposerPromptEditor,
    useChatComposerDraft: draft.useChatComposerDraft,
    createComposerPickerStore: picker.createComposerPickerStore,
    createComposerToolbarStore: toolbar.createComposerToolbarStore,
    useComposerDraftStore: draftStore.useComposerDraftStore,
    composerDisplayPlainText: clipboard.composerDisplayPlainText,
    composerModelUnresolved: gates.composerModelUnresolved,
  };
}

interface Composer {
  /** What the message box shows. */
  readonly box: () => string;
  /** Every text the message box has shown, in order. */
  readonly boxHistory: () => readonly string[];
  /** The messages the box submitted, in order. */
  readonly sent: () => readonly string[];
  /** A greeting's choice is chosen: the landing composer's `chooseIntroChoice`. */
  readonly choose: () => Promise<void>;
  /** The model catalog arrives, so the box may send. */
  readonly resolveModel: () => Promise<void>;
  readonly emptyBox: () => Promise<void>;
  readonly typeInBox: (text: string) => Promise<void>;
  readonly pressSend: () => Promise<void>;
  readonly unmount: () => void;
}

async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function passTime(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function countOf(text: string, part: string): number {
  return text.split(part).length - 1;
}

async function mountComposer(
  modules: Modules,
  modelResolved: boolean,
): Promise<Composer> {
  const toolbarStore = modules.createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "intro-choice-submit-test",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: {
        harnessId: "claude",
        modelSlug: modelResolved ? MODEL : "",
        profileId: null,
      },
      reasoning: "medium",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: HOST_ID,
  });
  const pickerStore = modules.createComposerPickerStore();
  const editorRef: { current: ComposerPromptEditorHandle | null } = {
    current: null,
  };
  const sent: string[] = [];
  const boxHistory: string[] = [];

  function MessageBox(): ReactNode {
    const [editorReadyTick, setEditorReadyTick] = useState(0);
    const draft = modules.useChatComposerDraft({
      address: DRAFT,
      followsStoredDraft: true,
      hostId: HOST_ID,
      editorRef,
      editorReadyTick,
      chatTitle: null,
      epicTitle: null,
    });
    const canSubmit = draft.draftHasText;
    const submit = useCallback((): void => {
      const editor = editorRef.current;
      if (editor === null || !editor.isReady()) return;
      if (
        modules.composerModelUnresolved(
          toolbarStore.getState().selection.modelSlug,
        )
      ) {
        return;
      }
      const text = modules.composerDisplayPlainText(editor.getJSON()).trim();
      if (text === "") return;
      sent.push(text);
      modules.useComposerDraftStore.getState().clearDraft(DRAFT);
      editor.clear();
    }, []);
    const sendGate = useRef({
      open: () =>
        !modules.composerModelUnresolved(
          toolbarStore.getState().selection.modelSlug,
        ),
      subscribe: (onChange: () => void) => toolbarStore.subscribe(onChange),
    });
    const placeholder = modules.useIntroChoiceSubmit({
      key: KEY,
      editorRef,
      canSubmit,
      editorReadyTick,
      sendGate: sendGate.current,
      submit,
    });
    return (
      <div>
        <modules.ComposerPromptEditor
          ref={(instance) => {
            editorRef.current = instance;
          }}
          initialContent={draft.initialContent}
          initialSelection={draft.initialSelection}
          pickerStore={pickerStore}
          placeholder={placeholder ?? "Message the bot"}
          editorClassName={undefined}
          isActive={false}
          disabled={false}
          slashProviderId="claude"
          hasPastedImageBytes={null}
          ingestPastedComposerImages={null}
          stabilizeImageAttachmentCaret={false}
          onDocumentChange={draft.handleDocumentChange}
          onSelectionChange={draft.handleSelectionChange}
          onSubmit={submit}
          onPaste={() => undefined}
          onDragOver={() => undefined}
          onDrop={() => undefined}
          onKeyDown={undefined}
          onFocus={() => undefined}
          onBlur={() => undefined}
          onEditorReady={() => {
            setEditorReadyTick((tick) => tick + 1);
          }}
        />
        <button type="button" disabled={!canSubmit} onClick={submit}>
          Send
        </button>
      </div>
    );
  }

  const unsubscribeHistory = modules.useComposerDraftStore.subscribe(
    (state) => {
      const draft = state.drafts[KEY];
      if (draft === undefined) return;
      const text = modules.composerDisplayPlainText(draft.content).trim();
      if (boxHistory.at(-1) !== text) boxHistory.push(text);
    },
  );

  const rendered = render(<MessageBox />);
  await settle();
  await settle();

  const readEditor = (): ComposerPromptEditorHandle => {
    if (editorRef.current === null) throw new Error("the box never mounted");
    return editorRef.current;
  };
  return {
    box: () => modules.composerDisplayPlainText(readEditor().getJSON()).trim(),
    boxHistory: () => boxHistory,
    sent: () => sent,
    choose: async () => {
      await act(async () => {
        modules.chooseIntroChoice(KEY, CHOICE);
        await vi.advanceTimersByTimeAsync(0);
      });
    },
    resolveModel: async () => {
      act(() => {
        toolbarStore.getState().setSelection({
          harnessId: "claude",
          modelSlug: MODEL,
          profileId: null,
        });
      });
      await settle();
    },
    emptyBox: async () => {
      act(() => {
        readEditor().clear();
      });
      await settle();
    },
    typeInBox: async (text) => {
      act(() => {
        readEditor().insertDictatedText(text);
      });
      await settle();
    },
    pressSend: async () => {
      await act(async () => {
        rendered.getByRole("button", { name: "Send" }).click();
        await vi.advanceTimersByTimeAsync(0);
      });
    },
    unmount: () => {
      unsubscribeHistory();
      rendered.unmount();
    },
  };
}

let locks: ComposerWebLocks;

beforeEach(() => {
  localStorage.clear();
  locks = installComposerWebLocks();
  vi.useFakeTimers();
});

afterEach(async () => {
  cleanup();
  await locks.idle();
  removeComposerWebLocks();
  vi.useRealTimers();
});

describe("a landing greeting's choice sent through the composer", () => {
  it("a second choice while the first is held leaves it in the box once, and it is sent once when the box can send", async () => {
    const composer = await mountComposer(await loadModules(), false);

    await composer.choose();
    expect(composer.box()).toBe(CHOICE);
    expect(composer.sent()).toEqual([]);

    await composer.choose();
    expect(composer.box()).toBe(CHOICE);

    await composer.resolveModel();
    await passTime(10_000);
    expect(composer.sent()).toEqual([CHOICE]);
    composer.unmount();
  });

  it("a choice is not sent once the person emptied the box and wrote their own message", async () => {
    const composer = await mountComposer(await loadModules(), false);

    await composer.choose();
    await composer.emptyBox();
    await composer.typeInBox("mine");
    expect(composer.box()).toBe("mine");

    await composer.resolveModel();
    await composer.pressSend();
    await passTime(10_000);

    expect(composer.sent()).toEqual(["mine"]);
    composer.unmount();
  });

  it("a reload while a choice is held leaves it in the box, unsent, and choosing it again sends it once", async () => {
    const before = await mountComposer(await loadModules(), false);
    await before.choose();
    expect(before.sent()).toEqual([]);
    before.unmount();
    cleanup();
    await locks.idle();

    const composer = await mountComposer(await loadModules(), true);
    expect(composer.box()).toBe(CHOICE);
    expect(composer.sent()).toEqual([]);

    await composer.choose();
    await passTime(10_000);

    expect(composer.sent()).toEqual([CHOICE]);
    expect(
      composer.boxHistory().filter((text) => countOf(text, CHOICE) > 1),
    ).toEqual([]);
    composer.unmount();
  });
});
