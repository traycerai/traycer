import { leaseUnavailability } from "@/lib/host/lease-unavailability";
import { ChatComputerMoving } from "@/hooks/epic/use-task-computer-move";
import { useMovingHost } from "@/stores/settings/move-activity";
import { LocalHostUpdateRecovery } from "@/components/host/local-host-update-recovery";
import { CalmChatWait, ChatRecovery, WaitHeadline } from "../first-chat-wait";
import { CHAT_SET_ASIDE_CODE } from "@traycer/protocol/host/agent/gui/subscribe";
import { useContext, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicStore } from "@/hooks/use-epic-store";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { useHostAnswersNow } from "@/hooks/chats/use-chat-move-destinations";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { useConfirmedSandboxEnd } from "@/stores/sandboxes/listed-sandbox-states-store";
import { CHAT_PENDING_MOVE_LINE } from "@/lib/chats/chat-pending-move-copy";
import {
  chatPowersNotice,
  setAsideReportContext,
  uncheckedReportContext,
} from "@/lib/bots-in-tasks/chat-powers";
import { uncheckedTaskChatIds } from "@/lib/bots-in-tasks/task-chat-census";
import {
  hostIsBehindClient,
  hostAppVersionFromDirectoryEntry,
} from "@/lib/host/version-skew-copy";
import {
  buildReportIssueDraftContext,
  type ReportIssueDraftContext,
} from "@/lib/report-issue-draft-context";
import type { PreSnapshotRetryEvidence } from "@/stores/chats/chat-session-store";
import {
  CHAT_LOAD_DEADLINE_MS,
  chatLoadAttemptsThisWait,
  chatLoadWaitBeganAt,
  chatPreContentElapsed,
  chatPreContentReport,
  describeChatPreContent,
  loadingConversation,
  STALLED_CHAT_LOAD_ELAPSED_MS,
  type ChatOriginalComputerRetry,
  type ChatPreContentInput,
  type ChatPreContentView,
  type ChatSandboxWait,
  type ChatTileFatalDetails,
  type ChatTilePreContentFrame,
} from "./chat-pre-content";
import { useChatTileHostLabel } from "./use-chat-tile-host-label";
import {
  chatLoadElapsedStart,
  useChatLoadDeadline,
} from "./use-chat-tile-load-wait";
import { ChatStateLineContext, type ChatStateLine } from "./chat-state-line";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { HostUpdateAction } from "@/components/settings/host-scope/host-update-required-action";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { useChatOriginalComputerRetry } from "./use-chat-original-computer-retry";
import { useChatRefusalUnsettled } from "./use-reopen-refused-chat";

// The chat tile's body before it has a transcript. Kept separate from
// chat-tile.tsx so Fast Refresh stays intact: components only here. The arms
// and their words are pure functions in `chat-pre-content.ts`.

/** The session's side of the wait, for a tile that has a handle. */
export interface ChatTilePreContentSession {
  readonly fatalClose: ChatTileFatalDetails | null;
  readonly connectionStatus: StreamConnectionStatus;
  readonly retries: PreSnapshotRetryEvidence | null;
  /**
   * A person's retry: the store's `retryFromUser`, never the automatic
   * `retry` (see `onChatRetryFromUser` in `chat-tile.tsx`). It can throw. The
   * store rethrows a stream factory's failure after restoring a `closed`
   * status, and this body then reads that status as nothing retrying.
   */
  readonly onRetry: () => void;
  /**
   * What Try again does while this host does not answer, for a retry that
   * moves the chat here again. `null` for one that only opens the chat.
   */
  readonly changeHost: (() => void) | null;
}

/**
 * The chat tile's body until its first transcript lands, in both places that
 * wait is shown: `ChatTile`'s handle-pending branch (`session` is null) and
 * the session view before the first snapshot. `classifyChatPreContent` picks
 * the arm, from the one wait `ChatTile` records above both (`frame`), so the
 * handle arriving restarts no deadline.
 */
