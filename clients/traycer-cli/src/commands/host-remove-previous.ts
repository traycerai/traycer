import { createInterface } from "node:readline/promises";
import {
  previousAccountRemoveLines,
  readPreviousAccount,
  REMOVE_PREVIOUS_COMMAND,
  waitForPreviousAccountPurge,
} from "../host/previous-account";
import {
  callHostRpcWithDispatch,
  PLAIN_DISPATCH,
  toAgentCliError,
} from "../internal/host-rpc";
import type { Environment } from "../runner/environment";
import type { CommandFn, CommandResult } from "../runner/runner";

const OUTCOME_LINES = {
  removed: "✓ Removed.",
  failed: `✗ Couldn't remove them. Try again: ${REMOVE_PREVIOUS_COMMAND}`,
  declined: "Nothing was removed.",
  not_held: "Nothing to remove.",
} as const;

type Outcome = keyof typeof OUTCOME_LINES;

export const hostRemovePreviousCommand: CommandFn = async (ctx) => {
  const interactive =
    !ctx.runtime.json &&
    !ctx.runtime.nonInteractive &&
    process.stdin.isTTY === true;
  const outcome = await removePrevious(
    ctx.runtime.environment,
    interactive,
    ctx.output.humanRequired,
  );
  return {
    data: { outcome },
    human: OUTCOME_LINES[outcome],
    exitCode: outcome === "removed" || outcome === "not_held" ? 0 : 1,
  };
};

async function removePrevious(
  environment: Environment,
  interactive: boolean,
  show: (line: string) => void,
): Promise<Outcome> {
  for (;;) {
    const held = await toAgentCliError(readPreviousAccount());
    if (!held.held) return "not_held";
    if (!interactive) {
      show(
        "Open a terminal and run traycer host remove-previous to confirm removal.",
      );
      return "failed";
    }
    show(previousAccountRemoveLines(held));
    const prompt = createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    const answer = await prompt
      .question("Remove? [y/N] ")
      .catch(() => null)
      .finally(() => prompt.close());
    if (answer === null || !/^y(es)?$/i.test(answer.trim())) return "declined";
    const result = await callHostRpcWithDispatch(
      "host.previousAccount.remove",
      { planRef: held.planRef },
      { ...PLAIN_DISPATCH, failFast: true },
    ).catch(() => null);
    if (result?.outcome === "stale") continue;
    if (
      result?.outcome === "removed" &&
      !(await waitForPreviousAccountPurge(environment))
    )
      return "failed";
    return result?.outcome ?? "failed";
  }
}
