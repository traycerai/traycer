import { describe } from "vitest";
import { testLocalChatRestart } from "./local-chat-restart-support";

describe("open local chat through a host replacement", () => {
  testLocalChatRestart([
    ["legacy", "stalled"],
    ["legacy", "twin"],
    ["legacy", "window"],
    ["mux", "idle"],
  ]);
});
