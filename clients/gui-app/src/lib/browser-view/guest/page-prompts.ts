import { useSyncExternalStore } from "react";
import type {
  BrowserViewBridge,
  BrowserViewPagePrompt,
  BrowserViewPagePromptAnswer,
  BrowserViewPagePromptChange,
} from "@traycer-clients/shared/platform/browser-view";

/** Open prompts by guest registration, oldest first. */
const prompts = new Map<string, readonly BrowserViewPagePrompt[]>();
const listeners = new Set<() => void>();
let bridge: BrowserViewBridge | null = null;

/** Follows main's page prompts until the returned disposer runs. */
export function startPagePrompts(next: BrowserViewBridge): () => void {
  bridge = next;
  const subscription = next.onPagePromptChange(handleChange);
  return () => {
    subscription.dispose();
    if (bridge === next) bridge = null;
    prompts.clear();
    notify();
  };
}

/** The prompt a guest's page waits on, the oldest of several. */
export function usePagePrompt(
  registrationId: string,
): BrowserViewPagePrompt | null {
  return useSyncExternalStore(
    subscribe,
    () => prompts.get(registrationId)?.[0] ?? null,
  );
}

export function answerPagePrompt(answer: BrowserViewPagePromptAnswer): void {
  void bridge?.answerPagePrompt(answer).catch(() => undefined);
}

function handleChange(change: BrowserViewPagePromptChange): void {
  const { registrationId, promptId } = change;
  const open = prompts.get(registrationId) ?? [];
  const others = open.filter((prompt) => prompt.promptId !== promptId);
  const next =
    change.kind === "closed"
      ? others
      : [
          ...others,
          {
            promptId,
            message: change.message,
            defaultValue: change.defaultValue,
          },
        ];
  if (next.length === 0) prompts.delete(registrationId);
  else prompts.set(registrationId, next);
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(): void {
  for (const listener of listeners) listener();
}