export function ChatTilePreContent(props: {
  /** The chat loading, whose kind the body names it by ("this bot"). */
  readonly chatId: string;
  readonly testId: string;
  readonly frame: ChatTilePreContentFrame;
  /** `null` while the tile is waiting to acquire a session handle. */
  readonly session: ChatTilePreContentSession | null;
  /**
   * What an ordinary wait draws: its own `body`, or nothing over a
   * `transcript` drawn before the snapshot, which every other arm covers.
   */
  readonly calmWait: "body" | "transcript";
}): ReactNode {
  const { frame, session } = props;
  const overTranscript = props.calmWait === "transcript";
  const { input, tabHostId, servingHostId, waitBeganAt, sandboxEnded } =
    useChatPreContentInput(props.chatId, frame, session);
  const moving = useMovingHost(servingHostId);
  const returning = useContext(ChatComputerMoving);
  const stateLine = useContext(ChatStateLineContext);
  const sandboxWait = sandboxWaitOf(frame, overTranscript);
  const saidBySandbox = sandboxBody({
    testId: props.testId,
    sandbox: frame.sandbox,
    wait: sandboxWait,
    stateLine,
    overTranscript,
  });
  if (saidBySandbox !== undefined) return saidBySandbox;
  const closed = closedNotFailed(session, sandboxEnded);
  if (closed === "sandbox-ended") return null;
  if (closed === "set-aside")
    return (
      <PreContentLayer overTranscript={overTranscript}>
        <ChatTileSetAside chatId={props.chatId} testId={props.testId} />
      </PreContentLayer>
    );
  const view =
    returning || (moving && !input.session?.fatalClose)
      ? loadingConversation(null, null)
      : describeChatPreContent(input);
  if (sandboxWait !== null && calmWait(input, view))
    return <SandboxWaitBody testId={props.testId} line={sandboxWait.line} />;
  const onTryAgain = view.offersTryAgain
    ? chatPreContentRetry(frame, session)
    : null;
  // Built at click time: the elapsed time is only true then, and the draft's
  // private diagnostics read a support registry that trails render.
  const report = (): ReportIssueDraftContext =>
    buildReportIssueDraftContext(
      chatPreContentReport(
        input,
        frame.wait === null
          ? 0
          : performance.now() -
              chatLoadElapsedStart(frame.wait, session?.retries ?? null),
      ),
      null,
    );
  const actions = (
    <ChatTilePreContentActions
      view={view}
      hostId={tabHostId}
      onTryAgain={onTryAgain}
      changeHost={session?.changeHost ?? null}
      originalComputerRetry={
        view.kind === "taking-too-long"
          ? (frame.originalComputerRetry ?? null)
          : null
      }
      report={report}
    />
  );
  return (
    <ChatWaitLayer
      overTranscript={overTranscript}
      hostId={tabHostId}
      view={view}
    >
      <CalmChatWait active={calmWait(input, view)} />
      <ChatTilePreContentBody
        testId={props.testId}
        view={view}
        hasHandle={session !== null}
        waitBeganAt={waitBeganAt}
        actions={actions}
      />
    </ChatWaitLayer>
  );
}

/** The sandbox's wait that the body says; over a transcript the footer or the box does. */
function sandboxWaitOf(
  frame: ChatTilePreContentFrame,
  overTranscript: boolean,
): ChatSandboxWait | null {
  return overTranscript || frame.sandbox === "footer" ? null : frame.sandbox;
}

/**
 * The body where the sandbox's state precedes the wait, or `undefined`: its
 * line is the body, and a resting or unreachable one leaves the body to its
 * footer. Neither is an offline host or a failed load.
 */
