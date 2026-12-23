import { testLateRefusals } from "./chat-draft-late-refusal.fixture";

testLateRefusals([
  "send after lost recovery confirmation",
  "send while recovery ledger is held",
  "clear with unwritten recovery confirmation",
]);
