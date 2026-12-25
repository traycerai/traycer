import { use, useCallback, useMemo, useState } from "react";
import { chatFindNextStepsUnitId } from "@/components/chat/chat-find";
import { withMemberAdded } from "@/lib/immutable-set";
import type { TraycerNextStepOption } from "@/markdown/traycer-next-steps";
import {
  NextStepsActionGroup,
  type NextStepActionHandler,
} from "./next-steps-action-group";
import { UsedReplyNextStepsContext } from "./used-reply-next-steps";

/**
 * The next steps a bot's message to the person offers (`traycer_reply`'s
 * `nextSteps`), drawn with the buttons of a next-steps block: a click sends
 * the step as the person's message through the chat's own send, under the
 * same conditions, and the step then shows as used. A step stays usable on
 * an older message, a newer one does not hide it, until the person has sent
 * it (`usedReplyNextSteps`).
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
  // Dimmed on the click itself, before the sent message reaches the
  // transcript, which then keeps it dim.
  const [clickedOptionIds, setClickedOptionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const markUsed = useCallback((_blockId: string, optionId: string) => {
    setClickedOptionIds((current) => withMemberAdded(current, optionId));
  }, []);
  const sentSteps = use(UsedReplyNextStepsContext).get(props.blockId);
  const usedOptionIds = useMemo<ReadonlySet<string>>(
    () =>
      sentSteps === undefined
        ? clickedOptionIds
        : new Set([
            ...clickedOptionIds,
            ...options
              .filter((option) => sentSteps.has(option.prompt))
              .map((option) => option.id),
          ]),
    [clickedOptionIds, options, sentSteps],
  );
  return (
    <NextStepsActionGroup
      blockId={props.blockId}
      options={options}
      // The host stamps the steps on a send it accepted, so they are whole.
      complete
      lockedOptionIds={usedOptionIds}
      actionHandler={props.actionHandler}
      onLockOption={markUsed}
      rowCorner={props.rowCorner}
      findUnitId={chatFindNextStepsUnitId(props.blockId)}
    />
  );
}
