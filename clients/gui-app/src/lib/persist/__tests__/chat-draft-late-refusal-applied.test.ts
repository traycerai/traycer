import { testLateRefusals } from "./chat-draft-late-refusal.fixture";

testLateRefusals([
  "edit applied recovery",
  "delete applied recovery",
  "edit applied recovery while ledger is held",
  "delete applied recovery while ledger is held",
]);
