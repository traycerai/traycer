import { describe } from "vitest";
import { testLocalChatRestart } from "./local-chat-restart-support";

describe("open local chat through a host replacement", () => {
  testLocalChatRestart([
    ["legacy", "mismatch"],
    ["legacy", "store"],
    ["legacy", "throw"],
    ["legacy", "scan"],
  ]);
});
