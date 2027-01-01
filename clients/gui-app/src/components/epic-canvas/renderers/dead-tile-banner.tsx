import { canChangeOfflineHost } from "./chat-pre-content";
import type { ReactNode } from "react";
import type { ChatCatchingUpReason } from "@traycer/protocol/host/chat-serving/index";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { collaboratorReference } from "@/lib/chats/collaborator-reference";
import { cn } from "@/lib/utils";
import {
  hostLabelAtSentenceStart,
  quotedHostReference,
  UNNAMED_HOST_LABEL,
} from "@/hooks/agent/use-host-reachability";
import { tileHostName } from "./tile-host-load-copy";
import { snapshotOnComputerCopy } from "@/lib/chat/snapshot-on-computer-copy";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";

/**
 * Terminal banners replace the body. Chat banners leave cached history
 * visible. File and diff previews wait for their bound host, so the tab
 * strip provides the close action.
 */

/**
 * A raw PTY lost with an unreachable host is gone, but a listed offline
 * computer can reconnect. An agent and its transcript survive closing the
 * tab, so vary the message by owner.
 */
export type DeadTileOwnerKind = "terminal" | "agent";

/**
 * WHY this tile cannot show a live session.
 *
 * `host-unreachable` - the bound host cannot be reached from here at all.
 *
 * `host-offline` - the account lists the bound computer and it is offline. A
 * terminal on it is unavailable until the computer is back, not closed, so
 * the banner says that and the tile reconnects when it returns.
 *
 * `not-running-remotely` - the host IS reachable and simply has no PTY for
 * this agent. It is a separate reason because the honest remedy is different
 * and this client has none of it: the tile may not start one. A cross-host
 * REPLICA carries no `harnessSessionId` (that never leaves the owning
 * machine), so creating a session here would not resume the conversation - it
 * would mint a SECOND provider session under the same agent id, on top of
 * whatever the owner may still be driving. Access to a remote agent is
 * live-only by construction; the owner's machine is the only place it can be
 * started.
 *
 * `record-unavailable` - this agent has no record on this device: the epic
 * session's agent list keeps failing, or it answered without this agent and the
 * agent is bound to another host. That list is the SESSION host's, which need
 * not be this tile's, so the banner names no host. A delete the record plane
 * announced never lands here: `ActiveTabBody` shows the tile as deleted. Short
 * of that, the list cannot tell a late replica from an agent that is gone or
 * was never created, and a `revoked` retraction says nothing about whether it
 * exists and stops any row arriving this session. So the banner claims none of
 * them, and promises no retry.
 *
 * `sandbox-stopped` - the bound host is a sandbox someone stopped. Its PTYs
 * ended with it, and Start is the remedy, so a terminal or a terminal
 * agent says that instead of calling the host unreachable.
 *
 * `sandbox-destroyed` - a member destroyed the sandbox: the banner says who
 * and when (`destroyedLine`), not a fault.
 */
export type DeadTileReason =
  | "host-unreachable"
  | "host-offline"
  | "not-running-remotely"
  | "record-unavailable"
  | "sandbox-stopped"
  | "sandbox-destroyed";

function terminalDeadTileMessage(
  reason: DeadTileReason,
  ownerKind: DeadTileOwnerKind,
  hostLabel: string,
  destroyedLine: string | null,
): string {
  if (reason === "sandbox-destroyed" && destroyedLine !== null) {
    return destroyedLine;
  }
  if (reason === "not-running-remotely") {
    const named = tileHostName(
      hostLabel === UNNAMED_HOST_LABEL ? null : hostLabel,
    );
    return `This agent is not running on ${named} right now, and it can only be started on that computer. The agent and its transcript are kept there — closing this tab only removes it from the canvas.`;
  }
  if (reason === "record-unavailable") {
    return "Couldn't load this agent. Closing this tab only removes it from the canvas.";
  }
  if (reason === "sandbox-stopped") {
    return `${hostLabelAtSentenceStart(hostLabel)} is stopped. Start it to use this terminal again.`;
  }
  if (ownerKind === "agent") {
    return `${quotedHostReference(hostLabel, true)} is unreachable, so this agent is unavailable until that host is back. The agent and its transcript are kept — closing this tab only removes it from the canvas.`;
  }
  return reason === "host-offline"
    ? `${quotedHostReference(hostLabel, true)} is unreachable, so this terminal is unavailable until that host is back. Closing this tab only removes it from the canvas.`
    : `${quotedHostReference(hostLabel, true)} is unreachable. This terminal is permanently closed.`;
}

