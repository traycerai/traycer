import { describe } from "vitest";
import { testLocalChatRestart } from "./local-chat-restart-support";

describe("open local chat through a host replacement", () => {
  testLocalChatRestart([
    ["legacy", "unmount"],
    ["legacy", "signout"],
    ["legacy", "cancel"],
    ["legacy", "dropped"],
    ["legacy", "late-signout"],
  ]);
});
