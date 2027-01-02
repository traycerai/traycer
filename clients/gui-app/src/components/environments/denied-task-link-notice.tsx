import {
  requestTaskCheck,
  taskCheckCurrent,
  type TaskCheck,
} from "@/stores/epics/scoped-task-loss";
import { Button } from "@/components/ui/button";
import { LoaderCircle } from "lucide-react";
import { useEffect } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { epicAccessToast } from "@/lib/toast/channels";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import type { DiscoveryAction } from "@traycer/protocol/environment/environment-operations";
import { operationOutcomeSchema } from "@traycer/protocol/environment/operation-codecs";
import {
  environmentPath,
  SETTINGS_REFUSED_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  negotiated,
  operationIdentity,
  scopedAuthn,
  scopedIdentity,
} from "@/hooks/environment/scoped-authn";
import {
  openCloud,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostBinding } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import { usePhoneEnvironmentReady } from "@/stores/home/phone-environment-return";
import {
  useDeniedTaskLink,
  type DeniedTaskLink,
} from "@/stores/notifications/denied-task-link";
import { TaskAccessNotice } from "./task-access-notice";

function dismiss(link: DeniedTaskLink): void {
  if (useDeniedTaskLink.getState().link === link)
    useDeniedTaskLink.setState({ link: null });
}

export function DeniedTaskLinkNotice() {
  const link = useDeniedTaskLink((state) => state.link);
  const userId = useAuthStore(signedInUserId);
  useEffect(() => {
    if (!link) return;
    if (link.userId !== userId || link.viewer !== currentViewerGeneration()) {
      dismiss(link);
      return;
    }
    return subscribeViewerGeneration(() => dismiss(link));
  }, [link, userId]);
  if (
    !link ||
    link.userId !== userId ||
    link.viewer !== currentViewerGeneration()
  )
    return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) dismiss(link);
      }}
    >
      <DialogContent aria-describedby={undefined}>
        <DialogTitle className="sr-only">
          You don’t have access to this task.
        </DialogTitle>
        <TaskLinkDiscovery key={link.id} link={link} />
      </DialogContent>
    </Dialog>
  );
}

export function BlockedTaskNotice({ check }: { readonly check: TaskCheck }) {
  if (check.status === "denied")
    return <TaskLinkDiscovery key={check.id} link={check} removal={check} />;
  return (
    <div
      className="flex h-full items-center justify-center bg-canvas"
      role="status"
    >
      {check.status === "retry" ? (
        <Button variant="outline" onClick={() => requestTaskCheck(check)}>
          Try again
        </Button>
      ) : (
        <LoaderCircle className="animate-spin" />
      )}
    </div>
  );
}

/** A denial reveals no task content. Only this press's discovery response can
 * name an environment. A joined sibling or the active picker cannot do so. */
function TaskLinkDiscovery({
  link,
  removal,
}: {
  readonly link: DeniedTaskLink;
  readonly removal?: TaskCheck;
}) {
  const current = () =>
    removal
      ? taskCheckCurrent(removal)
      : useDeniedTaskLink.getState().link === link;
  const { identity, answer, canRequest } = useTaskDiscovery(link);
  const teams = useAuthStore((state) => state.shareableTeams);
  const source = useEnvironmentCloud();
  const queryClient = useQueryClient();
  const discoveryKey = ["environment-discovery", link.userId];
  const owner = identity?.directory.owners.find(
    (row) => row.owner.kind === "team" && row.owner.teamId === answer?.teamId,
  );
  const team = teams.find((row) => row.teamId === answer?.teamId);
  const entry = answer?.entry;
  const home =
    owner && team && entry
      ? {
          id: entry.environmentId,
          owner: team.slug,
          name: entry.name,
          ownerCount: owner.total,
          isDefault: false,
        }
      : null;
  const canAsk = source !== null && owner?.seatId && canRequest;
  const ask = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: async () => {
      if (
        !identity ||
        !home ||
        !owner ||
        !canAsk ||
        currentViewerGeneration() !== link.viewer ||
        !current()
      )
        throw new Error(SETTINGS_REFUSED_MESSAGE);
      const payload: DiscoveryAction = {
        ...operationIdentity(identity, owner),
        environmentId: home.id,
        kind: "askToJoin",
      };
      const result = await scopedAuthn(openCloud(source), identity, {
        method: "scoped.environment.request",
        path: environmentPath(home.id) + "/discovery",
        payload,
        schema: operationOutcomeSchema,
      });
      if (
        result.operationId !== payload.operationId ||
        result.kind !== "applied"
      )
        throw new Error(SETTINGS_REFUSED_MESSAGE);
    },
    onSuccess: () => dismiss(link),
    onError: () => {
      if (current())
        epicAccessToast(link.taskId).error(SETTINGS_REFUSED_MESSAGE);
    },
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: discoveryKey,
      }),
  });
  const askable = !!canAsk && !!home && !ask.isPending && !ask.isSuccess;
  return (
    <TaskAccessNotice
      home={home}
      access={
        removal
          ? { kind: "removed", draft: removal.drafts.join("\n\n") }
          : { kind: "denied" }
      }
      onAsk={askable ? () => ask.mutate() : null}
    />
  );
}

function useTaskDiscovery(link: DeniedTaskLink) {
  const binding = useHostBinding();
  const client = usePoolTierHostClient(binding?.hostClient ?? null);
  const ready = usePhoneEnvironmentReady();
  const identity = scopedIdentity(
    useAuthStore((state) => state.contextMetadata),
  );
  const discovery = useHostQuery<HostRpcRegistry, "epic.discoverTask">({
    client,
    method: "epic.discoverTask",
    params: { taskId: link.taskId },
    cacheKeyIdentity: [
      link.userId,
      link.id,
      identity?.actingEnvironmentId ?? null,
      identity?.directory.owners ?? null,
    ],
    preflight: cloudVerdictPreflight("epic.discoverTask"),
    options: { enabled: ready && identity !== null, retry: false, gcTime: 0 },
  });
  const answer =
    ready && discovery.isSuccess && !discovery.isFetching
      ? discovery.data.result
      : null;
  const canRequest =
    identity &&
    !identity.actingEnvironmentId &&
    negotiated(identity, "scoped.environment.request") &&
    answer &&
    answer.entry.ownRequest !== "pending" &&
    answer.entry.capabilities.includes("askToJoin");
  return { identity, answer, canRequest };
}
