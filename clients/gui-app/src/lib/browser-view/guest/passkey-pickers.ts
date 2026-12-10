import { useSyncExternalStore } from "react";
import type {
  BrowserViewBridge,
  BrowserViewPasskeyPicker,
  BrowserViewPasskeyPickerAnswer,
  BrowserViewPasskeyPickerChange,
} from "@traycer-clients/shared/platform/browser-view";

/** Open pickers by guest registration, oldest first. */
const pickers = new Map<string, readonly BrowserViewPasskeyPicker[]>();
const listeners = new Set<() => void>();
let bridge: BrowserViewBridge | null = null;

/** Follows main's passkey pickers until the returned disposer runs. */
export function startPasskeyPickers(next: BrowserViewBridge): () => void {
  bridge = next;
  const subscription = next.onPasskeyPickerChange(handleChange);
  return () => {
    subscription.dispose();
    if (bridge === next) bridge = null;
    pickers.clear();
    notify();
  };
}

/** The picker a guest's page waits on, the oldest of several. */
export function usePasskeyPicker(
  registrationId: string,
): BrowserViewPasskeyPicker | null {
  return useSyncExternalStore(
    subscribe,
    () => pickers.get(registrationId)?.[0] ?? null,
  );
}

export function answerPasskeyPicker(
  answer: BrowserViewPasskeyPickerAnswer,
): void {
  void bridge?.answerPasskeyPicker(answer).catch(() => undefined);
}

function handleChange(change: BrowserViewPasskeyPickerChange): void {
  const { registrationId, pickerId } = change;
  const open = pickers.get(registrationId) ?? [];
  const others = open.filter((picker) => picker.pickerId !== pickerId);
  const next =
    change.kind === "closed"
      ? others
      : [
          ...others,
          {
            pickerId,
            relyingPartyId: change.relyingPartyId,
            accounts: change.accounts,
          },
        ];
  if (next.length === 0) pickers.delete(registrationId);
  else pickers.set(registrationId, next);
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
