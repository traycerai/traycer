import "fake-indexeddb/auto";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
// Compiles the window's modules with the file, outside the first test's time.
import "@/providers/__tests__/restored-chat-test-support";
import type { RestoredChatWindow } from "@/providers/__tests__/restored-chat-test-support";
import { RESTORED_ACCOUNT } from "@/providers/__tests__/restored-window-test-support";

// The letter keeper is one per document and never starts twice, so each test
// loads the window's modules anew.
type Support =
  typeof import("@/providers/__tests__/restored-chat-test-support");
type Keys = typeof import("@/lib/composer/startup-keys");

export const APP = <div data-testid="app" />;

export let support: Support;
export let keys: Keys;
export let restored: RestoredChatWindow;

beforeEach(async () => {
  vi.resetModules();
  support = await import("@/providers/__tests__/restored-chat-test-support");
  keys = await import("@/lib/composer/startup-keys");
  restored = await support.createRestoredChatWindow();
  keys.keepStartupKeys(window);
});

afterEach(async () => {
  cleanup();
  keys.dropStartupKeys();
  await restored.close();
});

/** Presses `key` with nothing focused; answers whether it was kept. */
export function press(key: string): boolean {
  const event = new KeyboardEvent("keydown", {
    key,
    code: key,
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(event);
  return event.defaultPrevented;
}

export function lettersFor(): string | null {
  return keys.takeStartupKeys(restored.savedTile, RESTORED_ACCOUNT, undefined);
}
