import { describe } from "vitest";
import { testLocalChatRestart } from "./local-chat-restart-support";

describe("open local chat through a host replacement", () => {
  testLocalChatRestart([
    ["mux", "idle-quiet"],
    ["mux", "idle-url"],
    ["mux", "idle-exhausted"],
    ["legacy", "missing"],
    ["legacy", "booting"],
  ]);
});
