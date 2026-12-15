import { useCallback, useMemo, useState } from "react";
import { withMemberAdded } from "@/lib/immutable-set";
import type { TraycerNextStepOption } from "@/markdown/traycer-next-steps";
import {
  NextStepsActionGroup,
  type NextStepActionHandler,
} from "./next-steps-action-group";

/**
 * The next steps a bot's message to the person offers (`traycer_reply`'s
 * `nextSteps`), drawn with the buttons of a next-steps block: a click sends
 * the step as the person's message through the chat's own send, under the
 * same conditions, and the step then shows as used. A step stays usable on
 * an older message: a newer one does not hide it.
 */
export function ReplyNextSteps(props: {
  readonly blockId: string;
  readonly steps: readonly string[];
  readonly actionHandler: NextStepActionHandler | null;
}) {
  const options = useMemo<readonly TraycerNextStepOption[]>(
    () => props.steps.map((prompt, index) => ({ id: String(index), prompt })),
    [props.steps],
  );
  const [usedOptionIds, setUsedOptionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const markUsed = useCallback((_blockId: string, optionId: string) => {
    setUsedOptionIds((current) => withMemberAdded(current, optionId));
  }, []);
  return (
    <NextStepsActionGroup
      blockId={props.blockId}
      options={options}
      // The host stamps the steps on a send it accepted, so they are whole.
      complete
      lockedOptionIds={usedOptionIds}
      actionHandler={props.actionHandler}
      onLockOption={markUsed}
    />
  );
}
