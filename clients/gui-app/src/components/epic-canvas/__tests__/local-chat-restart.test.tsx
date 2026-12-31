import { describe } from "vitest";
import { testLocalChatRestart } from "./local-chat-restart-support";

describe("open local chat through a host replacement", () => {
  testLocalChatRestart([
    ["mux", "retained"],
    ["legacy", "retained"],
    ["mux", "concurrent"],
  ]);
});
