import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import {
  connectRequests,
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";

export function setupBotChannelsHooks(): void {
  beforeEach(() => {
    connectRequests.length = 0;
    signIn("user-1");
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    signOut();
  });
}
