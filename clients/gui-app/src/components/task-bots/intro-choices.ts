import { useEffect, useRef, useState, type RefObject } from "react";
import { create } from "zustand";
import { plainTextPromptContent } from "@traycer-clients/shared/epic/plain-text-content";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { composerDisplayPlainText } from "@/lib/composer/composer-clipboard";

/**
 * The composer a greeting's choices answer through. Each answers whether its
 * editor took the request: `false` until the editor is ready.
 */
interface IntroComposer {
  readonly choose: (text: string) => boolean;
  readonly focus: () => boolean;
}

/** By the draft id on the Start Page, by the chat id in a chat. */
const introComposers = new Map<string, IntroComposer>();

/**
 * What a greeting chose before its composer could take it, by key: a choice
 * to send, or "Something else" to put the caret in the composer. A greeting
 * drawn before its chat's composer mounts holds one until the composer's
 * editor is ready.
 */
type HeldChoice =
  | { readonly kind: "choice"; readonly text: string }
  | { readonly kind: "something-else" };

const heldChoices = new Map<string, HeldChoice>();

/** Whether editor readiness needs to retry a greeting action. */
export function hasHeldIntroChoice(key: string | null): boolean {
  return key !== null && heldChoices.has(key);
}

/** How many greetings under each key are on screen. */
const shownGreetings = new Map<string, number>();

/** The message box's prompt once "Something else" is chosen. */
const SOMETHING_ELSE_PROMPT = "Describe what you want done";

/** How long a chosen first message waits for its bot's name before it is sent without it. */
const NAMING_WAIT_MS = 5_000;

/** The composers, by key, whose greeting has "Something else" chosen. */
const useSomethingElseStore = create<{
  readonly keys: ReadonlySet<string>;
}>()(() => ({ keys: new Set() }));

/** The composers, by key, whose chosen first message waits for its bot's name. */
const useNamingStore = create<{
  readonly keys: ReadonlySet<string>;
}>()(() => ({ keys: new Set() }));

/** `keys` with `key` in or out, or `null` when it already is. */
function toggledKeys(
  keys: ReadonlySet<string>,
  key: string,
  member: boolean,
): ReadonlySet<string> | null {
  if (keys.has(key) === member) return null;
  const next = new Set(keys);
  if (member) next.add(key);
  else next.delete(key);
  return next;
}

function setSomethingElse(key: string, chosen: boolean): void {
  const next = toggledKeys(useSomethingElseStore.getState().keys, key, chosen);
  if (next !== null) useSomethingElseStore.setState({ keys: next });
}

function setNaming(key: string, naming: boolean): void {
  const next = toggledKeys(useNamingStore.getState().keys, key, naming);
  if (next !== null) useNamingStore.setState({ keys: next });
}

/**
 * Send `text` as the first message through the composer registered under
 * `key`, or once it can take it.
 */
export function chooseIntroChoice(key: string, text: string): void {
  setSomethingElse(key, false);
  heldChoices.delete(key);
  const composer = introComposers.get(key);
  if (composer === undefined || !composer.choose(text)) {
    heldChoices.set(key, { kind: "choice", text });
  }
}

/**
 * Put `text` in the box of the composer registered under `key` at once, and
 * send it as the first message once `named` settles, or after
 * `NAMING_WAIT_MS` should it not: the name is the bot's, the message is the
 * person's. Resolves once the message stops waiting for the name.
 */
export function chooseIntroChoiceOnceNamed(
  key: string,
  text: string,
  named: Promise<void>,
): Promise<void> {
  setNaming(key, true);
  chooseIntroChoice(key, text);
  return new Promise((resolve) => {
    let timer = 0;
    const release = (): void => {
      window.clearTimeout(timer);
      setNaming(key, false);
      resolve();
    };
    timer = window.setTimeout(release, NAMING_WAIT_MS);
    void named.finally(release);
  });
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
  heldChoices.delete(key);
  const composer = introComposers.get(key);
  if (composer === undefined || !composer.focus()) {
    heldChoices.set(key, { kind: "something-else" });
  }
}

