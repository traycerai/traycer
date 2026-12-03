import { Bot } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, type MouseEvent } from "react";
import { toast } from "sonner";
import {
  resolveAgentReference,
  type AgentTreeRecord,
  type LegacyAgentReference,
  type ListedChatRow,
} from "@/components/chat/agent-reference-resolution";
import { AGENT_NOT_IDENTIFIED_NOTICE } from "@/components/chat/located-agent-open";
import { referenceIdAsWritten } from "@/components/chat/reference-id-as-written";
import { ThreadReferenceChip } from "@/components/chat/thread-reference-chip";
import { useAgentAddressOpen } from "@/components/chat/use-agent-address-open";
import { useAgentRolesEnabled } from "@/hooks/runner/use-runner-feature-settings-query";
import {
  legacyWinnerAt,
  listedChatAtClick,
  ownerlessChipStillNamedAt,
  useListedChatRows,
} from "@/components/chat/use-listed-chat-rows";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { useEpicAgentOpenRef } from "@/hooks/epic/use-epic-agent-open-ref";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { modifiersFromMouseEvent } from "@/lib/canvas/tile-open/intent";
import {
  useEpicAgentRoleClaimsByAgentId,
  useEpicArtifactRecords,
  useEpicChatHarnessId,
  useOpenEpicId,
} from "@/lib/epic-selectors";
import { useOptionalHostClient } from "@/lib/host/runtime";
import { cn } from "@/lib/utils";
import { onMiddleClick } from "@/lib/dom/on-middle-click";
import { EpicSessionGate } from "@/providers/epic-session-gate";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

interface AgentReferenceChipProps {
  readonly agentId: string;
  readonly display: "text" | "code";
}

/**
 * Markdown turns any id-shaped token into one of these. A chat, role claim or
 * terminal agent of the open epic it names wins (`resolveAgentReference`);
 * otherwise it is a thread's, a task's or another task's agent's chip, or the
 * id as written ({@link ThreadReferenceChip}), which is also all it can be
 * with no open epic behind it (a bot's channel, the layout editor's sample
 * transcript). A token that names more than one of the open epic's agents is
 * drawn as written at once: no thread, task or agent is looked up for it.
 */
export function AgentReferenceChip(props: AgentReferenceChipProps) {
  return (
    <EpicSessionGate fallback={notAnAgent(props)}>
      <ResolvedAgentReferenceChip {...props} />
    </EpicSessionGate>
  );
}

function ResolvedAgentReferenceChip(props: AgentReferenceChipProps) {
  const records = useEpicArtifactRecords();
  const roleClaimsByAgentId = useEpicAgentRoleClaimsByAgentId();
  const chats = useListedChatRows();
  const epicId = useOpenEpicId();
  const resolution = resolveAgentReference({
    referenceId: props.agentId,
    records,
    roleClaimsByAgentId,
    chats,
  });

  switch (resolution.kind) {
    case "none":
      return notAnAgent(props);
    case "tie":
    case "pending-move":
      return referenceIdAsWritten(props.agentId, props.display);
    case "legacy":
      return (
        <LegacyAgentReferenceButton
          agent={resolution.agent}
          epicId={epicId}
          label={resolution.label}
          tooltip={referenceTooltip(resolution)}
          roleClaimId={resolution.roleClaim?.claimId ?? null}
        />
      );
    case "listed-chat":
      return (
        <ListedChatReferenceButton
          // A different chat drawn under the same text is a different chip:
          // the one it replaces unmounts, and its pending clicks abort. An
          // owner landing on the same chat keeps the chip, so a click made
          // just before is checked by that owner's row.
          key={resolution.chat.record.id}
          drawn={resolution.chat}
          epicId={epicId}
          askedText={props.agentId}
          label={resolution.label}
        />
      );
  }
}

function referenceTooltip(resolution: LegacyAgentReference): string {
  if (resolution.roleClaim === null) {
    return `${resolution.agent.name}\n${resolution.agent.id}`;
  }
  return [
    `${resolution.roleClaim.role} role`,
    resolution.agent.name,
    resolution.roleClaim.scope,
    resolution.roleClaim.claimId,
  ].join("\n");
}

/** Opens the agent's tile directly, with no check: a role claim's or terminal agent's chip. */
function useDirectAgentOpen(
  agent: AgentTreeRecord,
  epicId: string,
): (event: MouseEvent<HTMLButtonElement>) => void {
  const { openTile } = useEpicTileNavigation();
  const buildOpenRef = useEpicAgentOpenRef({
    epicId,
    nodeId: agent.id,
    name: agent.name,
  });
  return useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      openTile(
        {
          node: buildOpenRef(),
          target: { epicId },
          // A chip is a button, like every other agent-opening control here.
          gesture: "explicit",
          modifiers: modifiersFromMouseEvent(event),
          placement: null,
          dedupe: true,
          source: "direct_ui",
        },
        "user",
      );
    },
    [epicId, buildOpenRef, openTile],
  );
}

