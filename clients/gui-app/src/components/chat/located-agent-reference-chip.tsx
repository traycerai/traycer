import { MessageSquare } from "lucide-react";
import { useCallback, type MouseEvent, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import { useAgentReferenceQuery } from "@/hooks/agent/use-agent-reference-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { HostRpcRegistry } from "@/lib/host";
import { titleOrUntitled } from "@/markdown/components/agent-chip-label";
import { TraycerReferenceChip } from "@/markdown/components/traycer-reference-chip";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAgentAddressOpen } from "./use-agent-address-open";

/**
 * A complete id that named nothing on the open task's list, no held thread and
 * no task, asked of this computer's host (`agent.resolveReference`, anchored
 * on the open task): the agent it names, drawn as the chip a `<traycer-chat>`
 * tag draws. Anything else (a `none` answer, a computer without the method,
 * the read pending or failed, no open task) draws `fallback`.
 *
 * The click checks with the host again and opens by address
 * ({@link useAgentAddressOpen}). A chip the host answered never opens on the
 * owner alone, and never with no host to check against.
 */
export function LocatedAgentReferenceChip(props: {
  readonly publicId: string;
  /** The surface's host, which answers for the computer the surface is on. */
  readonly hostClient: HostClient<HostRpcRegistry>;
  readonly fallback: ReactNode;
}): ReactNode {
  const taskId = useMaybeOpenEpicHandle()?.epicId ?? null;
  const lookup = useAgentReferenceQuery({
    client: props.hostClient,
    taskId,
    text: props.publicId,
  });
  const supported =
    useHostMethodSupport(
      useReactiveHostReadiness(props.hostClient).hostId,
      "agent.resolveReference",
    ) === true;
  // An answer kept from before the method went away, or from before a read
  // that has since failed, is not drawn: the chip shows the fallback.
  const result = supported && !lookup.isError ? lookup.data?.result : undefined;
  if (taskId === null || result === undefined || result.match !== "agent") {
    return props.fallback;
  }
  return (
    <HostAnsweredAgentChip
      agent={result.agent}
      askedTaskId={taskId}
      askedText={props.publicId}
      hostClient={props.hostClient}
    />
  );
}

/** A chip the host answered never stands on the app's old lookup. */
function neverLegacyWinner(): boolean {
  return false;
}

function HostAnsweredAgentChip(props: {
  readonly agent: ReferencedAgent;
  readonly askedTaskId: string;
  readonly askedText: string;
  readonly hostClient: HostClient<HostRpcRegistry>;
}): ReactNode {
  const { agent } = props;
  const label = titleOrUntitled(agent.title);
  const openByAddress = useAgentAddressOpen({
    source: "host",
    askedTaskId: props.askedTaskId,
    askedText: props.askedText,
    hostClient: props.hostClient,
    label,
  });
  const onOpen = useCallback(
    (event: MouseEvent<HTMLButtonElement>) =>
      openByAddress(event, agent, neverLegacyWinner),
    [openByAddress, agent],
  );
  return (
    <TraycerReferenceChip
      icon={<MessageSquare className="size-3.5" aria-hidden />}
      title={label}
      refKind="chat"
      onOpen={onOpen}
      sameEpicNodeRef={null}
      epicId={agent.identity.taskId}
    >
      {label}
    </TraycerReferenceChip>
  );
}
