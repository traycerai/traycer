import { testLateRefusals } from "./chat-draft-late-refusal.fixture";

testLateRefusals([
  "sibling paid",
  "sibling paid before notice",
  "sibling pays during projection",
  "account changes during projection",
  "clear during projection",
  "claim write fails",
]);