function LegacyAgentReferenceButton(props: {
  readonly agent: AgentTreeRecord;
  readonly epicId: string;
  readonly label: string;
  readonly tooltip: string;
  readonly roleClaimId: string | null;
}) {
  const openAgent = useDirectAgentOpen(props.agent, props.epicId);
  return (
    <AgentReferenceButton
      agent={props.agent}
      label={props.label}
      tooltip={props.tooltip}
      roleClaimId={props.roleClaimId}
      onOpen={openAgent}
    />
  );
}

/**
 * A chat of the open task the list names, `drawn` from its row. What a click
 * does is decided at the click against that row ({@link listedChatAtClick}): a
 * chat at an address opens once this computer's host confirms it
 * ({@link useAgentAddressOpen}); a chat that still has no owner on record, and
 * whose storage id still matches the text, has no address to check and opens
 * directly, the one click that skips the check.
 */
function ListedChatReferenceButton(props: {
  readonly drawn: ListedChatRow;
  readonly epicId: string;
  readonly askedText: string;
  readonly label: string;
}) {
  const { drawn, epicId, askedText } = props;
  const { record } = drawn;
  const handle = useOpenEpicHandle();
  // The role setting the click was made under, and whether it changed since:
  // the old lookup is asked again when the open is decided, and a setting
  // that changed in between, even back to its value at the click, opens
  // nothing rather than being read either way.
  const roleClaimsEnabled = useAgentRolesEnabled();
  const roleSetting = useRef({ value: roleClaimsEnabled, changes: 0 });
  // Published in the layout phase, so a reply that settles after the commit
  // that changed the setting, but before passive effects run, already sees it.
  useLayoutEffect(() => {
    if (roleSetting.current.value === roleClaimsEnabled) return;
    roleSetting.current = {
      value: roleClaimsEnabled,
      changes: roleSetting.current.changes + 1,
    };
  }, [roleClaimsEnabled]);
  const hostClient = useOptionalHostClient();
  const openDirectly = useDirectAgentOpen(record, epicId);
  const openByAddress = useAgentAddressOpen({
    source: "list",
    askedTaskId: epicId,
    askedText,
    hostClient,
    label: props.label,
  });
  const onOpen = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const roleChangesAtClick = roleSetting.current.changes;
      const readLegacyWinner = (): boolean =>
        roleSetting.current.changes === roleChangesAtClick &&
        legacyWinnerAt({
          state: handle.store.getState(),
          text: askedText,
          chatId: record.id,
          roleClaimsEnabled,
        });
      const row = listedChatAtClick({
        state: handle.store.getState(),
        epicId,
        drawn,
        askedText,
      });
      switch (row.kind) {
        case "gone":
          toast.error(AGENT_NOT_IDENTIFIED_NOTICE);
          return;
        case "ownerless":
          if (
            !ownerlessChipStillNamedAt({
              state: handle.store.getState(),
              text: askedText,
              chatId: record.id,
              roleClaimsEnabled,
            })
          ) {
            toast.error(AGENT_NOT_IDENTIFIED_NOTICE);
            return;
          }
          openDirectly(event);
          return;
        case "owned":
          openByAddress(event, row.shown, readLegacyWinner);
          return;
      }
    },
    [
      handle,
      epicId,
      drawn,
      askedText,
      record.id,
      roleClaimsEnabled,
      openDirectly,
      openByAddress,
    ],
  );
  return (
    <AgentReferenceButton
      agent={record}
      label={props.label}
      // The label only: neither the storage id nor the public id is shown.
      tooltip={props.label}
      roleClaimId={null}
      onOpen={onOpen}
    />
  );
}

/**
 * The chip itself, inside its tooltip: the tooltip's trigger hands its props
 * and ref to its direct child, which has to be the button that takes them.
 */
function AgentReferenceButton(props: {
  readonly agent: AgentTreeRecord;
  readonly label: string;
  readonly tooltip: string;
  readonly roleClaimId: string | null;
  readonly onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const harnessId = useEpicChatHarnessId(props.agent.id);
  return (
    <TooltipWrapper
      label={props.tooltip}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <button
        type="button"
        onClick={props.onOpen}
        onAuxClick={onMiddleClick(props.onOpen)}
        className={cn(
          "mx-0.25 inline-flex max-w-[min(26rem,80vw)] items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-1.5 py-0.5 align-baseline",
          "text-ui-sm font-medium text-primary transition-colors hover:bg-primary/15 hover:text-primary focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
        )}
        data-agent-reference={props.agent.id}
        data-role-claim-reference={props.roleClaimId}
        // Excluded from quote selection: it's an interactive chip inside quotable
        // prose, so a drag across it must not append its label as quoted text.
        data-quote-exclude=""
      >
        {harnessId === null ? (
          <Bot className="size-3 shrink-0" aria-hidden />
        ) : (
          <HarnessIcon harnessId={harnessId} className="size-3 shrink-0" />
        )}
        <span className="truncate">{props.label}</span>
      </button>
    </TooltipWrapper>
  );
}

function notAnAgent(props: AgentReferenceChipProps) {
  return (
    <ThreadReferenceChip referenceId={props.agentId} display={props.display} />
  );
}
