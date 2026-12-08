import { testLateRefusals } from "./chat-draft-late-refusal.fixture";

testLateRefusals([
  "empty slot",
  "occupied slot",
  "late ledger",
  "clear",
  "local clear",
  "unread on close",
]);