function sandboxBody(input: {
  readonly testId: string;
  readonly sandbox: ChatTilePreContentFrame["sandbox"];
  readonly wait: ChatSandboxWait | null;
  readonly stateLine: ChatStateLine | null;
  readonly overTranscript: boolean;
}): ReactNode {
  const { testId, sandbox, wait, stateLine, overTranscript } = input;
  if (wait?.hostAnswers === false)
    return <SandboxWaitBody testId={testId} line={wait.line} />;
  if (stateLine !== null && (sandbox === null || sandbox === "footer")) {
    return (
      <PreContentLayer overTranscript={overTranscript}>
        <div
          data-testid={testId}
          data-arm="sandbox-state"
          role="status"
          className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-3 px-6 py-8 text-center"
        >
          <p className="max-w-md text-ui-sm text-muted-foreground">
            {stateLine.line}
          </p>
          {stateLine.actions === null ? null : (
            <div className="flex flex-wrap items-center justify-center gap-2">
              {stateLine.actions}
            </div>
          )}
        </div>
      </PreContentLayer>
    );
  }
  if (sandbox === "footer" || sandbox?.hostAnswers === false) {
    // The footer or the box says it; a drawn transcript keeps the body.
    if (overTranscript) return null;
    return <div data-testid={testId} className="min-h-0 flex-1" />;
  }
  return undefined;
}

function SandboxWaitBody(props: {
  readonly testId: string;
  readonly line: ChatStateLine;
}): ReactNode {
  return (
    <div
      data-testid={props.testId}
      data-arm="sandbox-wait"
      role="status"
      className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-3 px-6 py-8 text-center"
    >
      <WaitHeadline>{props.line.line}</WaitHeadline>
      {props.line.actions}
    </div>
  );
}

function ChatWaitLayer(props: {
  readonly overTranscript: boolean;
  readonly hostId: string;
  readonly view: ChatPreContentView;
  readonly children: ReactNode;
}): ReactNode {
  const kind = props.view.kind;
  if (
    props.overTranscript &&
    (kind === "loading" || kind === "waiting-for-host")
  )
    return null;
  // A definitive refusal owns its own actions. A wait can instead be blocked
  // by the local host even when the current reader is the cloud.
  return (
    <PreContentLayer overTranscript={props.overTranscript}>
      {kind === "failed" || kind === "failed-host-update" ? (
        props.children
      ) : (
        <LocalHostUpdateRecovery hostId={props.hostId}>
          {props.children}
        </LocalHostUpdateRecovery>
      )}
    </PreContentLayer>
  );
}

function calmWait(
  input: ChatPreContentInput,
  view: ChatPreContentView,
): boolean {
  return (
    input.reachabilityStatus !== "unreachable" &&
    (view.kind === "loading" || view.kind === "waiting-for-host") &&
    !view.offersTryAgain
  );
}

/** Over a drawn transcript the body covers it, under the message box. */
function PreContentLayer(props: {
  readonly overTranscript: boolean;
  readonly children: ReactNode;
}): ReactNode {
  if (!props.overTranscript) return props.children;
  return (
    <div className="absolute inset-0 z-10 flex min-h-0 flex-col bg-canvas">
      {props.children}
    </div>
  );
}

function chatPreContentRetry(
  frame: ChatTilePreContentFrame,
  session: ChatTilePreContentSession | null,
): (() => void) | null {
  if (session !== null) {
    return () => {
      // The new wait begins before the stream factory can throw.
      frame.restartWait(session.retries?.count ?? 0);
      session.onRetry();
    };
  }
  const { retryAcquisition, restartWait } = frame;
  return retryAcquisition === undefined
    ? null
    : () => retryAcquisition(() => restartWait(0));
}

