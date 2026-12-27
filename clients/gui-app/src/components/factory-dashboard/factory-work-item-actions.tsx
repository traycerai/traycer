import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { MouseEventHandler, ReactNode } from "react";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ResolveArtifactByPathResult } from "@traycer/protocol/host/epic/unary-schemas";
import { artifactLinkPathRootAgnostic } from "@traycer/protocol/common/artifact-path";
import type {
  FactoryWorkItemKind,
  HostWorkItemsReadResponseV11,
  WorkItemReport,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import { Button } from "@/components/ui/button";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import {
  useHoldsDashboardChat,
  useOpenChatOfOtherTask,
  useOpenDashboardChat,
  useOpenDashboardMessage,
} from "@/components/factory-dashboard/use-open-dashboard-chat";
import { openProjectedSidebarNodeInTabWhenAvailable } from "@/components/epic-canvas/sidebar/open-projected-sidebar-node";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { chatTileIntent } from "@/lib/canvas/tile-open/intent";
import { workRefView } from "@/lib/factory-dashboard/factory-work-refs";
import { fetchResolveArtifactByPath } from "@/lib/host/resolve-artifact-by-path";
import type { HostRpcRegistry } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import { useOpenLink } from "@/lib/links/open-link";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

/**
 * Ways out of an item's history, each drawn only where it leads somewhere:
 * its result, and the chat of the agent that reported the latest defect.
 */
export function WorkItemActions(props: {
  readonly data: HostWorkItemsReadResponseV11;
}): ReactNode {
  const { item, reports } = props.data;
  return (
    <div
      className="flex flex-wrap gap-2 empty:hidden @min-[36rem]:pl-[calc(7rem+0.5rem+1.5rem)]"
      data-usage-export-exclude=""
    >
      <OpenResult item={item} />
      <OpenReport reports={reports ?? []} />
    </div>
  );
}

const OPEN_RESULT: Readonly<Record<FactoryWorkItemKind, string>> = {
  pull_request: "Open pull request",
  review: "Open review",
  artifact: "Open artifact",
  answer: "Open answer",
  other: "Open result",
};

function OpenResult(props: { readonly item: WorkItemSummary }): ReactNode {
  const { item } = props;
  const { result } = item;
  const { epicId } = useDashboardTabScope();
  const { agentId } = item.producer;
  const holdsChat = useHoldsDashboardChat(agentId);
  const openMessage = useOpenDashboardMessage();
  const openLink = useOpenLink();
  const openArtifact = useOpenArtifact();
  if (result === null) return null;
  const label = OPEN_RESULT[item.kind];
  const { href, linkKind } = workRefView(result);
  if (href !== null) {
    return (
      <ActionButton
        label={label}
        testId="factory-open-result"
        onClick={(event) => void openLink(href, linkKind, event)}
      />
    );
  }
  if (
    result.type === "artifact" &&
    artifactLinkPathRootAgnostic(result.path, epicId) !== null
  ) {
    return (
      <ActionButton
        label={label}
        testId="factory-open-result"
        onClick={() => openArtifact(result.path)}
      />
    );
  }
  if (result.type !== "message" || agentId === null || !holdsChat) return null;
  return (
    <ActionButton
      label={`${label} in chat`}
      testId="factory-open-result"
      onClick={() => openMessage(agentId, result.messageId)}
    />
  );
}

function OpenReport(props: {
  readonly reports: readonly WorkItemReport[];
}): ReactNode {
  const { epicId } = useDashboardTabScope();
  const reporter = props.reports.findLast(
    (report) => report.state !== "dismissed",
  )?.reporter;
  const agentId = reporter?.epicId === epicId ? reporter.agentId : null;
  const holdsChat = useHoldsDashboardChat(agentId);
  const openChat = useOpenDashboardChat();
  const openOtherChat = useOpenChatOfOtherTask();
  if (agentId !== null) {
    return holdsChat ? (
      <OpenReportButton onOpen={() => openChat(agentId)} />
    ) : null;
  }
  // A reporter the viewer may not know of comes blank.
  if (!reporter?.epicId || !reporter.agentId) return null;
  const { epicId: taskId, agentId: chatId } = reporter;
  return <OpenReportButton onOpen={() => openOtherChat(taskId, chatId)} />;
}

function OpenReportButton(props: { readonly onOpen: () => void }): ReactNode {
  return (
    <ActionButton
      label="Open the report in chat"
      testId="factory-open-report"
      onClick={props.onOpen}
    />
  );
}

function ActionButton(props: {
  readonly label: string;
  readonly testId: string;
  readonly onClick: MouseEventHandler<HTMLButtonElement>;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid={props.testId}
      onClick={props.onClick}
    >
      {props.label}
    </Button>
  );
}

const ARTIFACT_FAILED = "Couldn't open the artifact.";
const ARTIFACT_GONE = "This artifact is no longer in the task.";

/** Opens the artifact an agent named by path, and leaves the dialog for it. */
function useOpenArtifact(): (path: string) => void {
  const { client, epicId, hostId, viewTabId, onLeave } = useDashboardTabScope();
  const queryClient = useQueryClient();
  const epicHandle = useOpenEpicHandle();
  const { openTile } = useEpicTileNavigation();
  const resolve = useMutation<
    ResolveArtifactByPathResult | null,
    HostRpcError,
    { readonly client: HostClient<HostRpcRegistry>; readonly path: string }
  >({
    mutationFn: (variables) =>
      fetchResolveArtifactByPath({
        queryClient,
        client: variables.client,
        hostId,
        epicId,
        filePath: variables.path,
      }),
  });
  return (path) => {
    if (client === null) {
      toast.error(ARTIFACT_FAILED);
      return;
    }
    // Given to this call, the answer is dropped once its dashboard closed.
    resolve.mutate(
      { client, path },
      {
        onError: (error) => toastFromHostError(error, ARTIFACT_FAILED),
        onSuccess: (found) => {
          if (found === null) {
            toast.error(ARTIFACT_GONE);
            return;
          }
          openProjectedSidebarNodeInTabWhenAvailable({
            epicHandle,
            nodeId: found.artifactId,
            fallbackHostId: hostId,
            openNode: (node, chatOwnerUserId) => {
              openTile(
                chatTileIntent(
                  { node, chatOwnerUserId },
                  { tabId: viewTabId },
                  "explicit",
                  "direct_ui",
                ),
                "user",
              );
            },
            onBeforeOpen: onLeave,
            onOpened: () => undefined,
            onUnavailable: () => toast.error(ARTIFACT_GONE),
            onCleanup: null,
          });
        },
      },
    );
  };
}
