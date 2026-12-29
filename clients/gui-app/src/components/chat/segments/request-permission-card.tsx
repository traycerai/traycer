import { useCanStartRowAction } from "@/components/chat/chat-timeline-row-share";
import { browserApproval, type BrowserApproval } from "./browser-approval";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import {
  type ConnectorApproval,
  connectorApproval,
  denial,
  hasJudgeReason,
} from "./connector-approval";
import { ConnectorApprovalBody } from "./connector-approval-body";
import {
  useCallback,
  useId,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Check } from "lucide-react";
import { useStore } from "zustand";
import type {
  ChatApprovalReason,
  ChatApprovalState,
  ChatFileEditApprovalState,
  ChatRequest,
  RelayedChatPermission,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { toolHeaderLine } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import { bareToolName } from "@traycer/protocol/host/agent/gui/activity-step-label";
import type {
  ChatRequestSettlement,
  ChatRequestStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import {
  askedPost,
  fileEditApprovalHeading,
  fileEditPathSummary,
} from "@traycer/protocol/host/agent/gui/approval-text";
import { isJudgeUnavailableReason } from "@/components/chat/segments/approval-card-disclosure";
import {
  ApprovalCallDetails,
  BrowserApprovalBody,
  ApprovalDisplayFacts,
  JudgeReason,
  JudgeUnavailableLine,
  PostApprovalDetails,
} from "@/components/chat/segments/composer-slot-approval-queue";
import { AnsweredAbove } from "@/components/chat/segments/answered-above";
import { useOpenSettingsOnChatHost } from "@/components/chat/segments/use-open-settings-on-chat-host";
import { useApprovalSettingsReach } from "@/components/chat/segments/use-approval-settings-reach";
import { FileEditApprovalDetails } from "@/components/chat/segments/composer-slot-file-edit-approval-queue";
import {
  RequestSettlementAttribution,
  SettledFacts,
  UndeliveredNotice,
} from "@/components/chat/segments/request-question-card";
import { RequestChangeCard } from "@/components/chat/segments/request-change-card";
import {
  changePost,
  denialNote,
  listeningAsk,
  permissionApprovalSubject,
  permissionKind,
  listeningVolume,
  requestCardFindUnitId,
  toolPermissionText,
  type PermissionSubject,
  type ToolPermissionText,
} from "@/components/chat/segments/request-card-text";
import { RequestAsker } from "@/components/chat/segments/request-asker";
import { RelayedPermissionSource } from "@/components/chat/segments/relayed-permission-source";
import {
  useRequestAnswerDownLink,
  useSettler,
} from "@/components/chat/segments/request-answer-links";
import {
  RequestAsk,
  RequestCommand,
  RequestShell,
  RequestWhy,
} from "@/components/chat/segments/request-shell";
import {
  listeningLook,
  permissionLook,
  REQUEST_END_TARGET,
  REQUEST_PRIMARY_TARGET,
  REQUEST_TARGET,
} from "@/components/chat/segments/request-look";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import {
  updateRequestDraft,
  useRequestSession,
  type RequestSession,
} from "@/components/chat/segments/use-request-session";
import {
  useRequestJump,
  useScopedChatSession,
} from "@/components/chat/use-open-chat-requests";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { mentionRootsFromWorktreeBinding } from "@/hooks/composer/use-workspace-mention-roots";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  allowRuleDraftSettings,
  autoModeRuleDisplayName,
  autoModeRuleDraftAction,
  autoModeRuleDraftWorkspace,
} from "@/lib/auto-mode/auto-mode-rule-copy";
import { deriveToolInputSummary } from "@/lib/segment-summary";
import { shownPath } from "@traycer/protocol/host/agent/gui/path-display";
import type { RequestDecision } from "@/stores/chats/chat-session-store";
import type { ApprovalSegment } from "@/stores/composer/chat-store";
import { useCardFind } from "@/stores/chats/chat-find-force-store-context";
import { cn } from "@/lib/utils";

type PermissionRequest = Extract<ChatRequest, { kind: "permission" }>;
type PermissionApproval = PermissionRequest["payload"]["approval"];

/**
 * The subject with each edited path shown under the chat's workspace folder;
 * the live card's paths win while the request is on the stream.
 */
function withShownPaths(
  subject: PermissionSubject,
  approval: PermissionApproval | null,
  worktreeBinding: RequestSession<"permission">["worktreeBinding"],
): PermissionSubject {
  if (subject.kind !== "fileEdit") return subject;
  const roots = mentionRootsFromWorktreeBinding(worktreeBinding);
  const paths =
    approval?.kind === "fileEdit" ? approval.card.paths : subject.paths;
  return { ...subject, paths: paths.map((path) => shownPath(path, roots)) };
}

/** The child agent a request in its parent's chat is for. */
export interface ChildAgentLink {
  readonly name: string;
  readonly onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
}

interface PermissionCardProps {
  readonly subject: PermissionSubject;
  readonly stamp: ChatRequestStamp;
  readonly forChild: ChildAgentLink | null;
}

interface PermissionDisplay {
  readonly subject: PermissionSubject;
  readonly approval: PermissionApproval | null;
  readonly relayedSource: RelayedChatPermission["source"] | null;
}

function isOwnListening(
  subject: PermissionSubject,
  relayedSource: PermissionDisplay["relayedSource"],
): boolean {
  return subject.kind === "listening" && relayedSource === null;
}

function permissionDisplay(
  subject: PermissionSubject,
  session: RequestSession<"permission">,
): PermissionDisplay {
  const relayed = session.live?.payload.relayed;
  if (relayed !== undefined) {
    const { approval, listening, source } = relayed;
    return {
      subject:
        listening === undefined
          ? permissionApprovalSubject(approval, approval.card.approvalId)
          : { kind: "listening", listening },
      approval,
      relayedSource: source,
    };
  }
  const approval = session.live?.payload.approval ?? null;
  return {
    subject: withShownPaths(subject, approval, session.worktreeBinding),
    approval,
    relayedSource: null,
  };
}

/**
 * A permission the agent asked for without stopping, drawn at the block that
 * carries its stamp. Open, it is the request shell, where the owner allows it
 * once, in this chat or from now on, or denies it with a note; settled, the
 * same bubble closed to one row, opening to the card frozen with the answer
 * marked. What it is
 * for comes from the block; the live request adds what only it has (the
 * scopes it may be allowed for, the judge's reason, when it was asked, a
 * settlement not yet delivered).
 *
 * One that asks before a change in one of the bot's services is another card
 * ({@link RequestChangeCard}).
 *
 * `forChild` names the child agent whose request this is when the card is
 * drawn in its parent's chat, under the child's chat scope, with the way to
 * open the child. A worker's own chat draws a line to that chat in the card's
 * place while it is open ({@link AnsweredAbove}).
 */
export function RequestPermissionCard(props: PermissionCardProps): ReactNode {
  const { stamp, forChild } = props;
  const session = useRequestSession(stamp.requestId, "permission");
  const open = stamp.settlement === null && session.settlement === null;
  const card = <PermissionCard {...props} session={session} />;
  return forChild === null ? (
    <AnsweredAbove waiting={open} kept={null}>
      {card}
    </AnsweredAbove>
  ) : (
    card
  );
}

function PermissionCard(
  props: PermissionCardProps & {
    readonly session: RequestSession<"permission">;
  },
): ReactNode {
  const { stamp, forChild, session } = props;
  const detailed = !useCourierSkin();
  const display = permissionDisplay(props.subject, session);
  const settlement = stamp.settlement ?? session.settlement;
  const relayed = session.live?.payload.relayed;
  const change =
    relayed === undefined
      ? (stamp.change ?? session.live?.payload.change)
      : relayed.change;
  if (change !== undefined) {
    const { relayedSource } = display;
    return (
      <RequestChangeCard
        requestId={stamp.requestId}
        change={change}
        post={changePost(change, display.subject)}
        line={
          relayed === undefined && props.subject.kind === "tool"
            ? props.subject.segment.connectorLine
            : undefined
        }
        settlement={settlement}
        session={session}
        aside={forChildAside(forChild)}
        confirmation={
          relayedSource === null
            ? undefined
            : {
                source: relayedSource,
                actions:
                  settlement === null
                    ? openPermissionActions({
                        ...display,
                        requestId: stamp.requestId,
                        session,
                        forChild,
                      })
                    : null,
              }
        }
      />
    );
  }
  if (settlement === null) {
    return (
      <OpenPermissionCard
        requestId={stamp.requestId}
        askedIn={stamp.answersEvent?.messageId ?? null}
        {...display}
        session={session}
        forChild={forChild}
        detailed={detailed}
      />
    );
  }
  return (
    <SettledPermissionCard
      requestId={stamp.requestId}
      {...display}
      settlement={settlement}
      session={session}
      detailed={detailed}
    />
  );
}

function forChildAside(forChild: ChildAgentLink | null): ReactNode {
  return forChild === null ? null : (
    <span className="min-w-0 truncate">For {forChild.name}</span>
  );
}

interface OpenPermissionCardProps extends PermissionDisplay {
  readonly requestId: string;
  /** The outside message that the request answers. */
  readonly askedIn: string | null;
  readonly session: RequestSession<"permission">;
  readonly forChild: ChildAgentLink | null;
  readonly detailed: boolean;
}

function openPermissionActions({
  requestId,
  session,
  forChild,
  subject,
  relayedSource,
}: Pick<
  OpenPermissionCardProps,
  "requestId" | "session" | "forChild" | "subject" | "relayedSource"
>): ReactNode {
  const live = session.live;
  if (live === null) return null;
  if (!session.isOwner) {
    return (
      <RequestWhy>
        Only {session.ownerName ?? "the chat owner"} can answer this.
      </RequestWhy>
    );
  }
  if (!session.supported) return null;
  const forListening = isOwnListening(subject, relayedSource);
  return forListening || relayedSource !== null ? (
    <BinaryPermissionActions
      requestId={requestId}
      session={session}
      forChild={forChild}
      denyLabel={forListening ? "Not now" : "Deny"}
    />
  ) : (
    <PermissionActions
      requestId={requestId}
      request={live}
      subject={subject}
      session={session}
      forChild={forChild}
    />
  );
}

function OpenPermissionCard(props: OpenPermissionCardProps): ReactNode {
  const { session, forChild, approval, relayedSource } = props;
  const live = session.live;
  const find = useCardFind(props.requestId);
  return (
    <RequestShell
      find={find}
      label="Permission request from the agent"
      kind={permissionKind(props.subject)}
      askedAt={live?.payload.approval.card.requestedAt ?? null}
      aside={forChildAside(forChild)}
      footer={openPermissionActions(props)}
      settled={null}
    >
      {relayedSource === null ? null : (
        <RelayedPermissionSource source={relayedSource} />
      )}
      <PermissionBody
        requestId={props.requestId}
        subject={props.subject}
        approval={approval}
        detailed={props.detailed}
      />
      {relayedSource === null ? (
        <>
          <RequestAsker messageId={props.askedIn} />
          {live === null ? null : (
            <LinkedRequestLine
              linkedRequestId={live.payload.linkedRequestId}
              canJump={forChild === null}
            />
          )}
        </>
      ) : null}
    </RequestShell>
  );
}

/** The decision a settled permission's frozen footer marks, if any. */
const CHOSEN_DECISION: Partial<
  Record<ChatRequestSettlement["outcome"], RequestDecision>
> = {
  allowedOnce: "allowOnce",
  allowedInChat: "allowInChat",
  allowedAlways: "allowAlways",
  denied: "deny",
};

function SettledPermissionCard(
  props: PermissionDisplay & {
    readonly requestId: string;
    readonly settlement: ChatRequestSettlement;
    readonly session: RequestSession<"permission">;
    readonly detailed: boolean;
  },
): ReactNode {
  const { subject, settlement, session, approval, relayedSource } = props;
  const forListening = isOwnListening(subject, relayedSource);
  const look = forListening
    ? listeningLook(settlement)
    : permissionLook(settlement);
  const summary = permissionSummary(subject);
  const savesRules = useHostSavesAllowRules();
  const outcomeSentence =
    relayedSource === null
      ? permissionOutcomeLine(settlement.outcome, subject, savesRules)
      : null;
  const chosen = CHOSEN_DECISION[settlement.outcome] ?? null;
  const answerLink = useRequestAnswerDownLink(props.requestId, settlement);
  const find = useCardFind(props.requestId);
  const note = denialNote(settlement);
  const theirs = useSettler(settlement) === "other";
  return (
    <RequestShell
      find={find}
      label="Permission request from the agent"
      kind={permissionKind(subject)}
      askedAt={null}
      aside={null}
      settled={{
        icon: look.icon,
        tone: look.tone,
        verdict: look.verdict,
        subject: summary.text,
        mono: summary.mono,
        at: settlement.at,
        answerLink,
        notice: (
          <>
            <RequestSettlementAttribution
              settlement={settlement}
              session={session}
            />
            <UndeliveredNotice
              requestId={props.requestId}
              undelivered={session.live !== null}
              session={session}
            />
          </>
        ),
        facts: props.detailed ? (
          <SettledFacts settlement={settlement} session={session} />
        ) : null,
      }}
      footer={
        forListening || relayedSource !== null ? (
          <BinaryPermissionChoices
            chosen={chosen}
            actions={null}
            denyLabel={forListening ? "Not now" : "Deny"}
          />
        ) : (
          <PermissionChoices
            // The scopes it was offered are the live request's; once that is
            // gone the card shows the one every card offers, plus the answer
            // the person took.
            scopes={session.live?.payload.allowScopes ?? ONCE_ONLY}
            actions={null}
            chosen={chosen}
          />
        )
      }
    >
      {relayedSource === null ? null : (
        <RelayedPermissionSource source={relayedSource} />
      )}
      <PermissionBody
        requestId={props.requestId}
        subject={subject}
        approval={approval}
        detailed={props.detailed}
      />
      {note === null ? null : (
        <p className="m-0 break-words text-foreground/85">
          {session.isOwner && !theirs ? "Your note" : "Note"}:{" "}
          <span
            data-chat-find-unit={requestCardFindUnitId(props.requestId, "note")}
          >
            {note}
          </span>
        </p>
      )}
      {outcomeSentence === null ? null : (
        <RequestWhy>{outcomeSentence}</RequestWhy>
      )}
    </RequestShell>
  );
}

/**
 * An allow in this chat also covers the chat that started it and every agent
 * under that one, when the host knows the folder the call runs in; for an
 * agent whose folder it cannot know, only this chat. The request does not say
 * which, so the card says "may".
 */
const FAMILY_REACH = "Agents working with it may not be asked either.";

/**
 * Whether this chat's host saves "Always allow" as a repo rule. A host that
 * predates rules (no `permissionAllows.removeRule`) turns it into a pass for
 * this chat only. Fails closed: unknown reads as the older host.
 */
function useHostSavesAllowRules(): boolean {
  const scope = useChatAttachmentScope();
  return useHostSupportsMethod(
    scope?.hostId ?? null,
    "permissionAllows.removeRule",
  );
}

/**
 * The sentence in a frozen card, when the verdict alone does not say what the
 * answer means for the call.
 */
function permissionOutcomeLine(
  outcome: ChatRequestSettlement["outcome"],
  subject: PermissionSubject,
  savesRules: boolean,
): string | null {
  if (subject.kind === "listening") return null;
  const edit = subject.kind === "fileEdit";
  switch (outcome) {
    case "allowedInChat":
      return edit
        ? `The agent can make this edit again in this chat without asking. ${FAMILY_REACH}`
        : `The agent can run this again in this chat without asking. ${FAMILY_REACH}`;
    case "allowedAlways":
      if (!savesRules) {
        return edit
          ? "The agent can make this edit again in this chat without asking."
          : "The agent can run this again in this chat without asking.";
      }
      return "The agent can do this in this repo from now on without asking.";
    case "autoAllowed":
      return "Full access was on, so it ran without asking.";
    case "denied":
      return edit ? "The edit was not made." : "It did not run.";
    case "withdrawn":
      return "The agent no longer needs this. It did not run.";
    default:
      return null;
  }
}

/**
 * What a permission was for: a shell call's whole command, an edit's paths,
 * a place and its level, a post's question, or a call's name and input. The
 * line cuts it; an opened line shows it whole.
 */
function permissionSummary(subject: PermissionSubject): {
  readonly text: string;
  readonly mono: boolean;
} {
  if (subject.kind === "fileEdit") {
    return {
      text: fileEditPathSummary(subject.operation, subject.paths),
      mono: false,
    };
  }
  if (subject.kind === "listening") {
    return { text: listeningAsk(subject.listening), mono: false };
  }
  const { segment } = subject;
  if (segment.inputDetail?.kind === "command") {
    return { text: segment.inputDetail.command, mono: true };
  }
  const post = askedPost(segment.toolName, segment.description);
  if (post !== null) return { text: post.question, mono: false };
  const text =
    toolHeaderLine(
      segment.toolName,
      segment.inputSummary,
      segment.inputDetail,
    ) ??
    (segment.toolName === null ? null : bareToolName(segment.toolName)) ??
    segment.description ??
    "Permission";
  return { text, mono: true };
}

/** What a permission's shell says, by what it is for. */
function PermissionBody(props: {
  readonly requestId: string;
  readonly subject: PermissionSubject;
  readonly approval: PermissionApproval | null;
  readonly detailed: boolean;
}): ReactNode {
  const { requestId, subject, approval, detailed } = props;
  switch (subject.kind) {
    case "fileEdit":
      return (
        <FileEditPermissionBody
          requestId={requestId}
          subject={subject}
          card={approval?.kind === "fileEdit" ? approval.card : null}
          detailed={detailed}
        />
      );
    case "listening": {
      const volume = listeningVolume(subject.listening);
      return (
        <RequestAsk>
          <span data-chat-find-unit={requestCardFindUnitId(requestId, "asked")}>
            {listeningAsk(subject.listening)}
          </span>
          {volume.length === 0 ? null : (
            <span className="font-normal text-muted-foreground">
              {" "}
              · {volume}
            </span>
          )}
        </RequestAsk>
      );
    }
    case "tool":
      return (
        <ToolPermissionBody
          requestId={requestId}
          segment={subject.segment}
          approval={approval}
          detailed={detailed}
        />
      );
  }
}

/** An edit's shell body: what it asks, and the files it touches. */
function FileEditPermissionBody(props: {
  readonly requestId: string;
  readonly subject: Extract<PermissionSubject, { kind: "fileEdit" }>;
  /** The live request's card, while it is on the stream. */
  readonly card: ChatFileEditApprovalState | null;
  readonly detailed: boolean;
}): ReactNode {
  const { subject, card } = props;
  return (
    <>
      <RequestAsk>
        {card === null
          ? fileEditPathSummary(subject.operation, subject.paths)
          : fileEditApprovalHeading(card)}
      </RequestAsk>
      <FileEditApprovalDetails
        toolName={card?.toolName ?? null}
        operation={subject.operation}
        headline={null}
        paths={subject.paths}
        pathsFindUnitId={requestCardFindUnitId(props.requestId, "details")}
        displayFacts={props.detailed ? (card?.displayFacts ?? []) : []}
      />
    </>
  );
}

/**
 * A call's shell body: what the agent asks to do, the command whole, and why
 * it was asked. The detailed view adds the judge's rule and the provider's
 * facts.
 */
function ToolPermissionBody(props: {
  readonly requestId: string;
  readonly segment: ApprovalSegment;
  /** The live request's card, while it is on the stream. */
  readonly approval: PermissionApproval | null;
  readonly detailed: boolean;
}): ReactNode {
  const { approval, detailed } = props;
  const card = approval?.kind === "tool" ? approval.card : null;
  const browser = browserApproval(card);
  if (browser)
    return (
      <BrowserPermission
        card={browser.card}
        browser={browser}
        segment={props.segment}
      />
    );
  const displayFacts = card?.displayFacts ?? [];
  const connector = card === null ? null : connectorApproval(card);
  const facts =
    displayFacts.length > 0 ? (
      <ApprovalDisplayFacts facts={displayFacts} />
    ) : null;
  const judge = card?.reason ? (
    <PermissionJudgeReason
      reason={card.reason}
      hideDefaultRule={false}
      detailed={detailed || connector !== null}
    />
  ) : null;
  if (card && connector)
    return (
      <ConnectorApprovalBody key={card.approvalId} card={card} call={connector}>
        {facts}
        {judge}
      </ConnectorApprovalBody>
    );
  return (
    <>
      <ToolPermissionAsk
        requestId={props.requestId}
        text={toolPermissionText(
          props.segment,
          approval?.card.toolName ?? null,
        )}
      />
      {detailed ? facts : null}
      {judge}
    </>
  );
}

function BrowserPermission(props: {
  readonly card: ChatApprovalState;
  readonly browser: BrowserApproval;
  readonly segment: ApprovalSegment;
}) {
  const { card, browser } = props;
  return (
    <>
      <BrowserApprovalBody
        browser={browser}
        detail={
          props.segment.inputDetail ??
          deriveToolInputDetail(card.toolName, card.input)
        }
      />
      {browser.facts.length ? (
        <ApprovalDisplayFacts facts={browser.facts} />
      ) : null}
      {card.reason ? (
        <PermissionJudgeReason
          reason={card.reason}
          detailed
          hideDefaultRule={browser.hideDefaultRule}
        />
      ) : null}
    </>
  );
}

/**
 * What a call asks, and its input as the shell shows it: a command whole in
 * the mono block; any other call by its name, with the body the blocking
 * approval card draws for its input.
 */
function ToolPermissionAsk(props: {
  readonly requestId: string;
  readonly text: ToolPermissionText;
}): ReactNode {
  const { requestId, text } = props;
  const asked = requestCardFindUnitId(requestId, "asked");
  switch (text.kind) {
    case "command":
      return (
        <>
          <RequestAsk>
            {text.isShellCall ? "Run this command?" : "Allow this?"}
          </RequestAsk>
          <div data-chat-find-unit={asked}>
            <RequestCommand command={text.command} />
          </div>
        </>
      );
    case "description":
      return (
        <RequestAsk>
          {text.description === null ? (
            "Allow this?"
          ) : (
            <span data-chat-find-unit={asked}>{text.description}</span>
          )}
        </RequestAsk>
      );
    case "post":
      return (
        <>
          <RequestAsk>
            <span data-chat-find-unit={asked}>{text.post.question}</span>
          </RequestAsk>
          <div
            data-chat-find-unit={requestCardFindUnitId(requestId, "details")}
            className="flex min-w-0 flex-col gap-2"
          >
            <PostApprovalDetails post={text.post} input={text.input} />
          </div>
        </>
      );
    case "call":
      return (
        <>
          <RequestAsk>
            Use <span data-chat-find-unit={asked}>{text.name}</span>?
          </RequestAsk>
          <div
            data-chat-find-unit={requestCardFindUnitId(requestId, "details")}
            className="flex min-w-0 flex-col gap-2"
          >
            <ApprovalCallDetails toolName={null} text={text.input} />
          </div>
        </>
      );
  }
}

/**
 * Why it was asked. The detailed view shows the judge's whole reason with its
 * rule, without its own "Allow from now on…" link (the footer's "Always allow"
 * covers the call); the focused view the reason alone, whole.
 */
function PermissionJudgeReason(props: {
  readonly reason: ChatApprovalReason;
  readonly hideDefaultRule: boolean;
  readonly detailed: boolean;
}): ReactNode {
  const openSettingsOnHost = useOpenSettingsOnChatHost();
  const { canOpenJudge } = useApprovalSettingsReach();
  if (props.detailed) {
    return (
      <JudgeReason
        reason={props.reason}
        hideDefaultRule={props.hideDefaultRule}
        ruleDraftAction={null}
        ruleDraftWorkspace={{ remote: null, branch: null }}
        canDraftRule={false}
        canOpenJudge={canOpenJudge}
        onOpenSettings={openSettingsOnHost}
      />
    );
  }
  if (!hasJudgeReason(props.reason.text)) return null;
  if (isJudgeUnavailableReason(props.reason.text)) {
    return (
      <JudgeUnavailableLine
        text={props.reason.text}
        canOpenJudge={canOpenJudge}
        onOpenSettings={openSettingsOnHost}
      />
    );
  }
  return <RequestWhy>{props.reason.text}</RequestWhy>;
}

/**
 * One line when the agent asked again in another way while an earlier request
 * is still open, with the jump to that one. A child's card in its parent's
 * chat has no such card to land on, so it keeps the line only.
 */
function LinkedRequestLine(props: {
  readonly linkedRequestId: string | null;
  readonly canJump: boolean;
}): ReactNode {
  const store = useScopedChatSession();
  const linkedBlockId = useStore(
    store,
    (state) =>
      state.pendingRequests.find(
        (request) =>
          request.id === props.linkedRequestId && request.settlement === null,
      )?.blockId ?? null,
  );
  const jumpToBlock = useRequestJump();
  if (linkedBlockId === null) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-ui-xs text-warning-foreground">
      <span className="min-w-0">
        This looks like another way to do something you have not answered yet.
      </span>
      {props.canJump ? (
        <Button
          type="button"
          size="xs"
          variant="warning-ghost"
          onClick={() => jumpToBlock(linkedBlockId)}
        >
          Show it
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The owner's answers, as the request's scopes allow them. "Allow in this
 * chat" says what it covers before it is sent, and a denial may carry a note.
 * On a phone "Allow once" leads, full width, and every target is 44px tall.
 */
function PermissionActions(props: {
  readonly requestId: string;
  readonly request: PermissionRequest;
  readonly subject: PermissionSubject;
  readonly session: RequestSession<"permission">;
  readonly forChild: ChildAgentLink | null;
}): ReactNode {
  const canStart = useCanStartRowAction();
  const { requestId, request, subject, session, forChild } = props;
  const [confirmingChat, setConfirmingChat] = useState(false);
  // Kept with the request, not the card: the reason survives the card giving
  // way to a list or to another request.
  const denyDraft = session.draft === null ? null : session.draft.denial;
  const note = denyDraft === null ? "" : denyDraft.note;
  const setDenial = (next: Partial<NonNullable<typeof denyDraft>>): void => {
    updateRequestDraft(requestId, (current) => ({
      ...current,
      denial: { ...current.denial, ...next },
    }));
  };
  const [pressed, setPressed] = useState<RequestDecision | null>(null);
  const noteId = useId();
  const savesRules = useHostSavesAllowRules();
  const openSettingsOnHost = useOpenSettingsOnChatHost();
  const { canDraftRule } = useApprovalSettingsReach();
  // Each step unmounts the one before it, and the button pressed with it: the
  // step that mounts takes focus, and going back to the choice returns it to
  // the button that left it.
  const returnTo = useRef<"chat" | "deny" | null>(null);
  const takeFocus = useCallback((node: HTMLElement | null) => {
    node?.focus({ preventScroll: true });
  }, []);
  // Only from the Deny just pressed: a card drawn again with its reason still
  // open leaves focus where it is.
  const denyPressed = useRef(false);
  const takeFocusFromDeny = useCallback((node: HTMLElement | null) => {
    if (node === null || !denyPressed.current) return;
    denyPressed.current = false;
    node.focus({ preventScroll: true });
  }, []);
  const returnFocus = (to: "chat" | "deny") => (node: HTMLElement | null) => {
    if (node === null || returnTo.current !== to) return;
    returnTo.current = null;
    node.focus({ preventScroll: true });
  };
  const backToChoice = (from: "chat" | "deny"): void => {
    returnTo.current = from;
    if (from === "chat") setConfirmingChat(false);
    else setDenial({ open: false });
  };
  const scopes = request.payload.allowScopes;
  const target = request.payload.approval;
  const connector =
    target.kind === "tool" ? connectorApproval(target.card) : null;
  const decide = (decision: RequestDecision, withNote: string | null): void => {
    if (!canStart()) return;
    setPressed(decision);
    session.decideRequest(requestId, decision, withNote);
  };
  const spinner = (decision: RequestDecision): ReactNode =>
    session.busy && pressed === decision ? (
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant={undefined}
      />
    ) : null;
  // A host that saves no rules keeps only a chat pass, so the lasting part is
  // the account rule drafted in Settings for the person to save.
  const allowAlways = (): void => {
    if (!canStart()) return;
    const approval = request.payload.approval;
    const reason = approval.kind === "tool" ? approval.card.reason : null;
    if (
      !savesRules &&
      canDraftRule &&
      approval.kind === "tool" &&
      reason?.tier === "soft"
    ) {
      const action = autoModeRuleDraftAction({
        inputSummary: deriveToolInputSummary(
          approval.card.toolName,
          approval.card.input,
        ),
        toolName: approval.card.toolName,
      });
      if (action !== null) {
        openSettingsOnHost(
          allowRuleDraftSettings({
            ruleName: autoModeRuleDisplayName(reason.rule),
            action,
            workspace: autoModeRuleDraftWorkspace(session.worktreeBinding),
          }),
        );
      }
    }
    decide("allowAlways", null);
  };
  if (confirmingChat) {
    let covers = "run this same call";
    if (subject.kind === "fileEdit") {
      covers =
        subject.paths.length === 1
          ? `edit ${subject.paths[0]}`
          : "edit these files";
    }
    return (
      <div className="flex w-full min-w-0 flex-col gap-2">
        <p className="m-0 text-foreground/85">
          The agent can {covers} again in this chat without asking.{" "}
          {FAMILY_REACH}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            ref={takeFocus}
            type="button"
            size="sm"
            variant="default"
            className={REQUEST_PRIMARY_TARGET}
            disabled={session.busy}
            onClick={() => decide("allowInChat", null)}
          >
            Allow in this chat
            {spinner("allowInChat")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={REQUEST_END_TARGET}
            disabled={session.busy}
            onClick={() => backToChoice("chat")}
          >
            Back
          </Button>
        </div>
      </div>
    );
  }
  if (denyDraft?.open === true) {
    const trimmed = note.trim();
    return (
      <form
        className="flex w-full min-w-0 flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!session.busy) {
            decide("deny", trimmed.length === 0 ? null : trimmed);
          }
        }}
      >
        <label htmlFor={noteId} className="text-ui-xs text-muted-foreground">
          Tell the agent why (optional)
        </label>
        <Input
          variant="inset"
          id={noteId}
          data-request-deny-note=""
          ref={takeFocusFromDeny}
          value={note}
          disabled={session.busy}
          onChange={(event) => setDenial({ note: event.target.value })}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            // Escape leaves the note, and nothing around the card sees it.
            event.preventDefault();
            event.stopPropagation();
            backToChoice("deny");
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            size="sm"
            variant="destructive"
            className={REQUEST_PRIMARY_TARGET}
            disabled={session.busy}
          >
            {connector === null ? "Deny" : denial(connector.action)}
            {spinner("deny")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={REQUEST_END_TARGET}
            disabled={session.busy}
            onClick={() => backToChoice("deny")}
          >
            Cancel
          </Button>
        </div>
      </form>
    );
  }
  return (
    <PermissionChoices
      scopes={scopes}
      connector={connector}
      browserOnce={
        target.kind === "tool" &&
        scopes.length === 1 &&
        browserApproval(target.card) !== null
      }
      chosen={null}
      actions={{
        busy: session.busy,
        spinner,
        onAllowOnce: () => decide("allowOnce", null),
        onChooseChat: () => {
          if (canStart()) setConfirmingChat(true);
        },
        onAllowAlways: allowAlways,
        onChooseDeny: () => {
          if (!canStart()) return;
          denyPressed.current = true;
          setDenial({ open: true });
        },
        chatRef: returnFocus("chat"),
        denyRef: returnFocus("deny"),
        forChild,
      }}
    />
  );
}

function BinaryPermissionActions(props: {
  readonly requestId: string;
  readonly session: RequestSession<"permission">;
  readonly forChild: ChildAgentLink | null;
  readonly denyLabel: BinaryPermissionDenyLabel;
}): ReactNode {
  const canStart = useCanStartRowAction();
  const { requestId, session, forChild } = props;
  const [pressed, setPressed] = useState<BinaryPermissionDecision | null>(null);
  return (
    <>
      <BinaryPermissionChoices
        chosen={null}
        denyLabel={props.denyLabel}
        actions={{
          pressed: session.busy ? pressed : null,
          busy: session.busy,
          decide: (decision) => {
            if (!canStart()) return;
            setPressed(decision);
            session.decideRequest(requestId, decision, null);
          },
        }}
      />
      <OpenChildButton forChild={forChild} />
    </>
  );
}

type BinaryPermissionDecision = Extract<RequestDecision, "allowOnce" | "deny">;
type BinaryPermissionDenyLabel = "Deny" | "Not now";

const BINARY_PERMISSION_CHOICES: ReadonlyArray<{
  readonly decision: BinaryPermissionDecision;
  readonly variant: "default" | "ghost";
  readonly place: string;
}> = [
  {
    decision: "allowOnce",
    variant: "default",
    place: REQUEST_PRIMARY_TARGET,
  },
  {
    decision: "deny",
    variant: "ghost",
    place: REQUEST_TARGET,
  },
];

/** The two answers. Frozen (`actions` null), the one chosen keeps its weight. */
function BinaryPermissionChoices(props: {
  readonly chosen: RequestDecision | null;
  readonly denyLabel: BinaryPermissionDenyLabel;
  readonly actions: {
    readonly busy: boolean;
    readonly pressed: BinaryPermissionDecision | null;
    readonly decide: (decision: BinaryPermissionDecision) => void;
  } | null;
}): ReactNode {
  const { chosen, actions, denyLabel } = props;
  return BINARY_PERMISSION_CHOICES.map(({ decision, variant, place }) => (
    <Button
      key={decision}
      type="button"
      size="sm"
      variant={variant}
      className={cn(place, chosen === decision && "disabled:opacity-100")}
      disabled={actions === null || actions.busy}
      onClick={actions === null ? undefined : () => actions.decide(decision)}
    >
      {chosen === decision ? <Check aria-hidden /> : null}
      {decision === "allowOnce" ? "Allow" : denyLabel}
      {actions?.pressed === decision ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
    </Button>
  ));
}

export function OpenChildButton(props: {
  readonly forChild: ChildAgentLink | null;
}): ReactNode {
  const { forChild } = props;
  if (forChild === null) return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="link"
      className={REQUEST_TARGET}
      onClick={forChild.onOpen}
    >
      <span className="min-w-0 wrap-anywhere">Open {forChild.name}</span>
    </Button>
  );
}

type AllowScope = PermissionRequest["payload"]["allowScopes"][number];
const ONCE_ONLY: ReadonlyArray<AllowScope> = ["once"];

/** What the open card's answers do; `null` on a frozen card. */
interface PermissionChoiceActions {
  readonly busy: boolean;
  readonly spinner: (decision: RequestDecision) => ReactNode;
  readonly onAllowOnce: () => void;
  readonly onChooseChat: () => void;
  readonly onAllowAlways: () => void;
  readonly onChooseDeny: () => void;
  readonly chatRef: (node: HTMLElement | null) => void;
  readonly denyRef: (node: HTMLElement | null) => void;
  readonly forChild: ChildAgentLink | null;
}

/**
 * The answers a permission offers, in their places. Open, they act; frozen
 * (`actions` null), every one is disabled and the one the person chose keeps
 * its full weight with a check, a denial reading "Denied".
 */
function PermissionChoices(props: {
  readonly connector?: ConnectorApproval | null;
  readonly browserOnce?: boolean;
  readonly scopes: ReadonlyArray<AllowScope>;
  readonly actions: PermissionChoiceActions | null;
  readonly chosen: RequestDecision | null;
}): ReactNode {
  const { scopes, actions, chosen } = props;
  const disabled = actions === null || actions.busy;
  const denyLabel = props.connector ? denial(props.connector.action) : "Deny…";
  const allows = ALLOW_CHOICES.filter(
    (choice) => scopes.includes(choice.scope) || chosen === choice.decision,
  );
  return (
    <>
      {allows.map((choice) => (
        <PermissionChoice
          key={choice.scope}
          decision={choice.decision}
          label={
            choice.decision === "allowOnce"
              ? (props.connector?.action ??
                (props.browserOnce ? "Allow" : choice.label))
              : choice.label
          }
          chosen={chosen}
          disabled={disabled}
          actions={actions}
        />
      ))}
      <OpenChildButton forChild={actions?.forChild ?? null} />
      <PermissionChoice
        decision="deny"
        label={chosen === "deny" ? "Denied" : denyLabel}
        chosen={chosen}
        disabled={disabled}
        actions={actions}
      />
    </>
  );
}

const ALLOW_CHOICES: ReadonlyArray<{
  readonly scope: AllowScope;
  readonly decision: RequestDecision;
  readonly label: string;
}> = [
  { scope: "once", decision: "allowOnce", label: "Allow once" },
  { scope: "chat", decision: "allowInChat", label: "Allow in this chat" },
  { scope: "always", decision: "allowAlways", label: "Always allow" },
];

/** Each answer's look and place in the footer. */
const CHOICE_PLACE: Record<
  RequestDecision,
  { readonly variant: "default" | "outline" | "ghost"; readonly place: string }
> = {
  allowOnce: { variant: "default", place: REQUEST_PRIMARY_TARGET },
  allowInChat: { variant: "outline", place: REQUEST_TARGET },
  allowAlways: { variant: "outline", place: REQUEST_TARGET },
  deny: { variant: "ghost", place: REQUEST_END_TARGET },
};

/** What each answer's button does on the open card. */
const CHOICE_ACTION: Record<
  RequestDecision,
  (actions: PermissionChoiceActions) => () => void
> = {
  allowOnce: (actions) => actions.onAllowOnce,
  allowInChat: (actions) => actions.onChooseChat,
  allowAlways: (actions) => actions.onAllowAlways,
  deny: (actions) => actions.onChooseDeny,
};

/** One answer's button; the chosen one on a frozen card keeps its weight. */
function PermissionChoice(props: {
  readonly decision: RequestDecision;
  readonly label: string;
  readonly chosen: RequestDecision | null;
  readonly disabled: boolean;
  readonly actions: PermissionChoiceActions | null;
}): ReactNode {
  const { decision, actions } = props;
  const isChosen = props.chosen === decision;
  const { variant, place } = CHOICE_PLACE[decision];
  // The two buttons a step returns focus to when it goes back to the choice.
  let ref: ((node: HTMLElement | null) => void) | undefined;
  if (decision === "allowInChat") ref = actions?.chatRef;
  if (decision === "deny") ref = actions?.denyRef;
  return (
    <Button
      ref={ref}
      type="button"
      size="sm"
      variant={variant}
      className={cn(place, isChosen && "disabled:opacity-100")}
      disabled={props.disabled}
      onClick={actions === null ? undefined : CHOICE_ACTION[decision](actions)}
    >
      {isChosen ? <Check aria-hidden /> : null}
      {props.label}
      {actions?.spinner(decision)}
    </Button>
  );
}
