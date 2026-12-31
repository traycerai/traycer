import { describe } from "vitest";
import { testLocalChatRestart } from "./local-chat-restart-support";

describe("open local chat through a host replacement", () => {
  testLocalChatRestart([
    ["legacy", "restart"],
    ["legacy", "pid"],
    ["legacy", "swap"],
    ["mux", "mux-swap"],
    ["mux", "mux-stall"],
  ]);
});
