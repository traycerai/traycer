import { createInterface } from "node:readline/promises";
import {
  previousAccountRemoveLines,
  readPreviousAccountRemovalTarget,
  REMOVE_PREVIOUS_QUESTION,
  removePreviousOutcomeLine,
  waitForPreviousAccountPurge,
  type RemovePreviousOutcome,
} from "../host/previous-account";
import {
  callHostRpc,
  hostRpcToCliError,
  toAgentCliError,
} from "../internal/host-rpc";
import type { CommandFn, CommandResult } from "../runner/runner";

export const hostRemovePreviousCommand: CommandFn = async (
  ctx,
): Promise<CommandResult> => {
  const hold = await readPreviousAccountRemovalTarget();
  if (hold.kind === "unsupported") throw hostRpcToCliError(hold.error);
  let outcome: RemovePreviousOutcome = "failed";
  if (hold.kind === "not_held") outcome = "not_held";
  if (hold.kind === "cleared") outcome = "removed";
  if (
    hold.kind === "held" &&
    !ctx.runtime.json &&
    !ctx.runtime.nonInteractive &&
    process.stdin.isTTY === true
  ) {
    ctx.output.humanRequired(previousAccountRemoveLines(hold.counts));
    const confirmed = await confirmRemove();
    if (confirmed === false) outcome = "declined";
    if (confirmed === true) {
      const answer = await toAgentCliError(
        callHostRpc("host.previousAccount.remove", {}),
      );
      if (answer.outcome !== "failed" && (await waitForPreviousAccountPurge()))
        outcome = "removed";
    }
  }
  return {
    data: { outcome },
    human: removePreviousOutcomeLine(outcome),
    exitCode: outcome === "removed" || outcome === "not_held" ? 0 : 1,
  };
};

async function confirmRemove(): Promise<boolean | null> {
  const prompt = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  const answer = await prompt
    .question(REMOVE_PREVIOUS_QUESTION)
    .catch(() => null)
    .finally(() => prompt.close());
  return answer === null ? null : /^y(es)?$/i.test(answer.trim());
}
