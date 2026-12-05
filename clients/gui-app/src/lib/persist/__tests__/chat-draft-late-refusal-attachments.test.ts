import { testLateRefusals } from "./chat-draft-late-refusal.fixture";

testLateRefusals([
  "sidecar",
  "recover image",
  "recover image after edit",
  "recover image with pending edit",
  "recover image with coalesced edit",
]);
