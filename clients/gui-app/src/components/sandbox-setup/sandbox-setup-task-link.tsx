import type { ReactNode } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { useTracyTranscriptOrigin } from "@/components/bots/tracy-transcript-origin-context";
import { useEpicGetTaskContextsForClient } from "@/hooks/epic/use-epic-get-task-contexts-query";
import { openEpicFromList } from "@/lib/commands/actions/open-epic-from-list";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  taskLossFor,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import type { SandboxSetupRepository } from "./sandbox-setup-account";

export function SandboxSetupTaskLink(props: {
  readonly setupEpicIds: readonly string[];
  readonly repository: SandboxSetupRepository;
  readonly children: ReactNode;
}) {
  const { setupEpicIds, repository } = props;
  const client = useTabHostClient();
  const hostId = useTabHostId();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const enabled = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const { tasksById } = useEpicGetTaskContextsForClient(
    client,
    setupEpicIds,
    userId,
    { enabled },
  );
  const taskId = useTaskLossRegister((state) => {
    if (!enabled) return undefined;
    return setupEpicIds.findLast((id) => {
      const loss = taskLossFor(state, userId, hostId, id);
      return tasksById.has(id) && (loss === null || loss.loss === "recheck");
    });
  });
  const navigate = useNavigate();
  const router = useRouter();
  const tracyOrigin = useTracyTranscriptOrigin();
  if (taskId === undefined) return props.children;
  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <CardTitle className="wrap-anywhere">
            Setting up {repository.owner}/{repository.repo}
          </CardTitle>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              openEpicFromList(
                navigate,
                taskId,
                router.state.location.pathname,
                {
                  title: tasksById.get(taskId)?.epic?.light?.title ?? undefined,
                  source: "message_task_chip",
                  tracyOrigin,
                },
              )
            }
          >
            Open task
          </Button>
        </div>
      </CardHeader>
    </Card>
  );
}
