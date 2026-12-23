import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Square } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { type HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostClientFor } from "@/hooks/host/use-host-client-for";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useHostDirectoryReading } from "@/hooks/host/use-host-directory-reading";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { isUnknownHost } from "@/lib/host/constants";
import { agentMutationKeys } from "@/lib/query-keys";
import { toastFromHostError } from "@/lib/host-error-toast";

import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
/**
 * Resolves the directory entry for `hostId`, referentially stable across
 * renders (`useHostClientFor` requires a stable target). `null` for a local /
 * unknown host (which routes through the surrounding tile's client instead) or a host
 * absent from the directory.
 */
function useStableHostEntry(hostId: string | null): HostDirectoryEntry | null {
  const { entries } = useHostDirectoryReading(hostId !== null);
  return useMemo(() => {
    if (hostId === null) return null;
    return entries?.find((entry) => entry.hostId === hostId) ?? null;
  }, [hostId, entries]);
}

function StopButtonShell(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly iconOnly: boolean;
  /** Hover label; `tooltip` rather than `title` so a call site cannot be read
   *  as the native attribute. */
  readonly tooltip: string | undefined;
  /** What a press stops, in plain words ("this chat and its workers"), or `null`. */
  readonly scope: string | null;
  readonly onClick: (() => void) | undefined;
  readonly testId: string | undefined;
}) {
  // A scope is said in the tooltip ("Stop this chat and its workers") and in
  // the accessible name, which starts with the words the button shows.
  const scopeTooltip = props.scope === null ? undefined : `Stop ${props.scope}`;
  const scopeName =
    props.scope === null ? undefined : `${props.label}, ${props.scope}`;
  return (
    <TooltipWrapper
      label={
        props.tooltip ??
        scopeTooltip ??
        (props.iconOnly ? props.label : undefined)
      }
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="inline-flex">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          // No `text-{color}` here, but the reason is the variant rather than
          // the merger. `cn.config.mjs` registers the custom `--text-*` tokens
          // as font sizes, so `cn("text-ui-xs", "text-destructive")` keeps both
          // - it did NOT before that landed, which is what this note used to
          // warn about. The ghost variant already supplies the resting and
          // hover colors, matching the sibling "Undo all" button.
          className="shrink-0"
          disabled={props.disabled}
          onClick={props.onClick}
          aria-label={scopeName ?? (props.iconOnly ? props.label : undefined)}
          data-testid={props.testId}
        >
          {props.pending ? (
            <AgentSpinningDots
              className="size-3"
              testId={undefined}
              variant={undefined}
            />
          ) : (
            <Square aria-hidden className="size-3 fill-current" />
          )}
          {props.iconOnly ? null : props.label}
        </Button>
      </span>
    </TooltipWrapper>
  );
}

/** Renders the live button once we hold a client for a reachable host. */
function ReachableStopButton(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly targetHostId: string;
  readonly epicId: string;
  readonly agentId: string;
  readonly label: string;
  readonly iconOnly: boolean;
  readonly scope: string | null;
  readonly testId: string | undefined;
}) {
  const queryClient = useQueryClient();
  const slot = useWriteSlot<"stop">();
  const stopKey = useMemo(
    () =>
      agentMutationKeys.stopTarget(
        props.targetHostId,
        props.epicId,
        props.agentId,
      ),
    [props.targetHostId, props.epicId, props.agentId],
  );
  const targetMutating =
    useIsMutatingOf({ mutationKey: stopKey, exact: true }) > 0;
  const stop = useHostMutation<HostRpcRegistry, "agent.stop">({
    client: props.client,
    method: "agent.stop",
    mapVariables: (variables) => variables,
    options: {
      mutationKey: stopKey,
      onError: (error) => toastFromHostError(error, "Couldn't stop agent."),
    },
  });
  const pending = slot.holder !== null || stop.isPending || targetMutating;
  return (
    <StopButtonShell
      tooltip={undefined}
      scope={props.scope}
      label={props.label}
      disabled={pending}
      pending={pending}
      iconOnly={props.iconOnly}
      testId={props.testId}
      onClick={() => {
        if (queryClient.isMutating({ mutationKey: stopKey, exact: true }) > 0) {
          return;
        }
        const release = slot.take("stop");
        if (release === null) return;
        void stop
          .mutateAsync({
            epicId: props.epicId,
            agentId: props.agentId,
            cascade: true,
          })
          .catch(() => undefined)
          .finally(release);
      }}
    />
  );
}

/**
 * Stops an agent on its OWN host. Agents on the surrounding tile's host use
 * the tile client; agents on another reachable host use a
 * transient client dialed to it; agents on an unreachable host render a
 * disabled button ("Runs on <device>") - visible but not actionable. The stop's
 * effect surfaces via the cross-host awareness working set, so no query
 * invalidation is needed.
 */
export function AgentStopButton(props: {
  readonly epicId: string;
  readonly agentId: string;
  readonly hostId: string;
  readonly label: string;
  readonly iconOnly: boolean;
  /** What a press stops, in plain words, for its tooltip and name; `null` for none. */
  readonly scope: string | null;
  readonly testId: string | undefined;
}) {
  const tabHostId = useTabHostId();
  const tabHostClient = useTabHostClient();
  const local = isUnknownHost(props.hostId) || props.hostId === tabHostId;
  const targetHostId = isUnknownHost(props.hostId) ? tabHostId : props.hostId;
  const reachability = useHostReachability(props.hostId);
  const entry = useStableHostEntry(local ? null : props.hostId);
  const transientClient = useHostClientFor(entry);
  const client = local ? tabHostClient : transientClient;
  const reachable = local || reachability.status === "reachable";

  if (!reachable || client === null) {
    return (
      <StopButtonShell
        tooltip={
          // `host-starting` names the host too: while a host restarts, its
          // agents are as far out of reach as an offline host's, and a
          // disabled button with no reason reads as broken.
          reachability.status === "unreachable" ||
          reachability.status === "host-starting"
            ? `Runs on ${reachability.hostLabel}`
            : undefined
        }
        scope={props.scope}
        label={props.label}
        disabled
        pending={false}
        iconOnly={props.iconOnly}
        onClick={undefined}
        testId={props.testId}
      />
    );
  }
  return (
    <ReachableStopButton
      client={client}
      targetHostId={targetHostId}
      epicId={props.epicId}
      agentId={props.agentId}
      label={props.label}
      iconOnly={props.iconOnly}
      scope={props.scope}
      testId={props.testId}
    />
  );
}
