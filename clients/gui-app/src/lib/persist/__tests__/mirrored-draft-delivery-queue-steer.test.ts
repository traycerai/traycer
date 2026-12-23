import { registerResumedQueueEdits } from "./mirrored-draft-delivery.fixture";

registerResumedQueueEdits([
  ["steer", "previous prompt"],
  ["steer", "removed item"],
  ["steer", "edited prompt"],
  ["steer", "removed item in a windowed transcript"],
  ["steer", "previous prompt in a windowed transcript"],
] as const);
