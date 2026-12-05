import { registerResumedOpenings } from "./mirrored-draft-delivery.fixture";

registerResumedOpenings([
  ["modal", "signed-in", "on time"],
  ["side chat", "signed-in", "on time"],
  ["modal", "unverified", "on time"],
  ["modal", "signed-in", "after a slow reply"],
  ["side chat", "signed-in", "after a transport timeout"],
] as const);
