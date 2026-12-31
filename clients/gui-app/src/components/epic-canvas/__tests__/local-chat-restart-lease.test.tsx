import { describe } from "vitest";
import { testLocalChatRestart } from "./local-chat-restart-support";

describe("open local chat through a host replacement", () => {
  testLocalChatRestart([
    ["legacy", "reenter"],
    ["legacy", "reenter-clear"],
    ["legacy", "reenter-throw"],
    ["legacy", "healthy"],
    ["legacy", "early-clear"],
    ["legacy", "flap"],
    ["legacy", "identity"],
    ["legacy", "moved"],
    ["legacy", "dispose"],
  ]);
});
