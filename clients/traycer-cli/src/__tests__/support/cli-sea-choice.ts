import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const choice: unknown = require("../../../scripts/cli-sea-choice.cjs");

function isChoice(
  value: unknown,
): value is { startsSupervisor: (args: readonly string[]) => boolean } {
  return (
    typeof value === "object" &&
    value !== null &&
    "startsSupervisor" in value &&
    typeof value.startsSupervisor === "function"
  );
}

if (!isChoice(choice)) {
  throw new Error("cli-sea-choice.cjs has an unexpected export shape");
}

/** What the built program asks first; see `scripts/cli-sea-choice.cjs`. */
export const { startsSupervisor } = choice;
