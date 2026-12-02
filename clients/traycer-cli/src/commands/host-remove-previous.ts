import { createInterface } from "node:readline/promises";
import {
  previousAccountRemoveLines,
  readPreviousAccountHold,
  REMOVE_PREVIOUS_QUESTION,
  removePreviousOutcomeLine,
} from "../host/previous-account";
import { callHostRpc, toAgentCliError } from "../internal/host-rpc";
import type {
  CommandContext,
  CommandFn,
  CommandResult,
} from "../runner/runner";

/**
 * Removes the previous account's settings from this computer once the person
 * says yes. On `removed` the host clears and restarts itself. A declined
 * question exits non-zero, as nothing was removed.
 */
export const hostRemovePreviousCommand: CommandFn = async (
  ctx,
): Promise<CommandResult> => {
  const counts = await readPreviousAccountHold();
  if (counts === null) {
    return {
      data: { outcome: "not_held" },
      human: removePreviousOutcomeLine("not_held"),
      exitCode: 0,
    };
  }
  ctx.output.humanRequired(previousAccountRemoveLines(counts));
  if (!(await confirmRemove(ctx))) {
    return {
      data: { outcome: "declined" },
      human: removePreviousOutcomeLine("declined"),
      exitCode: 1,
    };
  }
  const answer = await toAgentCliError(
    callHostRpc("host.previousAccount.remove", {}),
  );
  return {
    data: { outcome: answer.outcome },
    human: removePreviousOutcomeLine(answer.outcome),
    exitCode: answer.outcome === "failed" ? 1 : 0,
  };
};

async function confirmRemove(ctx: CommandContext): Promise<boolean> {
  const canPrompt =
    !ctx.runtime.json &&
    !ctx.runtime.nonInteractive &&
    process.stdin.isTTY === true;
  // Removing is asked of a person only; a script is never taken as yes.
  if (!canPrompt) return false;
  const prompt = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  // Ctrl+C or a closed stdin at the question is the person declining.
  const answer = await prompt
    .question(REMOVE_PREVIOUS_QUESTION)
    .catch(() => "")
    .finally(() => prompt.close());
  return /^y(es)?$/i.test(answer.trim());
}
