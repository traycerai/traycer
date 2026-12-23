import { registerResumedOpenings } from "./mirrored-draft-delivery.fixture";

registerResumedOpenings([
  ["modal", "signed-in", "when a listed chat has no first message"],
  ["modal", "signed-in", "after an unavailable return"],
  ["modal", "signed-in", "without a dialable host"],
  ["modal", "signed-in", "with a dialable sibling"],
  ["modal", "signed-in", "with a newer sibling edit"],
] as const);