function agentReportCopy(reason: DeadTileReason): {
  readonly title: string;
  readonly message: string;
} {
  if (reason === "not-running-remotely") {
    return {
      title: "Agent is not running on its host",
      message: "The agent has no running session on the host it is bound to.",
    };
  }
  if (reason === "record-unavailable") {
    return {
      title: "Agent could not be loaded",
      message: "The agent's record is not available on this device.",
    };
  }
  return {
    title: "Agent host is unreachable",
    message: "The agent's bound host is unreachable.",
  };
}

export interface TerminalDeadTileBannerProps {
  readonly networkBlocked?: boolean;
  readonly hostLabel: string;
  readonly ownerKind: DeadTileOwnerKind;
  /** Require a reason so a default cannot silently pick the wrong remedy. */
  readonly reason: DeadTileReason;
  /** Who destroyed the sandbox and when, for `sandbox-destroyed`; else `null`. */
  readonly destroyedLine: string | null;
  readonly onClose: () => void;
  readonly testId: string;
}

export function TerminalDeadTileBanner(
  props: TerminalDeadTileBannerProps,
): ReactNode {
  return (
    <div
      className="flex h-full w-full flex-col items-center justify-center gap-3 bg-canvas px-6 text-center text-ui-sm text-muted-foreground"
      data-testid={props.testId}
    >
      <p className="max-w-md">
        {props.networkBlocked && props.reason === "host-offline"
          ? `${quotedHostReference(props.hostLabel, true)} can't be reached from this network. Closing this tab only removes it from the canvas.`
          : terminalDeadTileMessage(
              props.reason,
              props.ownerKind,
              props.hostLabel,
              props.destroyedLine,
            )}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={props.onClose}
        >
          Close tab
        </Button>
        <ReportIssueAction
          context={createReportIssueContext(
            props.ownerKind === "agent"
              ? {
                  ...agentReportCopy(props.reason),
                  code: null,
                  source: "Agent",
                }
              : {
                  title: "Terminal host is unreachable",
                  message: "The terminal's bound host is unreachable.",
                  code: null,
                  source: "Terminal",
                },
          )}
          presentation="text"
          className={undefined}
        />
      </div>
    </div>
  );
}

export interface WorkspaceFileDeadTileBannerProps {
  readonly hostLabel: string;
  /** The bound host is not in the directory / not available. */
  readonly reason: "offline";
  readonly testId: string;
}

export function WorkspaceFileDeadTileBanner(
  props: WorkspaceFileDeadTileBannerProps,
): ReactNode {
  return (
    <div
      className="flex h-full w-full flex-col items-center justify-center gap-3 bg-canvas px-6 text-center text-ui-sm text-muted-foreground"
      data-testid={props.testId}
      data-reason={props.reason}
    >
      <p className="max-w-md">
        This file is on {quotedHostReference(props.hostLabel, false)}, which is
        currently unreachable. The preview will load once that host is back.
      </p>
      <ReportIssueAction
        context={createReportIssueContext({
          title: "Folder file is unavailable",
          message: "The folder file's bound host is unavailable.",
          code: null,
          source: "Folder file",
        })}
        presentation="text"
        className={undefined}
      />
    </div>
  );
}

export interface GitDiffDeadTileBannerProps {
  readonly hostLabel: string;
  readonly reason: "offline";
  readonly testId: string;
}

export function GitDiffDeadTileBanner(
  props: GitDiffDeadTileBannerProps,
): ReactNode {
  return (
    <div
      className="flex h-full w-full flex-col items-center justify-center gap-3 bg-canvas px-6 text-center text-ui-sm text-muted-foreground"
      data-testid={props.testId}
      data-reason={props.reason}
    >
      <p className="max-w-md">
        This diff is on {quotedHostReference(props.hostLabel, false)}, which is
        currently unreachable. The diff will load once that host is back.
      </p>
      <ReportIssueAction
        context={createReportIssueContext({
          title: "Git diff is unavailable",
          message: "The Git diff's bound host is unavailable.",
          code: null,
          source: "Git changes",
        })}
        presentation="text"
        className={undefined}
      />
    </div>
  );
}

