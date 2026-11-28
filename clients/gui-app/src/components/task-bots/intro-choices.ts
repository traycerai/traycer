import { useEffect, useRef, useState, type RefObject } from "react";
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

/** Send `text` as the first message through the composer registered under `key`. */
export function chooseIntroChoice(key: string, text: string): void {
  introComposers.get(key)?.choose(text);
}

/** Put the caret in the composer registered under `key`. */
export function focusIntroComposer(key: string): void {
  introComposers.get(key)?.focus();
}

/**
 * Lets a greeting's choices answer through this composer. In an empty
 * composer a choice is put in and sent as the first message, through the
 * composer's own submit, once the composer can send it; typing anything else
 * first drops the choice. A composer already holding text or files keeps
 * them: the choice is added at the caret and waits for the person's Send.
 */
export function useIntroChoiceSubmit(input: {
  readonly key: string | null;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly canSubmit: boolean;
  /** The composer's own send. What it returns is not read. */
  readonly submit: () => unknown;
}): void {
  const { key, editorRef, canSubmit, submit } = input;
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
    if (chosen === null || requested === 0) return;
    const editor = editorRef.current;
    if (editor === null) return;
    if (composerDisplayPlainText(editor.getJSON()).trim() !== chosen) {
      pendingRef.current = null;
      return;
    }
    if (!canSubmit) return;
    pendingRef.current = null;
    submit();
  }, [canSubmit, editorRef, requested, submit]);
}
