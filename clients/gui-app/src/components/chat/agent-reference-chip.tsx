import type {
  EpicArtifactRef,
  PublishedChatTileRef,
} from "@/stores/epics/canvas/types";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  chatOpenPlacementBinding,
  conflictingChatOpenNotice,
  chatPlacementAuthority,
  deferOccupiedChatOpenExpectation,
  discardUnplacedChatOpenExpectation,
  installChatOpenExpectation,
  markOwnerlessReferenceTile,
  placeChatOpenTile,
} from "@/lib/chats/chat-open-expectations";
import { readChatOwnerPoolState } from "@/lib/chats/chat-owner-pool-state";
import {
  ChatServingWitnessContext,
  type ChatServingForOpen,
  readChatServingForOpen,
  readChatServingNow,
} from "@/lib/chats/chat-serving-witness";
import { useHostBinding } from "@/lib/host";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { Bot } from "lucide-react";
import {
  use,
  useCallback,
  useLayoutEffect,
  useRef,
  type MouseEvent,
} from "react";
import { toast } from "sonner";
import {
  resolveAgentReference,
  type AgentTreeRecord,
  type LegacyAgentReference,
  type ListedChatRow,
} from "@/components/chat/agent-reference-resolution";
import { TaskReferenceChip } from "@/components/chat/task-reference-chip";
import {
  AGENT_NOT_IDENTIFIED_NOTICE,
  listedAgentMatch,
} from "@/components/chat/located-agent-open";
import { referenceIdAsWritten } from "@/components/chat/reference-id-as-written";
import { useAgentAddressOpen } from "@/components/chat/use-agent-address-open";
import { useAgentRolesEnabled } from "@/hooks/runner/use-runner-feature-settings-query";
import {
  legacyWinnerAt,
  listedChatAtClick,
  listedChipStillNamedAt,
  useListedChatRows,
} from "@/components/chat/use-listed-chat-rows";
import {
  AGENT_REFERENCE_OWNER_UNKNOWN_NOTICE,
  AGENT_LOOKUP_UNAVAILABLE_NOTICE,
  AGENT_MATCH_UNAVAILABLE_NOTICE,
  AGENT_REFERENCE_TIE_NOTICE,
  AGENT_ROLE_UNASSIGNED_NOTICE,
  AGENT_TARGET_CHANGED_NOTICE,
} from "@/lib/chats/address-open-notices";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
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
 * otherwise it is a task's or another task's agent's chip, or the id as
 * written ({@link TaskReferenceChip}), which is also all it can be with no
 * open epic behind it (the layout editor's sample transcript). A token that
 * names more than one of the open epic's agents is drawn as written at once:
 * no task or agent is looked up for it.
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

/** Opens a chat whose chip can only be validated against the current task. */
function useDirectAgentOpen(
  agent: AgentTreeRecord,
  epicId: string,
): (
  event: MouseEvent<HTMLButtonElement>,
  kind: "listed-ownerless" | "role" | "legacy",
  stillDirect: () => boolean,
) => void {
  const { openTileReportingPlacement } = useEpicTileNavigation();
  const handle = useOpenEpicHandle();
  const directory = useHostBinding()?.directory ?? null;
  const witness = use(ChatServingWitnessContext);
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => pending.current?.abort(),
    [agent.id, epicId, handle],
  );
  const buildOpenRef = useEpicAgentOpenRef({
    epicId,
    nodeId: agent.id,
    name: agent.name,
  });
  // Build the reference from the latest committed projection after the wait.
  const latestOpenRef = useRef(buildOpenRef);
  useLayoutEffect(() => {
    latestOpenRef.current = buildOpenRef;
  }, [buildOpenRef]);
  return useCallback(
    (event, kind, stillDirect) => {
      if (pending.current !== null && !pending.current.signal.aborted) return;
      const modifiers = modifiersFromMouseEvent(event);
      const intentFor = (node: EpicArtifactRef | PublishedChatTileRef) => ({
        node,
        target: { epicId },
        gesture: "explicit" as const,
        modifiers,
        placement: null,
        dedupe: true,
        source: "direct_ui" as const,
      });
      const open = (
        node: EpicArtifactRef | PublishedChatTileRef,
        ownerless: boolean,
      ): void => {
        const { placement } = openTileReportingPlacement(
          intentFor(node),
          "user",
        );
        if (ownerless && placement.kind === "created") {
          markOwnerlessReferenceTile(placement.instanceId);
        }
      };
      const readRoleProjection = () => {
        const chats = handle.store.getState().chats.byId;
        return kind === "role" && Object.hasOwn(chats, agent.id)
          ? chats[agent.id]
          : null;
      };
      // A role can gain its first owner while serving is being resolved.
      // A role already drawn for an owner must still name that owner.
      const drawnRoleOwner = readRoleProjection()?.userId ?? null;
      const roleOwnerUnchanged = (): boolean =>
        drawnRoleOwner === null ||
        readRoleProjection()?.userId === drawnRoleOwner;
      const roleOwner = (node: EpicArtifactRef | PublishedChatTileRef) => {
        if (kind !== "role") return null;
        const state = handle.store.getState();
        const projected = readRoleProjection();
        const owner = projected?.userId ?? null;
        const host =
          node.type === "published-chat" ? node.ownerHostId : node.hostId;
        const listHost = getEpicSessionHandleHostId(handle);
        if (owner === null || (projected?.hostId ?? listHost) !== host)
          return null;
        return listedAgentMatch(
          state,
          {
            identity: { taskId: epicId, chatId: agent.id, ownerUserId: owner },
            ownerHostId: host,
            publicId: null,
          },
          listHost ?? host,
        ) === "collides"
          ? null
          : owner;
      };
      const qualifiedRole = (
        node: EpicArtifactRef | PublishedChatTileRef,
      ): boolean => {
        const owner = roleOwner(node);
        if (owner === null) return false;
        if (node.type === "published-chat") return node.ownerUserId === owner;
        return (
          node.type === "chat" &&
          node.ownerUserId === owner &&
          (owner.startsWith("env_") ||
            readChatOwnerPoolState(node.hostId, directory) !== "legacy")
        );
      };
      const node = latestOpenRef.current();
      if (kind === "legacy" || qualifiedRole(node)) {
        if (stillDirect()) open(node, false);
        return;
      }
      const chat = { epicId, chatId: node.id, hostId: node.hostId };
      const readFacts = () => ({
        chatHost: directory?.findById(chat.hostId) ?? null,
        listedStore: handle.store,
        listHostId: getEpicSessionHandleHostId(handle),
      });
      const control = new AbortController();
      pending.current = control;
      const openQualifiedPoolRole = (
        latest: EpicArtifactRef,
        owner: string,
      ): void => {
        const expected = { ownerUserId: owner, publicId: null };
        const install =
          deferOccupiedChatOpenExpectation(chat, expected, chat.chatId) ??
          installChatOpenExpectation(chat, expected, chat.chatId);
        if (install.kind === "refused") {
          const notice = conflictingChatOpenNotice(
            useEpicCanvasStore.getState(),
            chat,
            expected,
          );
          if (notice !== undefined) toast.error(notice);
          return;
        }
        const addressAuthority = chatPlacementAuthority({
          address: chat,
          ...chatOpenPlacementBinding(install, null),
          ownerUserId: owner,
          focusOnly: false,
          checkDestination: () =>
            stillDirect() &&
            roleOwnerUnchanged() &&
            roleOwner(latest) === owner,
        });
        const { placement } = placeChatOpenTile(install, () =>
          openTileReportingPlacement(
            {
              ...intentFor(latest),
              addressOwnerUserId: owner,
              addressAuthority,
            },
            "user",
          ),
        );
        discardUnplacedChatOpenExpectation(install, placement);
        // A legacy ref has no saved owner after its filing goes away.
        if (placement.kind === "created")
          markOwnerlessReferenceTile(placement.instanceId);
      };
      const place = (peer: ChatServingForOpen | null): void => {
        if (control.signal.aborted || !stillDirect()) return;
        const latest = latestOpenRef.current();
        if (
          latest.id !== chat.chatId ||
          latest.hostId !== chat.hostId ||
          latest.type !== node.type ||
          !roleOwnerUnchanged()
        ) {
          toast.error(AGENT_NOT_IDENTIFIED_NOTICE);
          return;
        }
        if (qualifiedRole(latest)) {
          open(latest, false);
          return;
        }
        if (peer?.kind !== "served") {
          toast.error(AGENT_LOOKUP_UNAVAILABLE_NOTICE);
          return;
        }
        if (latest.type !== "chat") {
          toast.error(AGENT_MATCH_UNAVAILABLE_NOTICE);
          return;
        }
        if (peer.hostId !== POOL_HOST_ID) {
          open(latest, true);
          return;
        }
        const owner = roleOwner(latest);
        if (owner === null) {
          toast.error(
            (readRoleProjection()?.userId ?? null) === null
              ? AGENT_REFERENCE_OWNER_UNKNOWN_NOTICE
              : AGENT_MATCH_UNAVAILABLE_NOTICE,
          );
          return;
        }
        openQualifiedPoolRole(latest, owner);
      };
      const readServingNow = () =>
        readChatServingNow({ chat, witness, readFacts });
      const current = readServingNow();
      if (current !== null) {
        try {
          place(current);
        } finally {
          pending.current = null;
        }
        return;
      }
      void readChatServingForOpen({
        chat,
        witness,
        readFacts,
        subscribeFacts: (listener) => {
          const offDirectory = directory?.onChange(listener);
          const offStore = handle.store.subscribe(listener);
          return () => {
            offDirectory?.dispose();
            offStore();
          };
        },
        signal: control.signal,
        retainUntil: control.signal,
      })
        .then(() => place(readServingNow()))
        .finally(() => {
          control.abort();
          if (pending.current === control) pending.current = null;
        });
    },
    [agent.id, directory, epicId, handle, openTileReportingPlacement, witness],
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
  const handle = useOpenEpicHandle();
  function onOpen(event: MouseEvent<HTMLButtonElement>): void {
    openAgent(event, props.roleClaimId === null ? "legacy" : "role", () => {
      const claimId = props.roleClaimId;
      if (claimId === null) return true;
      const claims = handle.store.getState().agentRoles.byAgentId;
      const matching = Object.values(claims)
        .flat()
        .filter((claim) => claim.claimId === claimId);
      if (matching.length === 1 && matching[0].agentId === props.agent.id) {
        return true;
      }
      const notice =
        matching.length > 1
          ? AGENT_REFERENCE_TIE_NOTICE
          : AGENT_TARGET_CHANGED_NOTICE;
      toast.error(
        matching.length === 0 ? AGENT_ROLE_UNASSIGNED_NOTICE : notice,
      );
      return false;
    });
  }
  return (
    <AgentReferenceButton
      agent={props.agent}
      ownerUserId={null}
      label={props.label}
      tooltip={props.tooltip}
      roleClaimId={props.roleClaimId}
      onOpen={onOpen}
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
      const readListedWinner = (
        ownerUserId: string,
        allowPublicId: boolean,
      ): boolean => {
        if (roleSetting.current.changes !== roleChangesAtClick) return false;
        const state = handle.store.getState();
        const input = {
          state,
          text: askedText,
          chatId: record.id,
          roleClaimsEnabled,
        };
        return (
          (allowPublicId || legacyWinnerAt(input)) &&
          listedChipStillNamedAt({ ...input, ownerUserId })
        );
      };
      const readRow = () =>
        listedChatAtClick({
          state: handle.store.getState(),
          epicId,
          drawn,
          askedText,
        });
      const row = readRow();
      switch (row.kind) {
        case "gone":
          toast.error(AGENT_NOT_IDENTIFIED_NOTICE);
          return;
        case "ownerless":
          openDirectly(event, "listed-ownerless", () => {
            const current = readRow();
            if (current.kind === "owned") {
              openByAddress(event, current.shown, (allowPublicId) =>
                readListedWinner(
                  current.shown.identity.ownerUserId,
                  allowPublicId,
                ),
              );
              return false;
            }
            if (
              current.kind === "ownerless" &&
              roleSetting.current.changes === roleChangesAtClick &&
              listedChipStillNamedAt({
                state: handle.store.getState(),
                text: askedText,
                chatId: record.id,
                ownerUserId: null,
                roleClaimsEnabled,
              })
            )
              return true;
            toast.error(AGENT_NOT_IDENTIFIED_NOTICE);
            return false;
          });
          return;
        case "owned":
          openByAddress(event, row.shown, (allowPublicId) =>
            readListedWinner(row.shown.identity.ownerUserId, allowPublicId),
          );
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
      ownerUserId={drawn.ownerUserId}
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
  readonly ownerUserId: string | null;
  readonly label: string;
  readonly tooltip: string;
  readonly roleClaimId: string | null;
  readonly onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const harnessId = useEpicChatHarnessId(props.agent.id);
  const fallbackIcon =
    harnessId === null ? (
      <Bot className="size-3 shrink-0" aria-hidden />
    ) : (
      <HarnessIcon harnessId={harnessId} className="size-3 shrink-0" />
    );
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
        <TaskChatMark
          chat={{
            chatId: props.agent.id,
            ownerUserId: props.ownerUserId,
            hostId: props.agent.hostId,
          }}
          className="size-3"
          mascotSize={12}
          fallback={fallbackIcon}
        />
        <span className="truncate">{props.label}</span>
      </button>
    </TooltipWrapper>
  );
}

function notAnAgent(props: AgentReferenceChipProps) {
  return (
    <TaskReferenceChip referenceId={props.agentId} display={props.display} />
  );
}
