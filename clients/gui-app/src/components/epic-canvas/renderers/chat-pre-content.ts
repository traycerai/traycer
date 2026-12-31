import type { ChatDeadTileBannerReason } from "./dead-tile-banner";
import type {
  HostLeaseDeadState,
  HostLeaseSnapshot,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { IncompatibilityUpgradeGuidance } from "@traycer/protocol/framework/index";
import type {
  HostReachability,
  HostReachabilityHostKind,
  HostReachabilityStatus,
} from "@/hooks/agent/use-host-reachability";
import {
  CHAT_MOVE_FAILED,
  fatalRemedyIsHostUpdate,
  taskVerdictCopy,
} from "@/lib/chats/fatal-close-copy";
import {
  allowsHostUpdateGuidance,
  HOST_UPDATE_SKEW_COPY,
} from "@/lib/host/version-skew-copy";
import {
  createReportIssueContext,
  type ReportIssueContext,
} from "@/lib/report-issue-context";
import type { PreSnapshotRetryEvidence } from "@/stores/chats/chat-session-store";
import type { ChatOwnerRetryScope } from "@/stores/chats/chat-tile-load-waits";
import type { ChatStateLine } from "./chat-state-line";
import { tileDeadMessage, tileHostName } from "./tile-host-load-copy";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { olderComputerNotice } from "@/lib/bots-in-tasks/older-computer";
import { chatNoun } from "@/lib/display-title";

/**
 * Everything the chat tile shows before it has a transcript, as pure
 * functions: the axes it is decided on, the six arms, their words, and the
 * report a person can send from them.
 *
 * Two bodies used to cover this wait with two budgets: `TileHostLoadState`
 * while the session handle was still null (the shared 15s tile budget), and a
 * pre-snapshot gate once it existed (its own 20s pane, which offered Retry for
 * a load that was slow but healthy). One classifier now decides both, so the
 * whole matrix is asserted without mounting anything, as
 * `tile-host-load-copy.ts` is. `chat-tile-runtime-gate.tsx` renders it; this
 * module holds no components, for Fast Refresh.
 *
 * The rules it encodes:
 *
 * - Say only what is true, and name the host once a load is slow, waiting on
 *   the host, offline, or stalled.
 * - Escalate on evidence. Time alone only adds a line saying the load is taking
 *   longer. The buttons come at the deadline, after three refusals from a host
 *   that is up, or at once when nothing is retrying.
 * - No error styling without a verdict from the host.
 * - One narrator per scope: the body never repeats the strip above it, and
 *   never contradicts it.
 */

/**
 * How many failed attempts in one wait, while the host is up, before the tile
 * offers its buttons ahead of the deadline.
 *
 * Three, because two is one retry - the shape of a host restart or a
 * sleep-wake redial, both of which recover on their own. The third failure is
 * the first one that is a pattern. It counts only while the host is up: failed
 * dials while a host starts or restarts are expected, not evidence.
 */
export const STALLED_CHAT_LOAD_ATTEMPTS = 3;

/**
 * When the body adds a line saying the load is taking longer. No buttons:
 * nothing has failed yet.
 *
 * A warm open takes 0.4-1.9s, so 20s is unusual. It is not yet a failure: the
 * worst open measured right after a host restart took 21.8s.
 */
export const STALLED_CHAT_LOAD_ELAPSED_MS = 20_000;

/**
 * When Try again and Report issue appear however the wait looks. This is
 * invariant 6's deadline and terminal presentation for a wait that no host
 * verdict ends.
 *
 * Equal to `LINK_DOWN_ESCALATION_MS`, deliberately. When the wait began at a
 * link drop, the epic pill's "Still reconnecting…" and these buttons arrive
 * together; when it began later, the tile escalates after the pill. Either
 * way the two never contradict each other.
 *
 * It does not pause while the host restarts, even while the lease vouches for
 * the restart. Only the strip waits for the lease. A host that keeps flapping
 * must still reach a terminal state, and 60s covers a restart plus a cold
 * open.
 */
export const CHAT_LOAD_DEADLINE_MS = 60_000;

/**
 * The fatal-close fields this presentation reads. A structural subset of
 * `FatalErrorDetails` rather than the type itself: it names exactly what the
 * words depend on, so a caller can hand over a whole close and the compiler
 * still holds this module to the three fields it uses.
 */
export interface ChatTileFatalDetails {
  readonly code: string;
  readonly reason: string;
  readonly upgradeGuidance: IncompatibilityUpgradeGuidance | null;
}

/**
 * One wait for this chat's first transcript.
 *
 * Recorded by `ChatTile`, above its handle branch, and not by the body. The
 * body renders in two different subtrees - the handle-pending branch and the
 * session view - so a wait kept in the body would start over when the handle
 * arrived, and a handle that took 40s would push the buttons out to 100s.
 */
export interface ChatLoadWait {
  /** Wall time for diagnostics. Automatic reloads use the session’s stamp. */
  readonly startedAt: number;
  /** Monotonic start survives clock corrections and changes of reader. */
  readonly elapsedStart: number;
  /**
   * Failed attempts the store had already counted when this wait began.
   *
   * Zero for a first render. For a Try again it is the streak's count at the
   * click, so the click starts the refusal count over as well as the clock.
   * The store keeps its streak across the click on purpose, because the
   * failures are evidence about the host, and the report still carries every
   * one of them.
   */
  readonly attemptsBefore: number;
  /**
   * Whether the streak's own start can move this wait earlier.
   *
   * True for a first render, so a tile that mounts into a stall already in
   * progress inherits it instead of restarting the budget. False after a Try
   * again, whose wait begins at the click: without that, a streak older than
   * the deadline would declare the new attempt overdue on sight.
   */
  readonly inheritsStreak: boolean;
}

/** A sandbox on its way to the chat, said in the loading line's place. */
export interface ChatSandboxWait {
  readonly line: ChatStateLine;
  /** Its host answers all the same: a failed or overdue load is said instead. */
  readonly hostAnswers: boolean;
}

/** What `ChatTile` hands both pre-content bodies from above its handle branch. */
export interface ChatTilePreContentFrame {
  /** Null until the occurrence has shown a wait. */
  readonly wait: ChatLoadWait | null;
  /** Begins a new wait at Try again, given the streak's count at the click. */
  readonly restartWait: (attemptsNow: number) => void;
  /** The reader's peer even before its session has been acquired. */
  readonly servingHostId?: string;
  /** Re-requests acquisition when the tile has no session store. */
  readonly retryAcquisition?: ((beginWait: () => void) => void) | undefined;
  readonly waitingForRecord?: boolean;
  readonly originalComputerRetry?: ChatOriginalComputerRetry | null;
  /**
   * The reachability the tile's strip is drawn from. Handed down rather than
   * read again, because `useHostReachability` keeps its starting deadline in
   * component state: a second instance mounted later would let the body's
   * strip axis say "starting" while the strip on screen had already fallen to
   * offline.
   */
  readonly reachability: HostReachability;
  /** See `ChatPreContentInput.hasReadySession`. */
  readonly hasReadySession: boolean;
  /**
   * What the chat's sandbox says of the wait, so the body narrates no offline
   * host of its own: the wait for one on its way, or `footer` for a resting or
   * unreachable one, said under the tile. Over a drawn transcript the footer
   * says either.
   */
  readonly sandbox: ChatSandboxWait | "footer" | null;
}

export interface ChatOriginalComputerRetry extends ChatOwnerRetryScope {
  readonly retryProbe: () => void;
}

/** Use the wall stamp of the earliest eligible event for diagnostics. */
export function chatLoadWaitBeganAt(
  wait: ChatLoadWait,
  retries: PreSnapshotRetryEvidence | null,
): number {
  return wait.inheritsStreak &&
    retries !== null &&
    retries.firstElapsedAt < wait.elapsedStart
    ? retries.firstAt
    : wait.startedAt;
}

/** A new load after an accepted snapshot already has a fresh attempt count. */
export function chatLoadAttemptsThisWait(
  wait: ChatLoadWait,
  retries: PreSnapshotRetryEvidence | null,
): number {
  return Math.max(0, (retries?.count ?? 0) - wait.attemptsBefore);
}

/**
 * The host's verdict on this attempt: none, a verdict, or a verdict whose
 * remedy is updating the host.
 */
export type ChatPreContentFatal = "none" | "verdict" | "host-update";

/**
 * What the lease says about the host, read together with the strip.
 *
 * `unknown` is a real answer: no lease (this window's kernel has not
 * attached), or a lease that says the host is up while the strip on screen
 * says it is offline. Presenting that pair as up would put "Loading
 * conversation…" under a banner saying X is offline.
 */
export type ChatPreContentHost =
  | "dead"
  | "up"
  | "restarting"
  | "starting"
  | "unknown";

/**
 * Which strip `ChatTile` shows above the body: `ChatHostStartingBanner`, the
 * dead-tile banner, or nothing.
 */
export type ChatPreContentStrip = "starting" | "offline" | "none";

/**
 * What the stream has shown so far, first match wins (see
 * `chatPreContentEvidence`).
 */
export type ChatPreContentEvidence =
  | "no-handle"
  | "stalled-closed"
  | "refused"
  | "silent"
  | "reconnecting"
  | "connecting";

/** Under 20s, 20-60s, or 60s and more since the wait began. */
export type ChatPreContentElapsed = "early" | "slow" | "overdue";

export interface ChatPreContentAxes {
  readonly fatal: ChatPreContentFatal;
  readonly host: ChatPreContentHost;
  readonly strip: ChatPreContentStrip;
  readonly evidence: ChatPreContentEvidence;
  readonly elapsed: ChatPreContentElapsed;
}

/** The session's side of the wait; absent while the tile has no handle. */
export interface ChatPreContentSession {
  readonly fatalClose: ChatTileFatalDetails | null;
  readonly connectionStatus: StreamConnectionStatus;
  readonly retries: PreSnapshotRetryEvidence | null;
  /** See `chatLoadAttemptsThisWait`. */
  readonly attemptsThisWait: number;
}

export interface ChatPreContentInput {
  /** The chat's kind, used when a headline names it ("This bot …"). */
  readonly chatKind: ChatTitleKind;
  /** `null` while the tile has no session handle: no store, no stream. */
  readonly session: ChatPreContentSession | null;
  readonly canRetryWithoutHandle?: boolean;
  readonly waitingForRecord?: boolean;
  readonly lease: HostLeaseSnapshot | null;
  readonly reachabilityStatus: HostReachabilityStatus;
  readonly hostKind: HostReachabilityHostKind;
  /** `resolvedHostLabel`'s answer: `null` while the directory has no label. */
  readonly hostLabel: string | null;
  readonly hostBehindClient: boolean;
  /**
   * Whether this client holds a ready live session to the host
   * (`useRemoteSessionPollReadiness`). It is firsthand proof the host is up,
   * so a dead lease that has not caught up with it draws no offline strip.
   */
  readonly hasReadySession: boolean;
  readonly elapsed: ChatPreContentElapsed;
}

/**
 * Which strip `ChatTile` draws, and the only place that decides it: the tile
 * mounts its banner off this answer, and the body reads the same one.
 *
 * The directory decides first. A lease that reads dead and offline also draws
 * the offline strip while the directory still says reachable or checking: the
 * lease is the stronger evidence (refusals this client saw), and the
 * directory's cloud presence keeps a host that just vanished connectable for
 * minutes. Without this the body said the host was offline while nothing
 * above it offered a way to continue. A host that is starting keeps its
 * starting strip, which never offers a move.
 *
 * A ready live session outranks the lease, as it outranks the directory in
 * `useHostReachability`: the lease arrives on its own path and can still read
 * dead for a render after the session to the host is up.
 */
export function chatPreContentStrip(
  status: HostReachabilityStatus,
  lease: HostLeaseSnapshot | null,
  hasReadySession: boolean,
): ChatPreContentStrip {
  switch (status) {
    case "host-starting":
      return "starting";
    case "unreachable":
      return "offline";
    case "checking":
    case "reachable":
      return !hasReadySession && leaseReadsOffline(lease) ? "offline" : "none";
  }
}

function leaseReadsOffline(lease: HostLeaseSnapshot | null): boolean {
  return lease?.status === "dead" && lease.dead.reason === "offline";
}

export function chatPreContentHost(
  lease: HostLeaseSnapshot | null,
  strip: ChatPreContentStrip,
): ChatPreContentHost {
  if (lease === null) return "unknown";
  switch (lease.status) {
    case "dead":
      return "dead";
    case "ready":
    case "degraded":
      return strip === "offline" ? "unknown" : "up";
    case "restarting-expected":
      return "restarting";
    case "connecting":
      return "starting";
  }
}

/**
 * What the stream has shown, first match wins.
 *
 * `stalled-closed` is `closed` with no fatal close. `retry()` leaves the store
 * there when its stream factory throws, and nothing retries it after that, so
 * it is the one wait that escalates at once. `silent` is `open` with nothing
 * sent: the host acknowledged the subscribe and has said nothing since.
 */
export function chatPreContentEvidence(
  session: ChatPreContentSession | null,
): ChatPreContentEvidence {
  if (session === null) return "no-handle";
  if (session.connectionStatus === "closed" && session.fatalClose === null) {
    return "stalled-closed";
  }
  if (session.attemptsThisWait >= STALLED_CHAT_LOAD_ATTEMPTS) return "refused";
  if (session.connectionStatus === "open") return "silent";
  if (session.attemptsThisWait >= 1) return "reconnecting";
  return "connecting";
}

export function chatPreContentFatal(
  fatalClose: ChatTileFatalDetails | null,
): ChatPreContentFatal {
  if (fatalClose === null) return "none";
  return fatalRemedyIsHostUpdate(fatalClose) ? "host-update" : "verdict";
}

/** The elapsed axis, from the two deadlines the component watches. */
export function chatPreContentElapsed(
  slow: boolean,
  overdue: boolean,
): ChatPreContentElapsed {
  if (overdue) return "overdue";
  return slow ? "slow" : "early";
}

export function chatPreContentAxes(
  input: ChatPreContentInput,
): ChatPreContentAxes {
  const strip = chatPreContentStrip(
    input.reachabilityStatus,
    input.lease,
    input.hasReadySession,
  );
  const fatal = chatPreContentFatal(input.session?.fatalClose ?? null);
  return {
    fatal:
      fatal === "host-update" && !allowsHostUpdateGuidance(input.hostKind)
        ? "verdict"
        : fatal,
    host:
      input.hostKind === "pool" && input.session?.connectionStatus === "open"
        ? "up"
        : chatPreContentHost(input.lease, strip),
    strip,
    evidence: chatPreContentEvidence(input.session),
    elapsed: input.elapsed,
  };
}

export type ChatPreContentKind =
  | "failed"
  | "failed-host-update"
  | "host-gone"
  | "taking-too-long"
  | "waiting-for-host"
  | "loading";

/**
 * Which of the six arms the body is in, and the only place that decides.
 *
 * The order is the precedence, and each step knows more than the one after
 * it. A fatal close is the host's own verdict on this attempt. A dead lease is
 * the authority's verdict on the host, which outranks the deadline: a reader
 * should be told the host is gone, not that the agent is taking long. Then
 * the evidence that earns the buttons - a store with nothing retrying it, the
 * deadline, or three refusals from a host that is up. Refusals while the host
 * is not up are expected, so they wait for the deadline like everything else.
 * What remains is an ordinary wait, named by whether the host is up.
 */
export function classifyChatPreContent(
  axes: ChatPreContentAxes,
): ChatPreContentKind {
  if (axes.fatal === "verdict") return "failed";
  if (axes.fatal === "host-update") return "failed-host-update";
  if (axes.host === "dead") return "host-gone";
  if (
    axes.evidence === "stalled-closed" ||
    axes.elapsed === "overdue" ||
    (axes.host === "up" && axes.evidence === "refused")
  ) {
    return "taking-too-long";
  }
  return axes.host === "up" ? "loading" : "waiting-for-host";
}

/** Everything the component renders for one arm. */
export interface ChatPreContentView {
  readonly kind: ChatPreContentKind;
  readonly headline: string;
  /** The second line, or `null` for none. */
  readonly detail: string | null;
  /**
   * Whether this attempt is over, which only a host verdict can say. It
   * decides the two things that follow from that one fact and must not
   * disagree: a settled failure is announced assertively under a warning mark,
   * and a wait is announced politely, so a reader hears it change either way.
   * The element is a live region in BOTH states - it is the same element, and
   * a region that stops being live at the instant its content changes
   * announces nothing at all.
   */
  readonly settled: boolean;
  /** Whether something is still running, and so whether the spinner shows. */
  readonly spinner: boolean;
  /** A card for the arms that offer a choice, plain words for a calm wait. */
  readonly layout: "card" | "plain";
  readonly offersHostUpdate: boolean;
  readonly offersTryAgain: boolean;
  /** Only where something failed or ran out of time. */
  readonly offersReport: boolean;
  /** The host's own code, when the stream has carried one. */
  readonly code: string | null;
}

const KEEPS_RETRYING = "This keeps retrying on its own.";

/**
 * The host is up and retrying, but nobody answers where the chat's text is.
 * Silent under a strip, which already says what the chat waits for.
 */
function cloudUnreachableDetail(
  axes: ChatPreContentAxes,
  input: ChatPreContentInput,
  host: string,
): string | null {
  if (
    axes.strip !== "none" ||
    input.session?.retries?.code !== "CHAT_EVICTED_UNREACHABLE"
  ) {
    return null;
  }
  const device =
    input.hostKind === "local" ? "This device" : sentenceCase(host);
  return `${device} can't reach the cloud right now. ${KEEPS_RETRYING}`;
}

export function describeChatPreContent(
  input: ChatPreContentInput,
): ChatPreContentView {
  const axes = chatPreContentAxes(input);
  const kind = classifyChatPreContent(axes);
  const host = tileHostName(input.hostLabel);
  const hasHandle = input.session !== null;
  const code = input.session?.retries?.code ?? null;
  switch (kind) {
    case "failed":
    case "failed-host-update":
      return failedView(kind, fatalCloseOf(input), input);
    case "host-gone":
      return hostGoneView(input, axes, host, code);
    case "taking-too-long":
      return stalledView(input, axes, host, code);
    case "waiting-for-host":
      return {
        kind,
        headline: waitingForHostHeadline(
          axes,
          input.hostKind,
          host,
          input.chatKind,
        ),
        detail: axes.elapsed !== "early" && hasHandle ? KEEPS_RETRYING : null,
        settled: false,
        // Under an offline strip with no handle nothing is running: the tile
        // opens when the host's entry returns.
        spinner: !(axes.strip === "offline" && !hasHandle),
        layout: "plain",
        offersHostUpdate: false,
        offersTryAgain: false,
        offersReport: false,
        code,
      };
    case "loading":
      return loadingConversation(
        axes.elapsed === "early"
          ? null
          : (cloudUnreachableDetail(axes, input, host) ??
              loadingDetail(axes.evidence, host)),
        code,
      );
  }
}

export function loadingConversation(
  detail: string | null,
  code: string | null,
): ChatPreContentView {
  return {
    kind: "loading",
    headline: "Loading conversation…",
    detail,
    settled: false,
    spinner: true,
    layout: "plain",
    offersHostUpdate: false,
    offersTryAgain: false,
    offersReport: false,
    code,
  };
}

function hostGoneView(
  input: ChatPreContentInput,
  axes: ChatPreContentAxes,
  host: string,
  code: string | null,
): ChatPreContentView {
  const dead = deadStateOf(input);
  return {
    kind: "host-gone",
    headline: tileDeadMessage(dead, "agent", input.hostLabel),
    detail: hostGoneDetail(axes, input, host),
    settled: false,
    spinner: false,
    layout: "plain",
    offersHostUpdate: false,
    offersTryAgain:
      input.session !== null ||
      (input.canRetryWithoutHandle === true &&
        axes.elapsed === "overdue" &&
        dead.reason === "offline"),
    offersReport: true,
    code,
  };
}

function stalledView(
  input: ChatPreContentInput,
  axes: ChatPreContentAxes,
  host: string,
  code: string | null,
): ChatPreContentView {
  const hasHandle = input.session !== null;
  return {
    kind: "taking-too-long",
    headline: input.hostBehindClient
      ? HOST_UPDATE_SKEW_COPY.title
      : `This ${chatNoun(input.chatKind)} hasn't loaded yet.`,
    detail:
      !hasHandle && input.waitingForRecord === true
        ? "Waiting for chat information."
        : takingTooLongDetail(axes, input, host),
    settled: false,
    spinner: hasHandle && axes.evidence !== "stalled-closed",
    layout: "card",
    offersHostUpdate: input.hostBehindClient,
    offersTryAgain: hasHandle || input.canRetryWithoutHandle === true,
    offersReport: true,
    code,
  };
}

/** Arms 1 and 2, worded from the fatal close. */
function failedView(
  kind: "failed" | "failed-host-update",
  fatal: ChatTileFatalDetails,
  input: ChatPreContentInput,
): ChatPreContentView {
  const copy = describeFatalCopy(fatal, kind === "failed-host-update", input);
  return {
    kind,
    headline: copy.paneTitle,
    detail: copy.detail,
    settled: true,
    spinner: false,
    layout: "card",
    offersHostUpdate: copy.offersHostUpdate,
    offersTryAgain: input.session !== null && copy.offersTryAgain,
    offersReport: true,
    code: fatal.code,
  };
}

/**
 * What Report issue sends from this body.
 *
 * Arms 1 and 2 report the host's verdict and its code, as they always have.
 * The rest report the wait itself, built only from fixed copy and stable
 * tokens - never host free text, per `report-issue-context.ts` - and carry the
 * host's code when a retryable close brought one. The component builds this
 * at click time, because `elapsedMs` is only true then.
 */
export function chatPreContentReport(
  input: ChatPreContentInput,
  elapsedMs: number,
): ReportIssueContext {
  const fatalClose = input.session?.fatalClose ?? null;
  if (fatalClose !== null) {
    return createReportIssueContext({
      title: describeFatalCopy(
        fatalClose,
        chatPreContentAxes(input).fatal === "host-update",
        input,
      ).reportTitle,
      message: "The agent could not be opened.",
      code: fatalClose.code,
      source: "Agent",
    });
  }
  const axes = chatPreContentAxes(input);
  return createReportIssueContext({
    title: "This agent hasn't loaded",
    message: [
      `stage=${classifyChatPreContent(axes)}`,
      `evidence=${axes.evidence}`,
      `attempts=${String(input.session?.retries?.count ?? 0)}`,
      `elapsedS=${String(Math.max(0, Math.floor(elapsedMs / 1000)))}`,
      `stream=${input.session?.connectionStatus ?? "none"}`,
      `lease=${leaseToken(input.lease)}`,
      `strip=${axes.strip}`,
    ].join(" "),
    code: input.session?.retries?.code ?? null,
    source: "Agent",
  });
}

/** A dead lease carries its reason, because arm 3's words differ by it. */
function leaseToken(lease: HostLeaseSnapshot | null): string {
  if (lease === null) return "none";
  if (lease.status === "dead") return `dead:${lease.dead.reason}`;
  return lease.status;
}

/**
 * The fatal close behind arms 1 and 2. The classifier answers those two only
 * for a fatal close read off this same input, so this cannot throw; it exists
 * so the words are read off the close rather than a cast.
 */
function fatalCloseOf(input: ChatPreContentInput): ChatTileFatalDetails {
  const fatalClose = input.session?.fatalClose ?? null;
  if (fatalClose === null) {
    throw new Error("A failed arm was classified without a fatal close");
  }
  return fatalClose;
}

/** The dead lease behind arm 3, on the same terms as {@link fatalCloseOf}. */
function deadStateOf(input: ChatPreContentInput): HostLeaseDeadState {
  if (input.lease?.status !== "dead") {
    throw new Error("host-gone was classified without a dead lease");
  }
  return input.lease.dead;
}

function sentenceCase(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function describeAttempts(count: number): string {
  return count === 1 ? "1 attempt" : `${String(count)} attempts`;
}

/**
 * Arm 5's headline, by strip first: under a strip the body says what happens
 * to this agent and leaves the host's state to the strip, and with no strip it
 * says what it is waiting on.
 *
 * Under an offline strip the host cannot be restarting, because
 * `useHostReachability` turns an expected restart back to `host-starting`.
 * `up` and `dead` never reach this arm; they share the no-strip default.
 */
function waitingForHostHeadline(
  axes: ChatPreContentAxes,
  hostKind: HostReachabilityHostKind,
  host: string,
  chatKind: ChatTitleKind,
): string {
  if (axes.strip === "starting") {
    return `This ${chatNoun(chatKind)} will open once ${host} is ready.`;
  }
  if (axes.strip === "offline") {
    return `This ${chatNoun(chatKind)} will open once ${host} is available.`;
  }
  switch (axes.host) {
    case "restarting":
      return `Waiting for ${host} to restart…`;
    case "starting":
      // A local host starting is a process booting on this machine; a remote
      // one is only a connection this client has not made yet.
      return hostKind === "local"
        ? `Waiting for ${host} to start…`
        : `Connecting to ${host}…`;
    case "unknown":
    case "up":
    case "dead":
      return `Connecting to ${host}…`;
  }
}

/**
 * Arm 3's second line: what the reader can do about a remote host that is
 * offline. The other machine is the one that needs a person, and the strip
 * above lets the owner change hosts. A local host's own recovery, and a removed or incompatible
 * host, keep the headline alone. So does a host this client holds a ready
 * live session to: that machine is already on and running Traycer, and only
 * the lease has not caught up.
 */
function hostGoneDetail(
  axes: ChatPreContentAxes,
  input: ChatPreContentInput,
  host: string,
): string | null {
  if (input.hostKind !== "remote" || input.hasReadySession) return null;
  if (deadStateOf(input).reason !== "offline") return null;
  // Says what to do on that machine and nothing about its power: a lease
  // reads offline whether the machine is off or only unreachable from here.
  const openThere = `Open Traycer on ${host}`;
  return axes.strip === "offline"
    ? `${openThere}, or change host.`
    : `${openThere}.`;
}

/** Arm 4's second line, first match wins. */
function takingTooLongDetail(
  axes: ChatPreContentAxes,
  input: ChatPreContentInput,
  host: string,
): string {
  const evidence = axes.evidence;
  const Host = sentenceCase(host);
  if (evidence === "stalled-closed") {
    return `The connection to ${host} was lost.`;
  }
  if (axes.strip === "offline") {
    return `It will open here once ${host} is available.`;
  }
  if (axes.host === "restarting") {
    return `${Host} is still restarting. ${KEEPS_RETRYING}`;
  }
  if (axes.host === "starting" && input.hostKind === "local") {
    return `${Host} hasn't started yet. ${KEEPS_RETRYING}`;
  }
  if (axes.host === "starting" || axes.host === "unknown") {
    return `${Host} hasn't answered yet. ${KEEPS_RETRYING}`;
  }
  return (
    cloudUnreachableDetail(axes, input, host) ??
    liveHostDetail(evidence, input.session, host)
  );
}

/** Arm 4's second line while the host is up, by what the stream has shown. */
function liveHostDetail(
  evidence: Exclude<ChatPreContentEvidence, "stalled-closed">,
  session: ChatPreContentSession | null,
  host: string,
): string {
  const Host = sentenceCase(host);
  switch (evidence) {
    case "refused":
      return `${Host} has not opened it after ${describeAttempts(session?.retries?.count ?? 0)}. ${KEEPS_RETRYING}`;
    case "silent":
      return `${Host} is connected but hasn't sent it yet. It will appear here as soon as it arrives.`;
    case "connecting":
      return `${Host} hasn't accepted the connection yet. ${KEEPS_RETRYING}`;
    case "reconnecting":
      return `Still reconnecting to ${host}. ${KEEPS_RETRYING}`;
    case "no-handle":
      return `${Host} hasn't answered.`;
  }
}

/** Arm 6's second line from 20s, by what the stream has shown. */
function loadingDetail(evidence: ChatPreContentEvidence, host: string): string {
  switch (evidence) {
    case "silent":
      return `Taking longer than usual. It will appear here as soon as ${host} sends it.`;
    case "connecting":
      return `Still connecting to ${host}. ${KEEPS_RETRYING}`;
    case "reconnecting":
      return `Reconnecting to ${host}. ${KEEPS_RETRYING}`;
    // No handle yet: there is no connection to describe, only the wait on the
    // host. `refused` and `stalled-closed` never reach this arm; both escalate
    // while the host is up.
    case "no-handle":
    case "refused":
    case "stalled-closed":
      return `Taking longer than usual. Waiting for ${host}.`;
  }
}

interface ChatTileFatalCopy {
  readonly paneTitle: string;
  /** The second line, or `null` for none. */
  readonly detail: string | null;
  readonly reportTitle: string;
  readonly offersHostUpdate: boolean;
  /** Whether another attempt could open it; the handle is checked apart. */
  readonly offersTryAgain: boolean;
}

/**
 * What a fatal close tells the reader to DO.
 *
 * The host-update arm is decided by the host's own statements and never by
 * relative versions, which is the whole point: `HOST_OLDER_THAN_DATA` says a
 * store on that machine was written by a build newer than the one serving it,
 * so an app at 1.3 talking to a host at 1.4 still needs the HOST to move.
 * Routing this through `describeVersionSkew` answered "Your app is too old"
 * for exactly that case and hid the only action that could help.
 *
 * `CHAT_STORE_UNUSABLE` is the neighbouring code and is deliberately NOT here.
 * The host emits it for a malformed stamp, a shape that disagrees with its
 * stamp, or failed integrity verification, and says so at the emitting site:
 * "the remedy differs - this one needs a repair or a support report, not a
 * host update". Its body is the generic one, whose Report issue is that
 * report.
 *
 * A verdict on the task itself takes {@link taskVerdictCopy}'s words.
 */
function describeFatalCopy(
  details: ChatTileFatalDetails,
  offersHostUpdate: boolean,
  { chatKind, hostLabel }: Pick<ChatPreContentInput, "chatKind" | "hostLabel">,
): ChatTileFatalCopy {
  // The reason's `CODE: ` prefix repeats the code the report carries.
  const reason = details.reason
    .replace(/^[A-Z_]+:\s*/, "")
    .replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
  if (offersHostUpdate) {
    return {
      paneTitle: HOST_UPDATE_SKEW_COPY.title,
      // An incompatible host's reason is a list of internal method names.
      detail:
        details.code === "INCOMPATIBLE"
          ? olderComputerNotice(hostLabel, chatKind)
          : reason,
      reportTitle: HOST_UPDATE_SKEW_COPY.title,
      offersHostUpdate: true,
      offersTryAgain: true,
    };
  }
  const verdict = taskVerdictCopy(details);
  if (verdict !== null) {
    return {
      paneTitle: verdict.headline,
      detail: null,
      reportTitle: verdict.title,
      offersHostUpdate: false,
      offersTryAgain: verdict.offersTryAgain,
    };
  }
  if (details.code === CHAT_MOVE_FAILED) {
    return {
      paneTitle: `This ${chatNoun(chatKind)} couldn’t move to ${tileHostName(hostLabel)}.`,
      detail: reason,
      reportTitle: "This agent could not be moved",
      offersHostUpdate: false,
      offersTryAgain: true,
    };
  }
  return {
    paneTitle: `This ${chatNoun(chatKind)} could not be opened.`,
    detail: fatalDetail(details.code, reason, hostLabel),
    reportTitle: "This agent could not be opened",
    offersHostUpdate: false,
    offersTryAgain: true,
  };
}

/** The second line of a plain verdict: the host's reason, where it helps. */
function fatalDetail(
  code: string,
  reason: string,
  hostLabel: string | null,
): string | null {
  switch (code) {
    // An index state is not an actionable reason for the reader.
    case "CHAT_INDEX_UNAVAILABLE":
      return null;
    // The host's reason names ids. It answers a missing chat and one the
    // reader may not see alike, so the words must cover both.
    case "CHAT_NOT_VISIBLE":
      return `It isn't on ${tileHostName(hostLabel)}, or you don't have access to it.`;
    default:
      return reason;
  }
}

// A collaborator can copy shared history but cannot move someone else's chat.
export function canChangeOfflineHost(
  reason: ChatDeadTileBannerReason,
  owner: {
    readonly ownedByViewer: boolean;
    readonly environmentOwned: boolean;
  },
): boolean {
  return (
    reason === "host-offline" && (owner.ownedByViewer || owner.environmentOwned)
  );
}