/**
 * PR detail tiles subscribe through their OWN bound host's client
 * (`useHostStreamClientFor`), never the app's active host — same as
 * `GitDiffDeadTileBanner`, which only has an "offline" reason. The heavy
 * PR cache lives on that host, so nothing can render until it returns.
 */
export interface PrDetailDeadTileBannerProps {
  readonly hostLabel: string;
  readonly testId: string;
}

export function PrDetailDeadTileBanner(
  props: PrDetailDeadTileBannerProps,
): ReactNode {
  return (
    <div
      className="flex h-full w-full flex-col items-center justify-center gap-3 bg-canvas px-6 text-center text-ui-sm text-muted-foreground"
      data-testid={props.testId}
    >
      <p className="max-w-md">
        This pull request is on {quotedHostReference(props.hostLabel, false)},
        which is currently unreachable. It will load once that host is back.
      </p>
      <ReportIssueAction
        context={createReportIssueContext({
          title: "Pull request is unavailable",
          message: "The PR tile's bound host is unavailable.",
          code: null,
          source: "Pull request",
        })}
        presentation="text"
        className={undefined}
      />
    </div>
  );
}

/**
 * Snapshot diff tiles re-read their before/after content live from a chat
 * session. When that source is gone - the chat was deleted, the edit's blocks
 * were pruned/edited away, or the file dropped out of the cumulative set - the
 * tile can no longer resolve content. Unlike the offline/inactive banners this
 * is terminal for the tile's payload (the referenced edit no longer exists),
 * so the copy reflects that rather than promising a later load.
 */
export interface SnapshotDiffSourceUnavailableBannerProps {
  readonly testId: string;
}

export function SnapshotDiffSourceUnavailableBanner(
  props: SnapshotDiffSourceUnavailableBannerProps,
): ReactNode {
  return (
    <div
      className="flex h-full w-full flex-col items-center justify-center gap-3 bg-canvas px-6 text-center text-ui-sm text-muted-foreground"
      data-testid={props.testId}
    >
      <p className="max-w-md">
        This change is no longer available. The agent edit it came from was
        reverted, removed, or is no longer loaded.
      </p>
      <ReportIssueAction
        context={createReportIssueContext({
          title: "Change is no longer available",
          message: "The source agent edit could not be resolved.",
          code: null,
          source: "Snapshot diff",
        })}
        presentation="text"
        className={undefined}
      />
    </div>
  );
}

interface SnapshotDiffOnComputerBannerProps {
  /** The unreachable computer; `null` on a tile bound to Traycer cloud. */
  readonly hostLabel: string | null;
  readonly testId: string;
}

/**
 * A snapshot diff whose chat's computer cannot be asked: the snapshot blobs
 * live only there, so the tile says where the change is rather than reporting
 * it as gone.
 */
export function SnapshotDiffOnComputerBanner(
  props: SnapshotDiffOnComputerBannerProps,
): ReactNode {
  return (
    <div
      className="flex h-full w-full flex-col items-center justify-center gap-3 bg-canvas px-6 text-center text-ui-sm text-muted-foreground"
      data-testid={props.testId}
    >
      <p className="max-w-md">{snapshotOnComputerCopy(props.hostLabel)}</p>
    </div>
  );
}

export interface ChatHostStartingBannerProps {
  readonly className: string | undefined;
  readonly testId: string;
}

/**
 * Non-destructive counterpart to `ChatDeadTileBanner` for the
 * `"host-starting"` reachability state: this machine's own host has not
 * published yet (boot, ensure/respawn, post-wake re-probe), or the bound
 * host's lease vouches for a restart it announced, remote hosts
 * included. No bound host's fate is knowable in that window, so offering
 * "Clone chat" would invite users to fork healthy threads - the banner is
 * purely informational and clears on its own once the host is back.
 */
