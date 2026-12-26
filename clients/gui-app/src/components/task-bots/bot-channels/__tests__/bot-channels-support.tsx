import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import {
  connectRequests,
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { resetDiscordPage } from "./discord-page-mock";
import { resetSlackPage } from "./slack-page-mock";

export function setupBotChannelsHooks(): void {
  beforeEach(() => {
    connectRequests.length = 0;
    resetSlackPage();
    resetDiscordPage();
    signIn("user-1");
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    signOut();
  });
}
