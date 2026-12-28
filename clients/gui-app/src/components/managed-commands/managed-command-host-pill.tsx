import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useSandboxRow } from "@/hooks/sandboxes/use-sandbox-list-query";
import { isConcreteChatHostId } from "@/lib/chats/chat-tab-ownership";
import { hostNameFromLabel, UNNAMED_HOST_LABEL } from "@/lib/host/host-name";
import { cn } from "@/lib/utils";
import { useEndedSandboxHost } from "@/stores/sandboxes/ended-sandbox-hosts-store";

interface ShellAndChatHosts {
  readonly shellHostId: string | null;
  readonly chatHostId: string | null;
}

/**
 * The host a shell runs on when that is not its chat's own, whichever computer
 * the viewer is on; `null` for a shell on the chat's host or while either host
 * is unknown.
 */
function otherHostId(hosts: ShellAndChatHosts): string | null {
  const { shellHostId, chatHostId } = hosts;
  if (!isConcreteChatHostId(shellHostId) || !isConcreteChatHostId(chatHostId)) {
    return null;
  }
  return shellHostId === chatHostId ? null : shellHostId;
}

/**
 * A host's name, or `null` when nothing names it; never its id. The sandbox
 * list can name a new sandbox before the directory does, so its last answer is
 * the fallback; it is only read here, never fetched. A destroyed sandbox leaves
 * both, and keeps the name it was destroyed under.
 */
function useHostName(hostId: string): string | null {
  const entry = useHostDirectoryEntry(hostId);
  const sandbox = useSandboxRow("hostId", hostId, false);
  const ended = useEndedSandboxHost(hostId);
  for (const label of [entry?.label, sandbox?.displayName, ended?.name]) {
    const name = hostNameFromLabel(label ?? null, hostId);
    if (name !== UNNAMED_HOST_LABEL) return name;
  }
  return null;
}

/** A shell's host in its output's details: by name, uncut, whichever it is. */
export function ManagedCommandHostName(props: {
  readonly hostId: string;
}): ReactNode {
  const name = useHostName(props.hostId);
  return (
    <span
      className="font-medium wrap-anywhere text-foreground"
      data-testid="managed-command-output-details-host"
    >
      {name ?? "Unknown host"}
    </span>
  );
}

/**
 * Names the host a shell runs on when that is not the chat's own, in the quiet
 * text a worker's row uses for its host. Renders nothing otherwise, so rows and
 * cards of the chat's own shells are unchanged.
 */
export function ManagedCommandHostPill(
  props: ShellAndChatHosts & {
    /** False where the control around it names the host in its own tooltip. */
    readonly showTooltip: boolean;
    readonly className: string | undefined;
  },
): ReactNode {
  const hostId = otherHostId(props);
  if (hostId === null) return null;
  return (
    <OtherHostPill
      hostId={hostId}
      showTooltip={props.showTooltip}
      className={props.className}
    />
  );
}

/**
 * A shell's title, then its host when that is not the chat's own. The title is
 * cut first, so the host stays in view. On touch the host takes a line of its
 * own, as a worker's does.
 */
export function ManagedCommandTitleWithHost(
  props: ShellAndChatHosts & {
    readonly showTooltip: boolean;
    readonly children: ReactNode;
  },
): ReactNode {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5 pointer-coarse:flex-col pointer-coarse:items-stretch pointer-coarse:gap-0">
      {props.children}
      <ManagedCommandHostPill
        shellHostId={props.shellHostId}
        chatHostId={props.chatHostId}
        showTooltip={props.showTooltip}
        className="max-w-[45%] shrink-0 pointer-coarse:max-w-full pointer-coarse:[&>[aria-hidden]]:hidden"
      />
    </span>
  );
}

function OtherHostPill(props: {
  readonly hostId: string;
  readonly showTooltip: boolean;
  readonly className: string | undefined;
}): ReactNode {
  const name = useHostName(props.hostId);
  return (
    <TooltipWrapper
      label={props.showTooltip && name !== null ? `On ${name}` : null}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        data-testid={`managed-command-host-pill-${props.hostId}`}
        className={cn(
          "inline-flex min-w-0 items-center gap-1 text-ui-xs text-muted-foreground",
          props.className,
        )}
      >
        <span aria-hidden className="shrink-0 text-muted-foreground/40">
          ·
        </span>
        {/* Touch opens no tooltip, so there the name wraps rather than cuts. */}
        <span className="min-w-0 truncate pointer-coarse:wrap-anywhere pointer-coarse:whitespace-normal">
          {name ?? "Another computer"}
        </span>
      </span>
    </TooltipWrapper>
  );
}

/**
 * A shell row's tooltip: `children`, then the shell's host when the row's pill
 * names one, since a narrow row cuts the pill.
 */
export function ManagedCommandHostTooltip(
  props: ShellAndChatHosts & { readonly children: ReactNode },
): ReactNode {
  const hostId = otherHostId(props);
  return (
    <span className="flex flex-col">
      <span>{props.children}</span>
      {hostId === null ? null : <OtherHostTooltipLine hostId={hostId} />}
    </span>
  );
}

function OtherHostTooltipLine(props: { readonly hostId: string }): ReactNode {
  const name = useHostName(props.hostId);
  return name === null ? null : <span>On {name}</span>;
}

/**
 * Shown while a stop is owed to a shell whose host has not confirmed it.
 */
export function ManagedCommandStopPendingPill(props: {
  readonly className: string | undefined;
}) {
  return (
    <Badge
      variant="warning"
      size="xs"
      data-testid="managed-command-stop-pending-pill"
      className={props.className}
    >
      Stop pending
    </Badge>
  );
}
