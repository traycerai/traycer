import { use, useCallback, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { SendPreview } from "@traycer/protocol/environment/environment-operations";
import { CLOUD_UNAVAILABLE_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import {
  ReviewSandbox,
  type Review,
} from "@/components/sandboxes/sandbox-start-review";
import {
  TaskEnvironmentContext,
  type TaskHome,
} from "@/components/environments/task-environment-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  canCreateInSandboxHome,
  needsSandboxPreview,
} from "@/lib/sandboxes/scoped-sandbox";
import type {
  StageConfiguration,
  StageShape,
} from "@/lib/sandboxes/sandbox-stage-model";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";

interface Choice {
  readonly configuration: StageConfiguration;
  readonly shape: StageShape;
  readonly environmentId?: string;
}

function matches(home: TaskHome, choice: Choice) {
  const { configuration, environmentId } = choice;
  if (environmentId !== undefined && home.id !== environmentId) return false;
  return configuration.kind === "personal"
    ? home.personal
    : !home.personal && home.ownerId === configuration.teamId;
}

/** Only a standalone start can propose the chosen owner's original Default. */
export function useSandboxReview(taskId: string | null) {
  const directory = use(TaskEnvironmentContext);
  const userId = useAuthStore((s) => s.contextMetadata?.userId);
  const taskHome = taskId === null ? undefined : directory?.byTask.get(taskId);
  const [review, show] = useState<Review | null>(null);
  const pending = useRef<Review | null>(null);
  useLayoutEffect(
    () => () => {
      pending.current?.finish(null);
    },
    [],
  );
  const start = useCallback(
    (choice: Choice): Promise<SendPreview | null> => {
      if (pending.current) return Promise.resolve(null);
      const home =
        taskId === null
          ? directory?.joined.find(
              (item) =>
                matches(item, choice) &&
                (choice.environmentId !== undefined || item.isDefault),
            )
          : taskHome;
      if (
        !userId ||
        !home ||
        !matches(home, choice) ||
        !canCreateInSandboxHome(home)
      ) {
        toast.error(CLOUD_UNAVAILABLE_MESSAGE);
        return Promise.resolve(null);
      }
      return new Promise((resolve) => {
        const current: Review = {
          home,
          taskId,
          userId,
          shape: choice.shape,
          finish: (answer) => {
            if (pending.current !== current) return;
            pending.current = null;
            show(null);
            resolve(answer);
          },
        };
        pending.current = current;
        show(current);
      });
    },
    [directory, taskHome, taskId, userId],
  );
  const reviewStage = useCallback(
    (stage: StagedSandbox, fresh: boolean) => {
      if (stage.target.kind !== "new") return;
      if (!fresh && stage.sandboxPreview) {
        if (
          taskId !== null &&
          stage.sandboxPreview.selected.environmentId !== taskHome?.id
        ) {
          toast.error(CLOUD_UNAVAILABLE_MESSAGE);
          return Promise.resolve(null);
        }
        return;
      }
      if (!fresh && stage.createdHostId) return;
      if (!needsSandboxPreview() && !stage.target.environmentId) return;
      return start(stage.target);
    },
    [start, taskHome, taskId],
  );
  const live =
    taskId === null
      ? directory?.joined.find((row) => row.id === review?.home.id)
      : taskHome;
  const current =
    !!review &&
    review.userId === userId &&
    review.taskId === taskId &&
    review.home.id === live?.id;
  useLayoutEffect(() => {
    if (review && !current) review.finish(null);
  }, [current, review]);
  return {
    start,
    reviewStage,
    dialog: current ? <ReviewSandbox review={review} /> : null,
  };
}