export function ChatHostStartingBanner(
  props: ChatHostStartingBannerProps,
): ReactNode {
  return (
    <div
      role="status"
      data-testid={props.testId}
      className={cn(
        // muted-fill-ok: banner carries its own border-b border-border, so a
        // collapse loses the wash and not the band
        "flex items-center gap-2 border-b border-border bg-muted/40 px-4 py-2 text-ui-sm text-muted-foreground",
        props.className,
      )}
    >
      <AgentSpinningDots
        className="shrink-0"
        testId={undefined}
        variant={undefined}
      />
      <span className="min-w-0 flex-1">
        Waiting for the host to start&hellip;
      </span>
    </div>
  );
}

export interface ChatCatchingUpBannerProps {
  readonly reason: ChatCatchingUpReason;
  /** The chat's kind, which the line names it by ("this bot"). */
  readonly chatKind: ChatTitleKind;
  readonly testId: string;
}

function catchingUpLine(
  reason: ChatCatchingUpReason,
  chatKind: ChatTitleKind,
): string {
  const noun = chatNoun(chatKind);
  switch (reason) {
    case "transfer":
      return `Moving this ${noun} to its sandbox. It goes live here when ready.`;
    case "final-publication":
      return `Saving this ${noun}'s latest messages.`;
    case "indexing":
      return "The latest messages appear here in a moment.";
  }
}

/**
 * The server's `catching-up` state for a team sandbox's chat: a host is awake
 * for it, or has just left it, and the copy on screen may be behind. Shown
 * over whatever the tile is serving, so a chat whose newest turns are still
 * on their way never reads as a finished at-rest page.
 */
export function ChatCatchingUpBanner(
  props: ChatCatchingUpBannerProps,
): ReactNode {
  return (
    <div
      role="status"
      data-testid={props.testId}
      data-reason={props.reason}
      // muted-fill-ok: banner carries its own border-b border-border, so a
      // collapse loses the wash and not the band
      className="flex items-center gap-2 border-b border-border bg-muted/40 px-4 py-2 text-ui-sm text-muted-foreground"
    >
      <AgentSpinningDots
        className="shrink-0"
        testId={undefined}
        variant={undefined}
      />
      <span className="min-w-0 flex-1">
        <span className="font-medium text-foreground">Catching up.</span>{" "}
        {catchingUpLine(props.reason, props.chatKind)}
      </span>
    </div>
  );
}

/**
 * An offline host may return. CHAT_NOT_VISIBLE means a reachable host
 * answered without the history. On the serving host, naming the machine
 * can imply a connection failure when it is the history that's missing.
 *
 * A revoked share removes read access, so moving and copying are unavailable.
 * Owners can move offline chats using saved messages. When a host is gone,
 * the owner or, for a team chat, an admitted team member may move it.
 */
export type ChatDeadTileBannerReason =
  | "host-offline"
  | "chat-not-visible"
  | "chat-not-on-this-host"
  | "chat-no-longer-shared"
  | "host-gone";

