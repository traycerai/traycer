import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  FACTORY_DASHBOARD_TABS_MAX,
  FACTORY_DASHBOARD_WIDGETS_MAX,
  type FactoryDashboardRefusal,
  type HostFactoryDashboardWriteResponse,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { toastFromHostError } from "@/lib/host-error-toast";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

/**
 * A person's own writes to the dashboard: `edit`, the notice's `undo`, and a
 * `request` to an agent (create, cancel, keep, discard). Each answer names an
 * outcome, and a `stale` or `refused` one changed nothing: the hook says why
 * in a toast, and the caller reads `outcome` before it closes a form. The
 * mutation stays pending until the dashboard has been read again.
 *
 * `operationId` is made once per gesture by the caller, so a retry replays
 * instead of applying twice.
 */

interface WriteContext {
  readonly hostId: string | null;
}

export function factoryDashboardRefusalText(
  refusal: FactoryDashboardRefusal,
): string {
  switch (refusal.rule) {
    case "too_many_tabs":
      return `A task can have up to ${String(FACTORY_DASHBOARD_TABS_MAX)} tabs.`;
    case "too_many_widgets":
      return `A tab can have up to ${String(FACTORY_DASHBOARD_WIDGETS_MAX)} charts.`;
    case "last_tab":
      return "The last tab can't be removed.";
    case "title_taken":
      return "Another tab already has this name.";
    case "tab_missing":
      return "This tab was removed.";
    case "tab_exists":
      return "This tab is already on the dashboard.";
    case "preview_waiting":
      return "This tab has a preview waiting. Keep or discard it first.";
    case "not_built_in":
      return "Only Overview, Work and Usage can be reset.";
  }
}

function toastUnapplied(
  response: Pick<HostFactoryDashboardWriteResponse, "outcome" | "refusal">,
  staleText: string,
): void {
  if (response.outcome === "stale") toast(staleText);
  if (response.refusal !== null) {
    toast.error(factoryDashboardRefusalText(response.refusal));
  }
}

function invalidateDashboard(
  queryClient: QueryClient,
  context: WriteContext | undefined,
  epicId: string,
): Promise<void> | undefined {
  if (context === undefined) return undefined;
  return queryClient.invalidateQueries({
    queryKey: hostQueryKeys.method<
      HostRpcRegistry,
      "host.factory.dashboard.get"
    >(context.hostId, "host.factory.dashboard.get", { epicId }),
  });
}

/** `host.factory.dashboard.edit`: a person's own edits, saved at once. */
export function useFactoryDashboardEditMutation(
  client: HostClient<HostRpcRegistry> | null,
) {
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    "host.factory.dashboard.edit",
    WriteContext
  >({
    client,
    method: "host.factory.dashboard.edit",
    mapVariables: (variables) => variables,
    options: {
      onMutate: () => ({ hostId: client?.getActiveHostId() ?? null }),
      onSuccess: (response) => {
        toastUnapplied(
          response,
          "The dashboard changed in the meantime. Try again.",
        );
      },
      onError: (error) => {
        toastFromHostError(error, "Couldn't change the dashboard.");
      },
      onSettled: (_data, _error, variables, context) =>
        invalidateDashboard(queryClient, context, variables.epicId),
    },
  });
}

/** `host.factory.dashboard.undo`: puts back one whole set of changes. */
export function useFactoryDashboardUndoMutation(
  client: HostClient<HostRpcRegistry> | null,
) {
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    "host.factory.dashboard.undo",
    WriteContext
  >({
    client,
    method: "host.factory.dashboard.undo",
    mapVariables: (variables) => variables,
    options: {
      onMutate: () => ({ hostId: client?.getActiveHostId() ?? null }),
      onSuccess: (response) => {
        toastUnapplied(
          response,
          "The dashboard changed since, so this can't be undone.",
        );
      },
      onError: (error) => {
        toastFromHostError(error, "Couldn't undo this change.");
      },
      onSettled: (_data, _error, variables, context) =>
        invalidateDashboard(queryClient, context, variables.epicId),
    },
  });
}

/**
 * `host.factory.dashboard.request`: `create` answers with the request whose
 * id travels in the chat draft; `cancel` ends it before an answer; `keep` and
 * `discard` answer its preview.
 */
export function useFactoryDashboardRequestMutation(
  client: HostClient<HostRpcRegistry> | null,
) {
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    "host.factory.dashboard.request",
    WriteContext
  >({
    client,
    method: "host.factory.dashboard.request",
    mapVariables: (variables) => variables,
    options: {
      onMutate: () => ({ hostId: client?.getActiveHostId() ?? null }),
      onSuccess: (response) => {
        toastUnapplied(
          response,
          "The dashboard changed since this preview was made.",
        );
      },
      onError: (error, variables) => {
        toastFromHostError(error, REQUEST_FAILED[variables.action]);
      },
      onSettled: (_data, _error, variables, context) =>
        invalidateDashboard(queryClient, context, variables.epicId),
    },
  });
}

const REQUEST_FAILED = {
  create: "Couldn't create the request.",
  cancel: "Couldn't cancel the request.",
  keep: "Couldn't keep this change.",
  discard: "Couldn't discard the preview.",
} as const;
