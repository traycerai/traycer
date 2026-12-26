import { use, useMemo } from "react";
import { chatFindNextStepsUnitId } from "@/components/chat/chat-find";
import type { TraycerNextStepOption } from "@/markdown/traycer-next-steps";
import {
  NextStepsActionGroup,
  type NextStepActionHandler,
} from "./next-steps-action-group";
import { UsedReplyNextStepsContext } from "./used-reply-next-steps";

/** The chat has what was sent, queued and held messages too. */
const keepNothing = (): void => undefined;

/**
 * The next steps a bot's message to the person offers (`traycer_reply`'s
 * `nextSteps`), drawn with the buttons of a next-steps block: a click sends
 * the step as the person's message through the chat's own send, under the
 * same conditions, and the step then shows as used. A step stays usable on
 * an older message, a newer one does not hide it, until the person has sent
 * it (`usedReplyNextSteps`). One whose queued message was cancelled was not
 * sent, and can be pressed again.
 */
export function ReplyNextSteps(props: {
  readonly blockId: string;
  readonly steps: readonly string[];
  readonly actionHandler: NextStepActionHandler | null;
  /** The rows' corner, as `NextStepsActionGroup` takes it. */
  readonly rowCorner: string | null;
}) {
  const options = useMemo<readonly TraycerNextStepOption[]>(
    () => props.steps.map((prompt, index) => ({ id: String(index), prompt })),
    [props.steps],
  );
  const sentSteps = use(UsedReplyNextStepsContext).get(props.blockId);
  const usedOptionIds = useMemo<ReadonlySet<string>>(
    () =>
      new Set(
        options
          .filter((option) => sentSteps?.has(option.prompt) === true)
          .map((option) => option.id),
      ),
    [options, sentSteps],
  );
  return (
    <NextStepsActionGroup
      blockId={props.blockId}
      options={options}
      // The host stamps the steps on a send it accepted, so they are whole.
      complete
      lockedOptionIds={usedOptionIds}
      actionHandler={props.actionHandler}
      onLockOption={keepNothing}
      rowCorner={props.rowCorner}
      findUnitId={chatFindNextStepsUnitId(props.blockId)}
    />
  );
}