function useChatPreContentInput(
  chatId: string,
  frame: ChatTilePreContentFrame,
  session: ChatTilePreContentSession | null,
): {
  readonly input: ChatPreContentInput;
  readonly tabHostId: string;
  readonly servingHostId: string;
  readonly waitBeganAt: number | null;
  readonly sandboxEnded: boolean;
} {
  const chatKind = useChatTitleKind(chatId);
  const tabHostId = useTabHostId();
  const servingHostId =
    frame.servingHostId ??
    (frame.reachability.hostKind === "pool" ? POOL_HOST_ID : tabHostId);
  const fromPool = servingHostId === POOL_HOST_ID;
  const lease = useHostLease(servingHostId);
  const hostEntry = useHostDirectoryEntry(servingHostId);
  const confirmed = useConfirmedSandboxEnd(servingHostId);
  const hostLabel = useChatTileHostLabel(frame.reachability, servingHostId);
  const refusalUnsettled = useChatRefusalUnsettled(session?.fatalClose ?? null);
  const retries = session?.retries ?? null;
  const waitBeganAt =
    frame.wait === null ? null : chatLoadWaitBeganAt(frame.wait, retries);
  // Both deadlines hang off the one anchor. They are evaluated here rather
  // than in the session store, which records instants and never reads a clock
  // to compare against them.
  const slow = useChatLoadDeadline(
    frame.wait,
    retries,
    STALLED_CHAT_LOAD_ELAPSED_MS,
  );
  const overdue = useChatLoadDeadline(
    frame.wait,
    retries,
    CHAT_LOAD_DEADLINE_MS,
  );
  const input: ChatPreContentInput = {
    chatKind,
    session:
      session === null
        ? null
        : {
            // The refused chat opens again by itself: still a wait.
            fatalClose: refusalUnsettled ? null : session.fatalClose,
            connectionStatus: refusalUnsettled
              ? "reconnecting"
              : session.connectionStatus,
            retries,
            attemptsThisWait:
              frame.wait === null
                ? 0
                : chatLoadAttemptsThisWait(frame.wait, retries),
          },
    canRetryWithoutHandle: frame.retryAcquisition !== undefined,
    waitingForRecord: frame.waitingForRecord === true,
    lease,
    unreached: leaseUnavailability(lease, hostEntry) === "unreached",
    reachabilityStatus: frame.reachability.status,
    hostKind: frame.reachability.hostKind,
    hostLabel,
    // The versions are the only skew evidence a wait has: there is no close
    // to read a code or a guidance off. The predicate answers from the two
    // alone, where `describeVersionSkew`'s fallback would warn and offer a
    // host update on versions it cannot compare - and a slow load is not yet
    // an attributed skew.
    hostBehindClient: hostIsBehindClient({
      hostAppVersion: fromPool
        ? null
        : hostAppVersionFromDirectoryEntry(hostEntry),
      clientAppVersion: MINIMUM_HOST_VERSION,
    }),
    hasReadySession: frame.hasReadySession,
    elapsed: chatPreContentElapsed(slow, overdue),
  };
  return {
    input,
    tabHostId,
    servingHostId,
    waitBeganAt,
    sandboxEnded: confirmed,
  };
}

/**
 * A fatal close that is not a failed open, or `null`. A sandbox a member
 * destroyed: the pane's own line says who destroyed it, and there is nothing
 * to try again. A chat its own host set aside: its data could not be
 * converted, so it shows the set-aside card, with Report and no Try again,
 * whatever host serves it.
 */
function closedNotFailed(
  session: ChatTilePreContentSession | null,
  sandboxEnded: boolean,
): "sandbox-ended" | "set-aside" | null {
  const fatalClose = session?.fatalClose ?? null;
  if (fatalClose === null) return null;
  if (sandboxEnded) return "sandbox-ended";
  return fatalClose.code === CHAT_SET_ASIDE_CODE ? "set-aside" : null;
}

/**
 * The chat tile's body while the host converts the agent into this chat. It
 * holds no session; the tile becomes the live chat when the conversion ends.
 */