/**
 * Marks a greeting under `key` as on screen. Once none is, its "Something
 * else" is no longer chosen and what it held is dropped. That is decided
 * after the commit that removed the last one, so a greeting drawn again
 * elsewhere in the same commit keeps both.
 */
export function useIntroGreetingShown(key: string): void {
  useEffect(() => {
    shownGreetings.set(key, (shownGreetings.get(key) ?? 0) + 1);
    return () => {
      const left = (shownGreetings.get(key) ?? 1) - 1;
      if (left > 0) {
        shownGreetings.set(key, left);
        return;
      }
      shownGreetings.delete(key);
      queueMicrotask(() => {
        if (shownGreetings.has(key)) return;
        setSomethingElse(key, false);
        heldChoices.delete(key);
      });
    };
  }, [key]);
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
 * given, `sendGate` both open, and a new bot's name has arrived or stopped
 * being waited for. Typing anything else first drops the choice. A composer
 * holding only that choice, or only the choice it waits to send, holds the
 * new one alone instead. A composer holding anything else keeps it: the
 * choice is added at the caret and waits for the person's Send. What the
 * greeting chose before this composer's editor was ready is taken once it is.
 *
 * Returns the prompt the composer shows while the greeting has "Something
 * else" chosen, or `null` for its own.
 */
export function useIntroChoiceSubmit(input: {
  readonly key: string | null;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly canSubmit: boolean;
  /** Changes each time the composer's editor becomes ready. */
  readonly editorReadyTick: number;
  /** `null` when `canSubmit` already covers everything its send checks. */
  readonly sendGate: IntroSendGate | null;
  /** The composer's own send. What it returns is not read. */
  readonly submit: () => unknown;
}): string | null {
  const { key, editorRef, canSubmit, editorReadyTick, sendGate, submit } =
    input;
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
        if (editor === null || !editor.isReady()) return false;
        const boxText = composerDisplayPlainText(editor.getJSON()).trim();
        // A box holding only this choice, or only the choice it waits to
        // send, holds it again rather than twice.
        if (
          !editor.isEmpty() &&
          boxText !== text &&
          boxText !== pendingRef.current
        ) {
          editor.insertDictatedText(text);
          return true;
        }
        if (boxText !== text) {
          editor.setContent(plainTextPromptContent(text), null);
        }
        pendingRef.current = text;
        setRequested((count) => count + 1);
        return true;
      },
      focus: () => {
        const editor = editorRef.current;
        if (editor === null || !editor.isReady()) return false;
        editor.focusAtEnd("reveal-caret");
        return true;
      },
    };
    introComposers.set(key, composer);
    return () => {
      if (introComposers.get(key) === composer) introComposers.delete(key);
    };
  }, [editorRef, key]);
  useEffect(() => {
    if (key === null) return;
    const held = heldChoices.get(key);
    const composer = introComposers.get(key);
    if (held === undefined || composer === undefined) return;
    const taken =
      held.kind === "choice" ? composer.choose(held.text) : composer.focus();
    if (taken) heldChoices.delete(key);
  }, [editorReadyTick, key]);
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
    if (key !== null && useNamingStore.getState().keys.has(key)) {
      return useNamingStore.subscribe((state) => {
        if (!state.keys.has(key)) setRequested((count) => count + 1);
      });
    }
    if (sendGate !== null && !sendGate.open()) {
      return sendGate.subscribe(() => {
        if (sendGate.open()) setRequested((count) => count + 1);
      });
    }
    pendingRef.current = null;
    submit();
    return undefined;
  }, [canSubmit, editorRef, key, requested, sendGate, submit]);
  return somethingElse ? SOMETHING_ELSE_PROMPT : null;
}
