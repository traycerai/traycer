import { useState, useSyncExternalStore } from "react";
import { Group, Row } from "../settings/controls";
import { useNavigator, useStage } from "../shell/navigator";
import { messageReviewScreen } from "./MessageReview";
import { queueProblem, useDesk } from "./use-desk";

/**
 * How many messages wait, on the environment's Message review settings, and
 * the way to them. The reference draws the whole queue there; this name lets
 * its page draw this row instead.
 */
export function InlineReviewQueue({
  environmentId,
}: {
  readonly environmentId: string;
}) {
  const go = useNavigator();
  const { computer } = useStage();
  const [reviewing, setReviewing] = useState(false);
  const desk = useDesk(computer, environmentId, !reviewing);
  const { view, waiting } = useSyncExternalStore(
    desk.subscribe,
    desk.getSnapshot,
  );
  return (
    <Group>
      <Row
        label="Messages to review"
        symbol="tray"
        value={
          view.kind === "ready"
            ? waiting === 0
              ? "None"
              : String(waiting)
            : undefined
        }
        detail={
          view.kind === "ready" || view.kind === "loading"
            ? undefined
            : queueProblem(view)
        }
        onPress={() => {
          setReviewing(true);
          go.push({
            ...messageReviewScreen(environmentId),
            onClose: () => setReviewing(false),
          });
        }}
      />
    </Group>
  );
}