export function ChatTilePendingMove(props: {
  readonly chatId: string;
  readonly testId: string;
}): ReactNode {
  const hostId = useTabHostId();
  const laneHostId = useEpicSessionHostId();
  const unchecked = useEpicStore((state) => {
    const row = chatRow(state.chats.byId, props.chatId);
    return (
      hostId === laneHostId &&
      row?.hostId === hostId &&
      row.userId !== null &&
      uncheckedTaskChatIds(state).includes(props.chatId)
    );
  });
  return (
    <div
      data-testid={props.testId}
      role="status"
      aria-live="polite"
      className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-3 px-6 py-8 text-center"
    >
      {!unchecked && (
        <AgentSpinningDots
          className="shrink-0"
          testId={`${props.testId}-spinner`}
          variant={undefined}
          tone="muted"
        />
      )}
      <p className="max-w-md text-ui-sm text-muted-foreground">
        {unchecked
          ? chatPowersNotice("unchecked", "chat")
          : CHAT_PENDING_MOVE_LINE}
      </p>
      {unchecked ? (
        <ReportIssueAction
          context={uncheckedReportContext("chat")}
          presentation="text"
          className={undefined}
        />
      ) : null}
    </div>
  );
}

/**
 * A chat whose stored data could not be converted, in place of its
 * conversation: it does not open, and Report is all it offers.
 */
export function ChatTileSetAside(props: {
  /** The chat set aside, whose kind the notice names it by ("This bot …"). */
  readonly chatId: string;
  readonly testId: string;
}): ReactNode {
  const chatKind = useChatTitleKind(props.chatId);
  return (
    <div
      data-testid={props.testId}
      role="status"
      aria-live="polite"
      className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-3 px-6 py-8 text-center"
    >
      <p className="max-w-md text-ui-sm text-muted-foreground">
        {chatPowersNotice("set-aside", chatKind)}
      </p>
      <ReportIssueAction
        context={setAsideReportContext(chatKind)}
        presentation="text"
        className={undefined}
      />
    </div>
  );
}

/** The described pre-content view, laid out as a line or as a card. */
function ChatTilePreContentBody(props: {
  readonly testId: string;
  readonly view: ChatPreContentView;
  readonly hasHandle: boolean;
  readonly waitBeganAt: number | null;
  readonly actions: ReactNode;
}): ReactNode {
  const { view, actions } = props;
  const spinner =
    view.spinner && view.layout === "card" ? (
      <AgentSpinningDots
        className="shrink-0"
        testId={`${props.testId}-spinner`}
        variant={undefined}
        tone="muted"
      />
    ) : null;
  const detail =
    view.detail === null ? null : (
      <p className="max-w-md text-ui-sm text-muted-foreground">{view.detail}</p>
    );
  return (
    <div
      data-testid={props.testId}
      data-arm={view.kind}
      data-has-handle={props.hasHandle ? "true" : "false"}
      data-wait-began-at={props.waitBeganAt}
      data-error-code={view.code ?? undefined}
      // The wait and the verdict share this one element, so it has to stay a
      // live region ACROSS the swap: dropping the attributes at the moment the
      // content changes is the one arrangement in which a reader hears
      // nothing. Escalated rather than kept polite, because a settled failure
      // is the end of the attempt and there is nothing further to wait for.
      role={view.settled ? "alert" : "status"}
      aria-live={view.settled ? "assertive" : "polite"}
      className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-3 px-6 py-8 text-center"
    >
      {view.layout === "card" ? (
        <div className="flex w-full max-w-md flex-col items-center gap-3 rounded-md border border-canvas-border/70 bg-canvas p-4">
          <div className="flex items-center gap-2 text-ui-sm font-medium text-foreground">
            {view.settled ? (
              <AlertTriangle className="size-4 text-destructive" aria-hidden />
            ) : (
              spinner
            )}
            <span>{view.headline}</span>
          </div>
          {detail}
          {actions}
        </div>
      ) : (
        <>
          {view.spinner ? (
            <WaitHeadline
              spinnerId={`${props.testId}-spinner`}
              shimmer={view.kind === "loading"}
            >
              {view.headline}
            </WaitHeadline>
          ) : (
            <p className="max-w-md text-ui-sm text-muted-foreground">
              {view.headline}
            </p>
          )}
          {detail}
          {actions}
        </>
      )}
    </div>
  );
}