export interface ChatDeadTileBannerProps {
  /**
   * The bound host's label, or `null` when nothing names it - the copy then
   * says "the host" (a host that is gone, "This agent's computer").
   */
  readonly hostLabel: string | null;
  readonly reason: ChatDeadTileBannerReason;
  readonly networkBlocked?: boolean;
  /**
   * Whether the source chat belongs to the signed-in viewer. `false` is a
   * collaborator's shared chat, and every host-naming sentence in the copy
   * table turns false there: the owner's machine can never appear in this
   * account's host directory, so "unreachable" is a fact about THIS viewer's
   * fleet - not evidence the machine is off - and `hostLabel` names nothing
   * the reader can act on. Those reasons
   * swap to the foreign-owner sentence instead. `true` when the owner is
   * unknown: a local chat ref is the viewer's own by construction, so only a
   * positive mismatch may flip the copy.
   */
  readonly ownedByViewer: boolean;
  /**
   * The collaborator who owns the chat, by name, or `null` until the task's
   * collaborator list names them ("another collaborator"). Only the
   * foreign-owner sentence reads it.
   */
  readonly ownerName: string | null;
  /**
   * The clone destination, by name, or `null` when unnamed. Only the
   * foreign-owner sentence reads it.
   */
  readonly cloneTargetLabel: string | null;
  /**
   * Whether the source chat's owner is one of the viewer's team environments:
   * a team host's chat. Outranks `ownedByViewer` on the same reasons: the
   * foreign-owner sentence would call a team chat another collaborator's, and
   * the own-chat ones name a machine. Those reasons swap to the environment
   * sentence instead.
   */
  readonly environmentOwned: boolean;
  /**
   * Whether a readable copy (published or doc-synced) is actually mounted
   * under this banner. The live tile mounts it above a load state or a cached
   * live session, where "showing the last published copy" would describe
   * content that is not on screen - so the foreign-owner copy claims it only
   * when the mounting surface says so, rather than inferring its own
   * presentation. The own-chat sentences carry their presentation facts in
   * the reason copy and do not read this.
   */
  readonly showsPublishedCopy: boolean;
  /** The chat's kind, which the sentence names it by ("this bot"). */
  readonly chatKind: ChatTitleKind;
  /**
   * The reason's action, or `null` where it isn't offered: a clone in the
   * assistant task, which holds one bot. The own-chat copy then says nothing
   * of cloning.
   */
  readonly onAction: (() => void) | null;
  readonly actionPending: boolean;
  readonly actionUnavailable?: boolean;
  readonly extraActions?: ReactNode;
  readonly className: string | undefined;
  readonly testId: string;
}

/**
 * A reason's copy, keyed on whether it ends in an action the reader can take.
 *
 * Each sentence takes the host as `bannerHostName` names it: quoted, or "the
 * host" while no label has resolved; and whether a clone is offered, which the
 * sentence then says the result of.
 */
type ChatDeadTileBannerCopy =
  | {
      readonly message: (
        host: string,
        noun: string,
        clones: boolean,
      ) => ReactNode;
      readonly reportTitle: string;
      readonly reportMessage: string;
      readonly offersAction: false;
    }
  | {
      readonly message: (
        host: string,
        noun: string,
        clones: boolean,
      ) => ReactNode;
      readonly reportTitle: string;
      readonly reportMessage: string;
      readonly offersAction: true;
      readonly actionLabel: string;
    };

const CHAT_DEAD_TILE_BANNER_COPY: Record<
  ChatDeadTileBannerReason,
  ChatDeadTileBannerCopy
> = {
  // Leads with what the reader can do, beside the button that does it, and
  // keeps the cause: over a loaded transcript there is no body below to say
  // the host is offline, so this sentence is the only one that does.
  "host-offline": {
    message: (host, noun) => (
      <>
        Continue this {noun} on another computer while {host} is offline.
      </>
    ),
    reportTitle: "Agent host is offline",
    reportMessage: "The agent's bound host is offline.",
    offersAction: true,
    actionLabel: "Change host",
  },
  "chat-not-visible": {
    message: (host, noun, clones) => (
      <>
        This {noun}&apos;s history isn&apos;t available on {host}.
        {clones ? (
          <>
            {" "}
            Continuing here creates a new bot on the connected computer. This
            one stays on {host}.
          </>
        ) : null}
      </>
    ),
    reportTitle: "Agent history unavailable",
    reportMessage: "The agent's history could not be found on its bound host.",
    offersAction: true,
    actionLabel: "Clone",
  },
  // Deliberately names no host: the one it would name is the machine the
  // reader is looking at, and every label this device could print for it
  // ("mac-mini", the raw id) reads as somewhere else. Nor does it offer to
  // wait - the host already answered, so there is nothing to come back.
  "chat-not-on-this-host": {
    message: (_host, noun, clones) => (
      <>
        This {noun}&apos;s history is no longer on this host. Showing the last
        published copy{clones ? "; cloning creates a new bot from it" : null}.
      </>
    ),
    reportTitle: "Agent history missing on this host",
    reportMessage:
      "The connected host answered that it no longer has this agent's history.",
    offersAction: true,
    actionLabel: "Clone",
  },
  // Names no host on purpose, like the arm above it, but for the opposite
  // reason: there is nothing wrong with any host here. Saying "on <label>"
  // would invite the reader to go looking at a machine that is working
  // perfectly. Nor does it say WHICH revocation happened (unshared vs
  // shared->private vs removed from the epic) - the feed does not tell this
  // client, and guessing would be worse than the fact itself.
  "chat-no-longer-shared": {
    message: (_host, noun) => (
      <>
        This {noun} is no longer shared with you. Its transcript is no longer
        available here.
      </>
    ),
    reportTitle: "Agent is no longer shared",
    reportMessage: "Access to this agent was revoked while its tab was open.",
    offersAction: false,
  },
  "host-gone": {
    message: (host, noun) => (
      <>
        {host} is no longer available. Continue this {noun} on another computer.
      </>
    ),
    reportTitle: "Agent host is no longer available",
    reportMessage: "The agent's bound host is no longer available.",
    offersAction: true,
    actionLabel: "Change host",
  },
};

