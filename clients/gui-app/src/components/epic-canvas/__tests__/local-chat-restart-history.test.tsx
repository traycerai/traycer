import { describe } from "vitest";
import { testLocalChatRestart } from "./local-chat-restart-support";

describe("open local chat through a host replacement", () => {
  testLocalChatRestart([
    ["legacy", "scope-change"],
    ["legacy", "live-owner"],
    ["legacy", "history-owner"],
    ["legacy", "history-release"],
    ["legacy", "history-bound"],
    ["legacy", "history-unbound"],
    ["legacy", "history-proven"],
    ["legacy", "history-between"],
    ["legacy", "history-two-waits"],
    ["legacy", "history-two-waits-filtered"],
  ]);
});
