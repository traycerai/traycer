import { describe } from "vitest";
import { testLocalChatRestart } from "./local-chat-restart-support";

describe("open local chat through a host replacement", () => {
  testLocalChatRestart([
    ["legacy", "stalled-quiet"],
    ["legacy", "twin-quiet"],
    ["legacy", "window-quiet"],
    ["legacy", "pid-hook"],
  ]);
});
