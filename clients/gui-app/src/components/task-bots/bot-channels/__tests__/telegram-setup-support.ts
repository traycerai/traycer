import { cleanup, screen } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, vi } from "vitest";
import {
  opsOf,
  signIn,
  signOut,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { setMobileApp } from "@/lib/mobile-app";

export const SCAN = "Scan to create your Telegram bot";

beforeEach(() => signIn("user-1"));

afterEach(() => {
  cleanup();
  signOut();
  setMobileApp(false);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

export function button(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

export function claims(server: Server) {
  return opsOf(server, "telegram.claim").map((claim) => claim.write);
}

/** Presses Telegram and waits for the code. */
export async function pressTelegram(user: UserEvent) {
  await user.click(await screen.findByRole("button", { name: "Telegram" }));
  await screen.findByRole("img", { name: SCAN });
}
