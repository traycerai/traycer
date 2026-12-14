import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import {
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";

export function setupBotChannelsHooks(): void {
  beforeEach(() => {
    signIn("user-1");
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    signOut();
  });
}
