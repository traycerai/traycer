import {
  useCallback,
  useId,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import type {
  ChatApprovalReason,
  ChatFileEditApprovalState,
  ChatRequest,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { toolHeaderLine } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import { bareToolName } from "@traycer/protocol/host/agent/gui/activity-step-label";
import type {
  ChatRequestSettlement,
  ChatRequestStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import {
  approvalCardText,
  fileEditApprovalHeading,
  fileEditPathSummary,
  nameIsWholeInput,
} from "@/components/chat/segments/approval-text";
import { isJudgeUnavailableReason } from "@/components/chat/segments/approval-card-disclosure";
import {
  ApprovalCallDetails,
  ApprovalDisplayFacts,
  JudgeReason,
  JudgeUnavailableLine,
} from "@/components/chat/segments/composer-slot-approval-queue";
import { useApprovalSettingsReach } from "@/components/chat/segments/use-approval-settings-reach";
import { ApprovalInput } from "@/components/chat/segments/approval-segment";
import { FileEditApprovalDetails } from "@/components/chat/segments/composer-slot-file-edit-approval-queue";
import {
  SettledFacts,
  UndeliveredNotice,
} from "@/components/chat/segments/request-question-card";
import {
  OutcomeLine,
  RequestAsk,
  RequestCommand,
  RequestShell,
  RequestWhy,
} from "@/components/chat/segments/request-shell";
import {
  outcomeLook,
  REQUEST_END_TARGET,
  REQUEST_PRIMARY_TARGET,
  REQUEST_TARGET,
} from "@/components/chat/segments/request-look";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import {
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
import {
  allowRuleDraftSettings,
  autoModeRuleDisplayName,
  autoModeRuleDraftAction,
  autoModeRuleDraftWorkspace,
} from "@/lib/auto-mode/auto-mode-rule-copy";
import { shownPath } from "@/lib/path-display";
import { deriveToolInputSummary } from "@/lib/segment-summary";
import type { RequestDecision } from "@/stores/chats/chat-session-store";
import type { ApprovalSegment } from "@/stores/composer/chat-store";
import type { TabHostSettingsOpts } from "@/stores/tabs/system-overlay-types";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

type PermissionRequest = Extract<ChatRequest, { kind: "permission" }>;
type PermissionApproval = PermissionRequest["payload"]["approval"];

/**
 * What a permission is for, as the transcript records it: a tool call, at its
 * approval block, or a file edit, at its stamped `file_change` row with the
 * paths of the rows folded into it. A child's request in its parent's chat
 * has no block and passes the live card's.
 */
export type PermissionSubject =
  | { readonly kind: "tool"; readonly segment: ApprovalSegment }
  | {
      readonly kind: "fileEdit";
      readonly paths: ReadonlyArray<string>;
      readonly operation: string;
    };

/**
 * The subject with each edited path shown under the chat's workspace folder;
 * the live card's paths win while the request is on the stream.
 */
function withShownPaths(
  subject: PermissionSubject,
  approval: PermissionApproval | null,
  worktreeBinding: RequestSession<"permission">["worktreeBinding"],
): PermissionSubject {
  if (subject.kind === "tool") return subject;
  const roots = mentionRootsFromWorktreeBinding(worktreeBinding);
  const paths =
    approval?.kind === "fileEdit" ? approval.card.paths : subject.paths;
  return { ...subject, paths: paths.map((path) => shownPath(path, roots)) };
}

/** The child agent a request in its parent's chat is for. */
interface ChildAgentLink {
  readonly name: string;
  readonly onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
}

/**
 * A permission the agent asked for without stopping, drawn at the block that
 * carries its stamp. Open, it is the request shell, where the owner allows it
 * once, in this chat or from now on, or denies it with a note; settled, it is
 * one line that opens downward to the call and what became of it. What it is
 * for comes from the block; the live request adds what only it has (the
 * scopes it may be allowed for, the judge's reason, when it was asked, a
 * settlement not yet delivered).
 *
 * `forChild` names the child agent whose request this is when the card is
 * drawn in its parent's chat, under the child's chat scope, with the way to
 * open the child.
 */
export function RequestPermissionCard(props: {
  readonly subject: PermissionSubject;
  readonly stamp: ChatRequestStamp;
  readonly forChild: ChildAgentLink | null;
}): ReactNode {
  const { stamp, forChild } = props;
  const session = useRequestSession(stamp.requestId, "permission");
  const detailed = !useCourierSkin();
  const live = session.live;
  const approval = live?.payload.approval ?? null;
  const subject = withShownPaths(
    props.subject,
    approval,
    session.worktreeBinding,
  );
  const settlement = live?.settlement ?? stamp.settlement;
  if (settlement === null) {
    return (
      <OpenPermissionCard
        requestId={stamp.requestId}
        subject={subject}
        session={session}
        forChild={forChild}
        detailed={detailed}
      />
    );
  }
  return (
    <SettledPermissionLine
      requestId={stamp.requestId}
      subject={subject}
      settlement={settlement}
      session={session}
      detailed={detailed}
    />
  );
}

function OpenPermissionCard(props: {
  readonly requestId: string;
  readonly subject: PermissionSubject;
  readonly session: RequestSession<"permission">;
  readonly forChild: ChildAgentLink | null;
  readonly detailed: boolean;
}): ReactNode {
  const { session, forChild } = props;
  const live = session.live;
  let answer: ReactNode = null;
  if (live !== null && !session.isOwner) {
    answer = (
      <RequestWhy>
        Only {session.ownerName ?? "the chat owner"} can answer this.
      </RequestWhy>
    );
  } else if (live !== null && session.supported) {
    answer = (
      <PermissionActions
        requestId={props.requestId}
        request={live}
        subject={props.subject}
        session={session}
        forChild={forChild}
      />
    );
  }
  const approval = live?.payload.approval ?? null;
  return (
    <RequestShell
      label="Permission request from the agent"
      kind="Permission"
      askedAt={approval?.card.requestedAt ?? null}
      aside={
        forChild === null ? null : (
          <span className="min-w-0 truncate">For {forChild.name}</span>
        )
      }
      footer={answer}
    >
      {props.subject.kind === "fileEdit" ? (
        <FileEditPermissionBody
          subject={props.subject}
          card={approval?.kind === "fileEdit" ? approval.card : null}
          detailed={props.detailed}
        />
      ) : (
        <ToolPermissionBody
          segment={props.subject.segment}
          approval={approval}
          detailed={props.detailed}
        />
      )}
      {live === null ? null : (
        <LinkedRequestLine
          linkedRequestId={live.payload.linkedRequestId}
          canJump={forChild === null}
        />
      )}
    </RequestShell>
  );
}

function SettledPermissionLine(props: {
  readonly requestId: string;
  readonly subject: PermissionSubject;
  readonly settlement: ChatRequestSettlement;
  readonly session: RequestSession<"permission">;
  readonly detailed: boolean;
}): ReactNode {
  const { subject, settlement, session } = props;
  const look = outcomeLook(settlement.outcome);
  const summary = permissionSummary(subject);
  const withdrawn = settlement.outcome === "withdrawn";
  const outcomeSentence = permissionOutcomeLine(settlement.outcome, subject);
  return (
    <OutcomeLine
      initiallyOpen={false}
      findUnitId={null}
      icon={look.icon}
      tone={look.tone}
      verdict={look.verdict}
      subject={summary.text}
      mono={summary.mono}
      at={settlement.at}
      details={
        <>
          {subject.kind === "fileEdit" ? (
            subject.paths.map((path) => (
              <RequestCommand key={path} command={path} faded={withdrawn} />
            ))
          ) : (
            <ApprovalInput
              inputDetail={subject.segment.inputDetail}
              summary={summary.text}
              faded={withdrawn}
            />
          )}
          {settlement.outcome === "denied" && settlement.note !== null ? (
            <p className="m-0 break-words text-foreground/85">
              {session.isOwner ? "Your note" : "Note"}: {settlement.note}
            </p>
          ) : null}
          {outcomeSentence === null ? null : (
            <RequestWhy>{outcomeSentence}</RequestWhy>
          )}
          {props.detailed ? (
            <SettledFacts settlement={settlement} session={session} />
          ) : null}
        </>
      }
      notice={
        <UndeliveredNotice
          requestId={props.requestId}
          undelivered={session.live !== null}
          session={session}
        />
      }
    />
  );
}

/**
 * The sentence under an opened line, when the verdict alone does not say what
 * the answer means for the call.
 */
function permissionOutcomeLine(
  outcome: ChatRequestSettlement["outcome"],
  subject: PermissionSubject,
): string | null {
  const edit = subject.kind === "fileEdit";
  switch (outcome) {
    case "allowedInChat":
      return edit
        ? "The agent can make this edit again in this chat without asking."
        : "The agent can run this again in this chat without asking.";
    case "allowedAlways":
      return "The agent can do this from now on without asking.";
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
 * or a call's name and input. The line cuts it; an opened line shows it whole.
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
  const { segment } = subject;
  if (segment.inputDetail?.kind === "command") {
    return { text: segment.inputDetail.command, mono: true };
  }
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

/** An edit's shell body: what it asks, and the files it touches. */
function FileEditPermissionBody(props: {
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
  readonly segment: ApprovalSegment;
  /** The live request's card, while it is on the stream. */
  readonly approval: PermissionApproval | null;
  readonly detailed: boolean;
}): ReactNode {
  const { approval, detailed } = props;
  const { title, details } = toolPermissionContent(props.segment, approval);
  const card = approval?.kind === "tool" ? approval.card : null;
  const displayFacts = card?.displayFacts ?? [];
  return (
    <>
      <RequestAsk>{title}</RequestAsk>
      {details}
      {detailed && displayFacts.length > 0 ? (
        <ApprovalDisplayFacts facts={displayFacts} />
      ) : null}
      {card === null || card.reason === null ? null : (
        <PermissionJudgeReason reason={card.reason} detailed={detailed} />
      )}
    </>
  );
}

interface PermissionContent {
  readonly title: string;
  readonly details: ReactNode;
}

/**
 * What a call asks, and its input as the shell shows it: a shell call's
 * command whole in the mono block; any other call by its name, with the body
 * the blocking approval card draws for its input.
 */
function toolPermissionContent(
  segment: ApprovalSegment,
  approval: PermissionApproval | null,
): PermissionContent {
  if (segment.inputDetail?.kind === "command") {
    return {
      title: "Run this command?",
      details: (
        <RequestCommand command={segment.inputDetail.command} faded={false} />
      ),
    };
  }
  const toolName = segment.toolName ?? approval?.card.toolName ?? null;
  if (toolName === null) {
    return { title: segment.description ?? "Allow this?", details: null };
  }
  const wholeInput = nameIsWholeInput(toolName, segment.inputDetail);
  if (wholeInput) {
    return {
      title: "Allow this?",
      details: <RequestCommand command={toolName} faded={false} />,
    };
  }
  const text = approvalCardText(
    toolName,
    segment.inputSummary,
    segment.description ?? "",
    segment.inputDetail,
  );
  return {
    title: `Use ${bareToolName(toolName)}?`,
    details: <ApprovalCallDetails toolName={null} text={text} />,
  };
}

/**
 * Why it was asked. The detailed view shows the judge's whole reason with its
 * rule, without its own "Allow from now on…" link (the footer's action of
 * that name drafts the same rule); the focused view the reason alone, whole.
 */
function PermissionJudgeReason(props: {
  readonly reason: ChatApprovalReason;
  readonly detailed: boolean;
}): ReactNode {
  const openSettingsOnHost = useOpenSettingsOnChatHost();
  const { canOpenJudge } = useApprovalSettingsReach();
  if (props.detailed) {
    return (
      <JudgeReason
        reason={props.reason}
        ruleDraftAction={null}
        ruleDraftWorkspace={{ remote: null, branch: null }}
        canDraftRule={false}
        canOpenJudge={canOpenJudge}
        onOpenSettings={openSettingsOnHost}
      />
    );
  }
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

/** Settings on this chat's machine: the rules it names are the ones it applies. */
function useOpenSettingsOnChatHost(): (opts: TabHostSettingsOpts) => void {
  const scope = useChatAttachmentScope();
  const { openSettings } = useSystemTabModalActions();
  return useCallback(
    (opts: TabHostSettingsOpts) => {
      if (scope === null) return;
      openSettings({ ...opts, hostId: scope.hostId });
    },
    [openSettings, scope],
  );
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
  const { requestId, request, subject, session, forChild } = props;
  const [step, setStep] = useState<"choose" | "confirmChat" | "denyNote">(
    "choose",
  );
  const [note, setNote] = useState("");
  const [pressed, setPressed] = useState<RequestDecision | null>(null);
  const noteId = useId();
  const openSettingsOnHost = useOpenSettingsOnChatHost();
  const { canDraftRule } = useApprovalSettingsReach();
  // Each step unmounts the one before it, and the button pressed with it: the
  // step that mounts takes focus, and going back to the choice returns it to
  // the button that left it.
  const returnTo = useRef<"chat" | "deny" | null>(null);
  const takeFocus = useCallback((node: HTMLElement | null) => {
    node?.focus({ preventScroll: true });
  }, []);
  const returnFocus = (to: "chat" | "deny") => (node: HTMLElement | null) => {
    if (node === null || returnTo.current !== to) return;
    returnTo.current = null;
    node.focus({ preventScroll: true });
  };
  const backToChoice = (from: "chat" | "deny"): void => {
    returnTo.current = from;
    setStep("choose");
  };
  const scopes = request.payload.allowScopes;
  const decide = (decision: RequestDecision, withNote: string | null): void => {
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
  const allowFromNowOn = (): void => {
    const approval = request.payload.approval;
    const reason = approval.kind === "tool" ? approval.card.reason : null;
    if (canDraftRule && approval.kind === "tool" && reason?.tier === "soft") {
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

  if (step === "confirmChat") {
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
          The agent can {covers} again in this chat without asking.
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
  if (step === "denyNote") {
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
          ref={takeFocus}
          value={note}
          disabled={session.busy}
          onChange={(event) => setNote(event.target.value)}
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
            Deny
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
    <>
      {scopes.includes("once") ? (
        <Button
          type="button"
          size="sm"
          variant="default"
          className={REQUEST_PRIMARY_TARGET}
          disabled={session.busy}
          onClick={() => decide("allowOnce", null)}
        >
          Allow once
          {spinner("allowOnce")}
        </Button>
      ) : null}
      {scopes.includes("chat") ? (
        <Button
          ref={returnFocus("chat")}
          type="button"
          size="sm"
          variant="outline"
          className={REQUEST_TARGET}
          disabled={session.busy}
          onClick={() => setStep("confirmChat")}
        >
          Allow in this chat
        </Button>
      ) : null}
      {scopes.includes("always") ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={REQUEST_TARGET}
          disabled={session.busy}
          onClick={allowFromNowOn}
        >
          Always allow
          {spinner("allowAlways")}
        </Button>
      ) : null}
      {forChild === null ? null : (
        <Button
          type="button"
          size="sm"
          variant="link"
          className={REQUEST_TARGET}
          onClick={forChild.onOpen}
        >
          Open {forChild.name}
        </Button>
      )}
      <Button
        ref={returnFocus("deny")}
        type="button"
        size="sm"
        variant="ghost"
        className={REQUEST_END_TARGET}
        disabled={session.busy}
        onClick={() => setStep("denyNote")}
      >
        Deny…
      </Button>
    </>
  );
}
