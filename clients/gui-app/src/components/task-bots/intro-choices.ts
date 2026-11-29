import { useEffect, useRef, useState, type RefObject } from "react";
import { create } from "zustand";
import { plainTextPromptContent } from "@traycer-clients/shared/epic/plain-text-content";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { composerDisplayPlainText } from "@/lib/composer/composer-clipboard";

/** The composer a greeting's choices answer through. */
interface IntroComposer {
  readonly choose: (text: string) => void;
  readonly focus: () => void;
}

/** By the draft id on the Start Page, by the chat id in a chat. */
const introComposers = new Map<string, IntroComposer>();

/** The message box's prompt once "Something else" is chosen. */
const SOMETHING_ELSE_PROMPT = "Describe what you want done";

/** The composers, by key, whose greeting has "Something else" chosen. */
const useSomethingElseStore = create<{
  readonly keys: ReadonlySet<string>;
}>()(() => ({ keys: new Set() }));

function setSomethingElse(key: string, chosen: boolean): void {
  const keys = useSomethingElseStore.getState().keys;
  if (keys.has(key) === chosen) return;
  const next = new Set(keys);
  if (chosen) next.add(key);
  else next.delete(key);
  useSomethingElseStore.setState({ keys: next });
}

/** Send `text` as the first message through the composer registered under `key`. */
export function chooseIntroChoice(key: string, text: string): void {
  setSomethingElse(key, false);
  introComposers.get(key)?.choose(text);
}

/** Put the caret in the composer registered under `key`. */
export function focusIntroComposer(key: string): void {
  introComposers.get(key)?.focus();
}

/**
 * The greeting's "Something else": the row stays chosen, the composer under
 * `key` asks the person to describe the work, and the caret goes there.
 */
export function chooseSomethingElse(key: string): void {
  setSomethingElse(key, true);
  focusIntroComposer(key);
}

/** The greeting under `key` is gone: its "Something else" is no longer chosen. */
export function clearSomethingElse(key: string): void {
  setSomethingElse(key, false);
}

export function useSomethingElseChosen(key: string): boolean {
  return useSomethingElseStore((state) => state.keys.has(key));
}

/**
 * What a composer's send checks beyond its `canSubmit`, read when a choice
 * would be sent and watched only while one waits on it.
 */
export interface IntroSendGate {
  readonly open: () => boolean;
  readonly subscribe: (onChange: () => void) => () => void;
}

/**
 * Lets a greeting's choices answer through this composer. In an empty
 * composer a choice is put in and sent as the first message, through the
 * composer's own submit, once the composer can send it: `canSubmit` and, when
 * given, `sendGate` both open. Typing anything else first drops the choice.
 * A composer already holding text or files keeps them: the choice is added at
 * the caret and waits for the person's Send.
 *
 * Returns the prompt the composer shows while the greeting has "Something
 * else" chosen, or `null` for its own.
 */
export function useIntroChoiceSubmit(input: {
  readonly key: string | null;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly canSubmit: boolean;
  /** `null` when `canSubmit` already covers everything its send checks. */
  readonly sendGate: IntroSendGate | null;
  /** The composer's own send. What it returns is not read. */
  readonly submit: () => unknown;
}): string | null {
  const { key, editorRef, canSubmit, sendGate, submit } = input;
  const somethingElse = useSomethingElseStore(
    (state) => key !== null && state.keys.has(key),
  );
  const pendingRef = useRef<string | null>(null);
  const [requested, setRequested] = useState(0);
  useEffect(() => {
    if (key === null) return undefined;
    const composer: IntroComposer = {
      choose: (text) => {
        const editor = editorRef.current;
        if (editor === null || !editor.isReady()) return;
        if (!editor.isEmpty()) {
          editor.insertDictatedText(text);
          return;
        }
        editor.setContent(plainTextPromptContent(text), null);
        pendingRef.current = text;
        setRequested((count) => count + 1);
      },
      focus: () => {
        editorRef.current?.focusAtEnd("reveal-caret");
      },
    };
    introComposers.set(key, composer);
    return () => {
      if (introComposers.get(key) === composer) introComposers.delete(key);
    };
  }, [editorRef, key]);
  useEffect(() => {
    const chosen = pendingRef.current;
    if (chosen === null || requested === 0) return undefined;
    const editor = editorRef.current;
    if (editor === null) return undefined;
    if (composerDisplayPlainText(editor.getJSON()).trim() !== chosen) {
      pendingRef.current = null;
      return undefined;
    }
    if (!canSubmit) return undefined;
    if (sendGate !== null && !sendGate.open()) {
      return sendGate.subscribe(() => {
        if (sendGate.open()) setRequested((count) => count + 1);
      });
    }
    pendingRef.current = null;
    submit();
    return undefined;
  }, [canSubmit, editorRef, requested, sendGate, submit]);
  return somethingElse ? SOMETHING_ELSE_PROMPT : null;
}
