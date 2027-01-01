import { describe } from "vitest";
import { testLocalChatRestart } from "./local-chat-restart-support";

describe("open local chat through a host replacement", () => {
  testLocalChatRestart([
    ["legacy", "log-toggle"],
    ["legacy", "sleep"],
    ["legacy", "no-work"],
    ["legacy", "same-turn"],
    ["legacy", "throwing-write"],
    ["legacy", "slow"],
    ["legacy", "untagged"],
    ["legacy", "delayed"],
    ["legacy", "warm"],
  ]);
});