function ChatTilePreContentActions(props: {
  readonly view: ChatPreContentView;
  readonly hostId: string;
  readonly onTryAgain: (() => void) | null;
  readonly changeHost: (() => void) | null;
  readonly originalComputerRetry: ChatOriginalComputerRetry | null;
  readonly report: () => ReportIssueDraftContext;
}): ReactNode {
  const { view } = props;
  if (
    !view.offersHostUpdate &&
    props.onTryAgain === null &&
    props.originalComputerRetry === null &&
    !view.offersReport
  ) {
    return null;
  }
  return (
    <div className="flex flex-wrap justify-center gap-2">
      {view.offersHostUpdate ? (
        <HostUpdateAction
          key={props.hostId}
          hostId={props.hostId}
          testId="chat-tile-host-update"
        />
      ) : null}
      <TryAgain
        hostId={props.hostId}
        onTryAgain={props.onTryAgain}
        changeHost={props.changeHost}
      />
      {props.originalComputerRetry === null ? null : (
        <ChatOriginalComputerRetryButton
          key={props.originalComputerRetry.hostId}
          action={props.originalComputerRetry}
          label="Retry original computer"
          row={false}
        />
      )}
      {view.offersReport ? (
        <ReportIssueAction
          context={props.report}
          presentation="text"
          className={undefined}
        />
      ) : null}
    </div>
  );
}

function TryAgain(props: {
  readonly hostId: string;
  readonly onTryAgain: (() => void) | null;
  readonly changeHost: (() => void) | null;
}): ReactNode {
  const { hostId, onTryAgain, changeHost } = props;
  if (onTryAgain === null) return null;
  return changeHost === null ? (
    <TryAgainButton onClick={onTryAgain} />
  ) : (
    <MoveAgainButton
      hostId={hostId}
      onMove={onTryAgain}
      onChangeHost={changeHost}
    />
  );
}

function MoveAgainButton(props: {
  readonly hostId: string;
  readonly onMove: () => void;
  readonly onChangeHost: () => void;
}): ReactNode {
  const answers = useHostAnswersNow(props.hostId);
  return (
    <TryAgainButton onClick={answers ? props.onMove : props.onChangeHost} />
  );
}

function TryAgainButton(props: { readonly onClick: () => void }): ReactNode {
  return (
    <Button type="button" variant="outline" size="sm" onClick={props.onClick}>
      Try again
    </Button>
  );
}

export function ChatOriginalComputerRetryButton(props: {
  readonly action: ChatOriginalComputerRetry;
  readonly label: string;
  readonly row: boolean;
}): ReactNode {
  const readingWidth = useReadingWidthStyle();
  const action = useChatOriginalComputerRetry(props.action);
  if (action === null) return null;
  const { retry, pending } = action;
  const button = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={retry}
      disabled={pending}
    >
      <ChatRecovery />
      {pending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          tone="muted"
          variant={undefined}
        />
      ) : null}
      {props.label}
    </Button>
  );
  return props.row ? (
    <div
      className={cn(
        CHAT_TRANSCRIPT_COLUMN_CLASS,
        "flex shrink-0 items-center gap-3 py-1.5",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      {button}
      <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
    </div>
  ) : (
    button
  );
}

export function ChatOriginalComputerRetryRow(props: {
  readonly action: ChatOriginalComputerRetry | null;
}): ReactNode {
  if (props.action === null) return null;
  return (
    <ChatOriginalComputerRetryButton
      key={props.action.hostId}
      action={props.action}
      label="Retry"
      row
    />
  );
}
