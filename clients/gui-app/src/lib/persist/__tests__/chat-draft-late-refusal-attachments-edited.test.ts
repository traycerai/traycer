import { testLateRefusals } from "./chat-draft-late-refusal.fixture";

testLateRefusals([
  "recover image after edit",
  "recover image with pending edit",
  "recover image with coalesced edit",
]);
