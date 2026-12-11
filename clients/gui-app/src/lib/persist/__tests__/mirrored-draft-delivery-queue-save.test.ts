import { registerResumedQueueEdits } from "./mirrored-draft-delivery.fixture";

registerResumedQueueEdits([
  ["save", "previous prompt"],
  ["save", "previous prompt before the deadline"],
  ["save", "a differing transcript message"],
  ["save", "removed item that originally had an inline image"],
  ["save", "same text after a settings-only edit"],
  ["save", "same text in a different queue item"],
  ["save", "removed item"],
  ["save", "edited prompt"],
] as const);