/**
 * Keep reports and banner text consistent. A reply proving missing history
 * rules out a connectivity failure as the explanation.
 */
function hostAnsweredForReason(reason: ChatDeadTileBannerReason): boolean {
  return reason === "chat-not-visible" || reason === "chat-not-on-this-host";
}

/**
 * Name the collaborator because a foreign host label can be a raw ID and
 * this account cannot tell whether that machine is offline. Preserve an
 * explicit missing-history reply. Mention a published copy only if visible
 * and name the clone destination when known.
 */
function foreignOwnerMessage(input: {
  readonly reason: ChatDeadTileBannerReason;

  readonly ownerName: string | null;
  readonly cloneTargetLabel: string | null;
  readonly showsPublishedCopy: boolean;
  readonly chatKind: ChatTitleKind;
}): string {
  const owner = collaboratorReference(input.ownerName);
  const noun = chatNoun(input.chatKind);
  const fact = hostAnsweredForReason(input.reason)
    ? `This ${noun} belongs to ${owner}, and its history isn't available here.`
    : `This ${noun} belongs to ${owner} and runs on their computer, which isn't connected here.`;
  return `${fact}${copyClauses(input)}`;
}

/**
 * Team ownership does not identify the host as a computer or a sandbox.
 * Keep the unavailability sentence kind-neutral and say whether this is the
 * last published copy. The clone clause's "your own bot" may be false when
 * the active host is itself a team's.
 */
function environmentOwnerMessage(input: {
  readonly reason: ChatDeadTileBannerReason;

  readonly showsPublishedCopy: boolean;
  readonly chatKind: ChatTitleKind;
}): string {
  const noun = chatNoun(input.chatKind);
  const fact = hostAnsweredForReason(input.reason)
    ? `This ${noun}'s history isn't available here.`
    : `This ${noun}'s host isn't available.`;
  const copyClause = input.showsPublishedCopy
    ? " Showing the last published copy."
    : "";
  return `${fact}${copyClause}`;
}

/** The published-copy and clone clauses the collaborator sentence ends with. */
function copyClauses(input: {
  readonly cloneTargetLabel: string | null;
  readonly showsPublishedCopy: boolean;
}): string {
  const copyClause = input.showsPublishedCopy
    ? " Showing the last published copy."
    : "";
  const cloneClause = ` Cloning creates your own bot on ${input.cloneTargetLabel ?? "the connected computer"}.`;
  return `${copyClause}${cloneClause}`;
}

const ENVIRONMENT_OWNER_REPORT = {
  reportTitle: "Agent host isn't available",
  reportMessage: "The agent's host isn't available.",
};

const FOREIGN_OWNER_UNREACHABLE_REPORT = {
  reportTitle: "Shared agent isn't available live",
  reportMessage:
    "The agent belongs to another collaborator and its host isn't connected here.",
};

const FOREIGN_OWNER_HISTORY_REPORT = {
  reportTitle: "Shared agent history unavailable",
  reportMessage:
    "The agent belongs to another collaborator and its history could not be read here.",
};

/** The report a support ticket carries, matched to the sentence on screen. */
function foreignOwnerReport(reason: ChatDeadTileBannerReason): {
  readonly reportTitle: string;
  readonly reportMessage: string;
} {
  return hostAnsweredForReason(reason)
    ? FOREIGN_OWNER_HISTORY_REPORT
    : FOREIGN_OWNER_UNREACHABLE_REPORT;
}

