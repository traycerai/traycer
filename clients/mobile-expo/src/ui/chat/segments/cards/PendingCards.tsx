import { useEffect, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type {
  ChatApprovalState,
  ChatFileEditApprovalState,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  approvalCardText,
  fileEditApprovalHeading,
} from "@traycer/protocol/host/agent/gui/approval-text";
import { shownPath } from "@traycer/protocol/host/agent/gui/path-display";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { deriveToolInputSummary } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import {
  APPROVAL_PAUSED_LINE,
  approvalWaitLine,
  INDIVIDUAL_APPROVAL_MARKER,
  individualApprovalCountLine,
  judgeWaitDisclosure,
} from "@/components/chat/segments/approval-card-disclosure";
import {
  approvalIdsLeftOutOfApproveAll,
  approvalNeedsIndividualDecision,
  bulkApprovableApprovals,
  bulkApprovableFileEditApprovals,
  humanActionableApprovals,
  visibleComposerApprovals,
} from "@/components/epic-canvas/renderers/chat-approval-visibility";
import { mentionRootsFromWorktreeBinding } from "@/hooks/composer/use-workspace-mention-roots";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { useTranscriptState } from "../context";
import { CallDetails, DisplayFacts, Paths, RuledReason } from "./CallDetails";
import {
  Ask,
  CardButton,
  commit,
  OpenCard,
  refused,
  useCardColors,
  Why,
} from "./kit";
import { NeedsYou } from "./NeedsYou";
import {
  interviewBusy,
  pendingInterview,
  stuckInterviews,
  useAsksSimply,
} from "./pending";
import { FullInterview, SimpleInterview } from "./PendingInterview";
import { useChatState, useSession } from "./session";
import { SoftScroll } from "./SoftScroll";

const noApprovals: ChatSessionState["pendingApprovals"] = [];
const noEdits: ChatSessionState["pendingFileEditApprovals"] = [];

/**
 * What waits on the person, above the message field: how much is open, then
 * the approvals and the question the turn itself waits on. Empty when nothing
 * does.
 */
export function PendingCards() {
  const session = useSession();
  const { height } = useWindowDimensions();
  const approvals = useChatState(
    session,
    (state) => state.pendingApprovals,
    noApprovals,
  );
  const edits = useChatState(
    session,
    (state) => state.pendingFileEditApprovals,
    noEdits,
  );
  const question = useChatState(session, pendingInterview, null);
  const stuck = useChatState(session, stuckInterviews, "");
  const simple = useAsksSimply(question);
  const calls = visibleComposerApprovals(approvals);
  return (
    <View pointerEvents="box-none" style={styles.waiting}>
      <NeedsYou />
      {calls.length === 0 &&
      edits.length === 0 &&
      question === null &&
      stuck.length === 0 ? null : (
        <SoftScroll maxHeight={height * 0.55} style={styles.stack}>
          {stuck.length === 0 ? null : <Stuck blockIds={stuck.split("\n")} />}
          {edits.length === 0 ? null : <FileEdits approvals={edits} />}
          {calls.length === 0 ? null : <Calls approvals={calls} />}
          {question === null ? null : simple ? (
            <SimpleInterview key={question.blockId} block={question} />
          ) : (
            <FullInterview key={question.blockId} block={question} />
          )}
        </SoftScroll>
      )}
    </View>
  );
}

/** Decides one approval, and shows which button was pressed until it is gone. */
function useDecisions(kind: "call" | "edit") {
  const session = useSession();
  const [pressed, setPressed] = useState<ReadonlyMap<string, boolean>>(
    new Map(),
  );
  const decide = (ids: readonly string[], approved: boolean) => {
    if (session === null) return;
    commit();
    const state = session.store.getState();
    const sent = ids.filter(
      (id) =>
        (kind === "call"
          ? state.approvalDecision(id, { approved })
          : state.fileEditApprovalDecision(id, { approved })) !== null,
    );
    if (sent.length < ids.length) refused();
    setPressed(
      new Map([...pressed, ...sent.map((id) => [id, approved] as const)]),
    );
  };
  const busy = useChatState(
    session,
    (state) =>
      [
        ...Object.values(state.pendingActions),
        ...Object.values(state.acceptedActions),
      ]
        .map((action) => action.approvalId)
        .filter((id) => id !== null)
        .join("\n"),
    "",
  );
  const inFlight = new Set(busy.split("\n"));
  return {
    decide,
    /** The pressed answer of an approval that is on its way. */
    going: (id: string) =>
      inFlight.has(id) ? (pressed.get(id) ?? null) : null,
  };
}

function Verdicts({
  going,
  disabled,
  decide,
}: {
  going: boolean | null;
  disabled: boolean;
  decide: (approved: boolean) => void;
}) {
  return (
    <View style={styles.pair}>
      <CardButton
        label="Deny"
        look="secondary"
        symbol={null}
        busy={going === false}
        disabled={disabled || going !== null}
        press={() => decide(false)}
      />
      <CardButton
        label="Approve"
        look="primary"
        symbol={null}
        busy={going === true}
        disabled={disabled || going !== null}
        press={() => decide(true)}
      />
    </View>
  );
}

function AllVerdicts({
  approvable,
  answerable,
  disabled,
  decide,
}: {
  approvable: readonly string[];
  answerable: readonly string[];
  disabled: boolean;
  decide: (ids: readonly string[], approved: boolean) => void;
}) {
  return (
    <View style={styles.pair}>
      <CardButton
        label="Deny all"
        look="secondary"
        symbol={null}
        busy={false}
        disabled={disabled}
        press={() => decide(answerable, false)}
      />
      <CardButton
        label="Approve all"
        look="primary"
        symbol={null}
        busy={false}
        disabled={disabled || approvable.length === 0}
        press={() => decide(approvable, true)}
      />
    </View>
  );
}

function Pending({ count, single }: { count: number; single: number }) {
  const colors = useCardColors();
  return (
    <Text numberOfLines={1} style={[styles.pending, { color: colors.muted }]}>
      {[
        `${count} pending`,
        ...(single > 0 ? [individualApprovalCountLine(single)] : []),
      ].join(" · ")}
    </Text>
  );
}

function Divider() {
  const colors = useCardColors();
  return (
    <View style={[styles.divider, { backgroundColor: colors.hairline }]} />
  );
}

function Calls({ approvals }: { approvals: readonly ChatApprovalState[] }) {
  const { canAct } = useTranscriptState();
  const { decide, going } = useDecisions("call");
  const answerable = humanActionableApprovals(approvals);
  const approvable = bulkApprovableApprovals(approvals);
  const single = approvalIdsLeftOutOfApproveAll(approvals);
  const bulk = answerable.length >= 2;
  return (
    <OpenCard
      label="Approval needed"
      kind={answerable.length === 0 ? "Auto mode" : "Approval"}
      waiting={answerable.length > 0}
      at={null}
      aside={
        bulk ? <Pending count={answerable.length} single={single.size} /> : null
      }
      footer={
        bulk ? (
          <AllVerdicts
            approvable={approvable.map((one) => one.approvalId)}
            answerable={answerable.map((one) => one.approvalId)}
            disabled={!canAct}
            decide={decide}
          />
        ) : null
      }
    >
      {approvals.map((approval, index) => (
        <View key={approval.approvalId} style={styles.item}>
          {index === 0 ? null : <Divider />}
          <Call approval={approval} />
          {bulk && single.has(approval.approvalId) ? (
            <Why>{INDIVIDUAL_APPROVAL_MARKER}</Why>
          ) : null}
          {approval.reviewing === null ? (
            <Verdicts
              going={going(approval.approvalId)}
              disabled={!canAct}
              decide={(approved) => decide([approval.approvalId], approved)}
            />
          ) : (
            <Reviewing
              stage={approval.reviewing}
              startedAt={approval.requestedAt}
            />
          )}
        </View>
      ))}
    </OpenCard>
  );
}

function Call({ approval }: { approval: ChatApprovalState }) {
  const waited =
    approval.reviewing === null
      ? approvalWaitLine({
          requestedAt: approval.requestedAt,
          nowMs: Date.now(),
        })
      : null;
  return (
    <>
      <CallDetails
        toolName={approval.toolName}
        text={approvalCardText(
          approval.toolName,
          deriveToolInputSummary(approval.toolName, approval.input),
          approval.description,
          deriveToolInputDetail(approval.toolName, approval.input),
        )}
      />
      <DisplayFacts facts={approval.displayFacts ?? []} />
      <RuledReason approval={approval} />
      {waited === null ? null : (
        <Why>{`${waited}. ${APPROVAL_PAUSED_LINE}`}</Why>
      )}
    </>
  );
}

/** Auto mode is deciding: nobody can answer yet. Ticks only while it is shown. */
function Reviewing({
  stage,
  startedAt,
}: {
  stage: NonNullable<ChatApprovalState["reviewing"]>;
  startedAt: number;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const wait = judgeWaitDisclosure(
    Math.max(0, Math.floor((now - startedAt) / 1000)),
  );
  const words =
    stage === "checking"
      ? "Auto mode is checking"
      : "Auto mode is reading the conversation";
  return (
    <View>
      <Why>
        {wait.elapsedLabel === null ? words : `${words} · ${wait.elapsedLabel}`}
      </Why>
      {wait.capNotice === null ? null : <Why>{wait.capNotice}</Why>}
    </View>
  );
}

function FileEdits({
  approvals,
}: {
  approvals: readonly ChatFileEditApprovalState[];
}) {
  const { canAct } = useTranscriptState();
  const { decide, going } = useDecisions("edit");
  const binding = useChatState(
    useSession(),
    (state) => state.worktreeBinding,
    null,
  );
  const roots = mentionRootsFromWorktreeBinding(binding);
  const approvable = bulkApprovableFileEditApprovals(approvals);
  const bulk = approvals.length >= 2;
  return (
    <OpenCard
      label="File edit approval"
      kind="File edit"
      waiting
      at={null}
      aside={
        bulk ? (
          <Pending
            count={approvals.length}
            single={approvals.length - approvable.length}
          />
        ) : null
      }
      footer={
        bulk ? (
          <AllVerdicts
            approvable={approvable.map((one) => one.approvalId)}
            answerable={approvals.map((one) => one.approvalId)}
            disabled={!canAct}
            decide={decide}
          />
        ) : null
      }
    >
      {approvals.map((approval, index) => (
        <View key={approval.approvalId} style={styles.item}>
          {index === 0 ? null : <Divider />}
          <Ask>{fileEditApprovalHeading(approval)}</Ask>
          <Paths paths={approval.paths.map((path) => shownPath(path, roots))} />
          <DisplayFacts facts={approval.displayFacts ?? []} />
          {bulk && approvalNeedsIndividualDecision(approval) ? (
            <Why>{INDIVIDUAL_APPROVAL_MARKER}</Why>
          ) : null}
          <Verdicts
            going={going(approval.approvalId)}
            disabled={!canAct}
            decide={(approved) => decide([approval.approvalId], approved)}
          />
        </View>
      ))}
    </OpenCard>
  );
}

/** Frees a chat held by a question that no card can show any more. */
function Stuck({ blockIds }: { blockIds: readonly string[] }) {
  const { canAct } = useTranscriptState();
  const session = useSession();
  const busy = useChatState(
    session,
    (state) => blockIds.some((id) => interviewBusy(state, id)),
    false,
  );
  const several = blockIds.length > 1;
  return (
    <OpenCard
      label="Unanswerable question"
      kind="Question"
      waiting
      at={null}
      aside={null}
      footer={
        <CardButton
          label={
            several
              ? `Dismiss ${blockIds.length} questions`
              : "Dismiss question"
          }
          look="secondary"
          symbol={null}
          busy={busy}
          disabled={!canAct}
          press={() => {
            commit();
            for (const id of blockIds)
              session?.store
                .getState()
                .interviewSkip(
                  id,
                  "Dismissed by the user: this question could no longer be answered.",
                  undefined,
                );
          }}
        />
      }
    >
      <Ask>
        {several
          ? `This chat is waiting on ${blockIds.length} questions that can no longer be shown.`
          : "This chat is waiting on a question that can no longer be shown."}
      </Ask>
      <Why>
        {several
          ? "Sending is blocked until they are resolved. Dismissing them records the questions as unanswered and unblocks the composer."
          : "Sending is blocked until it is resolved. Dismissing it records the question as unanswered and unblocks the composer."}
      </Why>
    </OpenCard>
  );
}

const styles = StyleSheet.create({
  waiting: { gap: 8, flexShrink: 1 },
  stack: { gap: 8 },
  item: { gap: 10 },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
  pair: { flexDirection: "row", gap: 8 },
  pending: { fontSize: 13, lineHeight: 18, flexShrink: 1 },
});
