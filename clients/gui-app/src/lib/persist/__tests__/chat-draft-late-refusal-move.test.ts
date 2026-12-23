import { testLateRefusals } from "./chat-draft-late-refusal.fixture";

testLateRefusals([
  "move after lost recovery confirmation",
  "move while recovery ledger is held",
]);