/**
 * The host as the own-chat sentence names it. A host that is gone opens its
 * sentence, and "the host" names no machine a person can find, so an
 * unresolved label reads as the agent's computer there.
 */
function bannerHostName(
  reason: ChatDeadTileBannerReason,
  hostLabel: string | null,
  chatKind: ChatTitleKind,
): string {
  if (reason === "host-gone" && hostLabel === null) {
    return `This ${chatNoun(chatKind)}'s computer`;
  }
  return tileHostName(hostLabel);
}

/**
 * The sentence and report for a chat that is not the viewer's own - a team
 * environment's, then a collaborator's - or `null` for the own-chat copy.
 *
 * The revoked and gone-host reasons keep their own copy for either owner: the
 * first is already about this viewer's entitlement, not about any host, and
 * the second is the same sentence whoever created the agent.
 */
function ownerSwappedCopy(props: ChatDeadTileBannerProps): {
  readonly message: string;
  readonly report: {
    readonly reportTitle: string;
    readonly reportMessage: string;
  };
} | null {
  if (
    props.reason === "chat-no-longer-shared" ||
    props.reason === "host-gone"
  ) {
    return null;
  }
  if (props.environmentOwned) {
    return {
      message: environmentOwnerMessage(props),
      report: hostAnsweredForReason(props.reason)
        ? CHAT_DEAD_TILE_BANNER_COPY[props.reason]
        : ENVIRONMENT_OWNER_REPORT,
    };
  }
  if (!props.ownedByViewer) {
    return {
      message: foreignOwnerMessage(props),
      report: foreignOwnerReport(props.reason),
    };
  }
  return null;
}

function chatBannerCopy(
  props: ChatDeadTileBannerProps,
): ChatDeadTileBannerCopy {
  return props.reason === "host-offline" && props.networkBlocked
    ? {
        ...CHAT_DEAD_TILE_BANNER_COPY["host-offline"],
        message: (host: string, noun: string) =>
          `${host} can't be reached from this network. You can continue this ${noun} on another computer.`,
        reportTitle: "Agent host is unreachable",
        reportMessage: "The agent's host can't be reached from this network.",
      }
    : CHAT_DEAD_TILE_BANNER_COPY[props.reason];
}

export function ChatDeadTileBanner(props: ChatDeadTileBannerProps): ReactNode {
  const copy = chatBannerCopy(props);
  const swapped = ownerSwappedCopy(props);
  const report = swapped === null ? copy : swapped.report;
  const onAction = copy.offersAction ? props.onAction : null;
  return (
    // A live region, like the other two chat banners: which of the three
    // truths above is on screen is carried ONLY by this sentence, and the
    // banner appears (and swaps between reasons) mid-session without any
    // focus move - unannounced, a screen-reader user is told nothing about
    // why the composer beneath it locked. Polite `status` rather than
    // `alert`: nothing here is urgent and the transcript stays readable.
    <div
      role="status"
      data-reason={props.reason}
      data-testid={props.testId}
      className={cn(
        "flex items-center gap-3 border-b border-warning/40 bg-warning/10 px-4 py-2 text-ui-sm text-warning-foreground",
        props.className,
      )}
    >
      <span className="min-w-0 flex-1">
        {swapped === null
          ? copy.message(
              bannerHostName(props.reason, props.hostLabel, props.chatKind),
              chatNoun(props.chatKind),
              onAction !== null,
            )
          : swapped.message}
      </span>
      {(props.extraActions !== undefined && props.extraActions !== null) ||
      onAction !== null ? (
        <div className="flex shrink-0 items-center gap-2">
          {props.extraActions}
          {copy.offersAction && onAction !== null ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={props.actionPending || props.actionUnavailable}
              onClick={onAction}
            >
              {props.reason === "host-offline" &&
              !canChangeOfflineHost(props.reason, props)
                ? "Clone"
                : copy.actionLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
      <ReportIssueAction
        context={createReportIssueContext({
          title: report.reportTitle,
          message: report.reportMessage,
          code: null,
          source: "Agent",
        })}
        presentation="icon"
        variant="warning-ghost"
        className="shrink-0"
      />
    </div>
  );
}
