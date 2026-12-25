import { type ReactNode, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  fileEditApprovalHeading,
  fileEditPathSummary,
} from "@traycer/protocol/host/agent/gui/approval-text";
import { bareToolName } from "@traycer/protocol/host/agent/gui/activity-step-label";
import { shownPath } from "@traycer/protocol/host/agent/gui/path-display";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import { toolHeaderLine } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import type {
  ChatRequestSettlement,
  ChatRequestStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import {
  denialNote,
  type PermissionSubject,
  toolPermissionText,
} from "@/components/chat/segments/request-card-text";
import { mentionRootsFromWorktreeBinding } from "@/hooks/composer/use-workspace-mention-roots";
import type { RequestDecision } from "@/stores/chats/chat-session-store";
import { useTranscript, useTranscriptState } from "../context";
import {
  CallDetails,
  DisplayFacts,
  JudgeReason,
  Paths,
  useRuleDraft,
} from "./CallDetails";
import { Field } from "./choices";
import { SettledFacts, Undelivered } from "./delivery";
import {
  Ask,
  Buttons,
  CardButton,
  commit,
  Mono,
  OpenCard,
  refused,
  SettledCard,
  useCardColors,
  verdictOf,
  Why,
} from "./kit";
import { useOwnerName } from "./people";
import { useAnswerLink } from "./placements";
import {
  type RequestSession,
  useChatState,
  useRequest,
  useSession,
} from "./session";

type PermissionRequest = Extract<ChatRequest, { kind: "permission" }>;
type Approval = PermissionRequest["payload"]["approval"];

const REMOVE_RULE = "permissionAllows.removeRule";

const family = "Agents working with it may not be asked either.";

/** The worker a request drawn in its parent's chat is for. */
export interface WorkerLink {
  readonly name: string;
  readonly open: () => void;
}

/** A permission the agent asked for without stopping. */
export function PermissionCard({
  subject: recorded,
  stamp,
  worker,
}: {
  subject: PermissionSubject;
  stamp: ChatRequestStamp;
  worker: WorkerLink | null;
}) {
  const request = useRequest(stamp.requestId, "permission");
  const binding = useChatState(
    request.session,
    (state) => state.worktreeBinding,
    null,
  );
  const approval = request.live?.payload.approval ?? null;
  let subject = recorded;
  if (recorded.kind === "fileEdit") {
    const roots = mentionRootsFromWorktreeBinding(binding);
    const paths =
      approval?.kind === "fileEdit" ? approval.card.paths : recorded.paths;
    subject = {
      ...recorded,
      paths: paths.map((path) => shownPath(path, roots)),
    };
  }
  const settlement = stamp.settlement ?? request.settlement;
  return settlement === null ? (
    <OpenPermission
      requestId={stamp.requestId}
      subject={subject}
      request={request}
      worker={worker}
    />
  ) : (
    <SettledPermission
      requestId={stamp.requestId}
      subject={subject}
      request={request}
      settlement={settlement}
    />
  );
}

function OpenPermission({
  requestId,
  subject,
  request,
  worker,
}: {
  requestId: string;
  subject: PermissionSubject;
  request: RequestSession<"permission">;
  worker: WorkerLink | null;
}) {
  const colors = useCardColors();
  const ownerName = useOwnerName();
  const { live } = request;
  const approval = live?.payload.approval ?? null;
  const notMine = live !== null && !request.isOwner;
  let footer: ReactNode = null;
  if (notMine)
    footer = (
      <Why>{`Only ${ownerName ?? "the chat owner"} can answer this.`}</Why>
    );
  else if (live !== null && request.supported)
    footer = (
      <Answers
        requestId={requestId}
        live={live}
        subject={subject}
        request={request}
        worker={worker}
      />
    );
  return (
    <OpenCard
      label="Permission request from the agent"
      kind="Permission"
      waiting={!notMine}
      at={approval?.card.requestedAt ?? null}
      aside={
        worker === null ? null : (
          <Text
            numberOfLines={1}
            style={[styles.worker, { color: colors.muted }]}
          >{`For ${worker.name}`}</Text>
        )
      }
      footer={footer}
    >
      <Body subject={subject} approval={approval} />
      {live === null || live.payload.linkedRequestId === null ? null : (
        <Linked
          requestId={live.payload.linkedRequestId}
          canJump={worker === null}
        />
      )}
    </OpenCard>
  );
}

/** What the call would do, for the open card and the frozen one. */
function Body({
  subject,
  approval,
}: {
  subject: PermissionSubject;
  approval: Approval | null;
}) {
  const { focused } = useTranscriptState();
  if (subject.kind === "fileEdit") {
    const card = approval?.kind === "fileEdit" ? approval.card : null;
    return (
      <>
        <Ask>
          {card === null
            ? fileEditPathSummary(subject.operation, subject.paths)
            : fileEditApprovalHeading(card)}
        </Ask>
        <Paths paths={subject.paths} />
        {focused ? null : <DisplayFacts facts={card?.displayFacts ?? []} />}
      </>
    );
  }
  const card = approval?.kind === "tool" ? approval.card : null;
  const text = toolPermissionText(
    subject.segment,
    approval?.card.toolName ?? null,
  );
  return (
    <>
      {text.kind === "command" ? (
        <>
          <Ask>{text.isShellCall ? "Run this command?" : "Allow this?"}</Ask>
          <Mono text={text.command} />
        </>
      ) : text.kind === "description" ? (
        <Ask>{text.description ?? "Allow this?"}</Ask>
      ) : (
        <>
          <Ask>{`Use ${text.name}?`}</Ask>
          <CallDetails toolName={null} text={text.input} />
        </>
      )}
      {focused ? null : <DisplayFacts facts={card?.displayFacts ?? []} />}
      {card === null || card.reason === null ? null : (
        <JudgeReason reason={card.reason} rule={!focused} />
      )}
    </>
  );
}

/** Shown when the agent asked again in another way while one is still open. */
function Linked({
  requestId,
  canJump,
}: {
  requestId: string;
  canJump: boolean;
}) {
  const { goTo } = useTranscript();
  const blockId = useChatState(
    useSession(),
    (state) =>
      state.pendingRequests.find(
        (request) => request.id === requestId && request.settlement === null,
      )?.blockId ?? null,
    null,
  );
  if (blockId === null) return null;
  return (
    <View style={styles.stack}>
      <Why>
        This looks like another way to do something you have not answered yet.
      </Why>
      {canJump ? (
        <CardButton
          label="Show it"
          look="secondary"
          symbol={null}
          busy={false}
          disabled={false}
          press={() => goTo({ kind: "block", blockId })}
        />
      ) : null}
    </View>
  );
}

type Step = "choose" | "chat" | "deny";

function Answers({
  requestId,
  live,
  subject,
  request,
  worker,
}: {
  requestId: string;
  live: PermissionRequest;
  subject: PermissionSubject;
  request: RequestSession<"permission">;
  worker: WorkerLink | null;
}) {
  const colors = useCardColors();
  const { holdPlace } = useTranscript();
  const [step, setStep] = useState<Step>("choose");
  const [note, setNote] = useState("");
  const [pressed, setPressed] = useState<RequestDecision | null>(null);
  const { busy } = request;
  const { allowScopes: scopes, approval } = live.payload;
  const savesRules = useSavesRules();
  const draftRule = useRuleDraft(
    approval.kind === "tool" ? approval.card : null,
  );
  const go = (next: Step) => {
    holdPlace();
    setStep(next);
  };
  const decide = (decision: RequestDecision, why: string | null) => {
    commit();
    setPressed(decision);
    const sent = request.session?.store
      .getState()
      .decideRequest(requestId, decision, why);
    if (sent === null || sent === undefined) refused();
  };
  const spins = (decision: RequestDecision) => busy && pressed === decision;
  if (step === "chat") {
    const covers =
      subject.kind === "tool"
        ? "run this same call"
        : subject.paths.length === 1
          ? `edit ${subject.paths[0]}`
          : "edit these files";
    return (
      <View style={styles.stack}>
        <Text style={[styles.confirm, { color: colors.text }]}>
          {`The agent can ${covers} again in this chat without asking. ${family}`}
        </Text>
        <Buttons
          main={
            <CardButton
              label="Allow in this chat"
              look="primary"
              symbol={null}
              busy={spins("allowInChat")}
              disabled={busy}
              press={() => decide("allowInChat", null)}
            />
          }
          others={
            <CardButton
              label="Back"
              look="plain"
              symbol={null}
              busy={false}
              disabled={busy}
              press={() => go("choose")}
            />
          }
        />
      </View>
    );
  }
  if (step === "deny") {
    const why = note.trim();
    return (
      <View style={styles.stack}>
        <Field
          accessibilityLabel="Tell the agent why (optional)"
          placeholder="Tell the agent why (optional)"
          value={note}
          onChangeText={setNote}
          editable={!busy}
          autoFocus
          multiline
        />
        <Buttons
          main={
            <CardButton
              label="Deny"
              look="danger"
              symbol={null}
              busy={spins("deny")}
              disabled={busy}
              press={() => decide("deny", why.length === 0 ? null : why)}
            />
          }
          others={
            <CardButton
              label="Cancel"
              look="plain"
              symbol={null}
              busy={false}
              disabled={busy}
              press={() => go("choose")}
            />
          }
        />
      </View>
    );
  }
  return (
    <View style={styles.stack}>
      <Buttons
        main={
          scopes.includes("once") ? (
            <CardButton
              label="Allow once"
              look="primary"
              symbol={null}
              busy={spins("allowOnce")}
              disabled={busy}
              press={() => decide("allowOnce", null)}
            />
          ) : null
        }
        others={
          <>
            {scopes.includes("chat") ? (
              <CardButton
                label="Allow in this chat"
                look="secondary"
                symbol={null}
                busy={spins("allowInChat")}
                disabled={busy}
                press={() => go("chat")}
              />
            ) : null}
            {scopes.includes("always") ? (
              <CardButton
                label="Always allow"
                look="secondary"
                symbol={null}
                busy={spins("allowAlways")}
                disabled={busy}
                press={() => {
                  // Traycer there keeps only a pass for this chat, so the
                  // lasting part is a rule for the person to save.
                  if (!savesRules) draftRule?.();
                  decide("allowAlways", null);
                }}
              />
            ) : null}
          </>
        }
      />
      <View style={styles.ends}>
        {worker === null ? null : (
          <CardButton
            label={`Open ${worker.name}`}
            look="plain"
            symbol={null}
            busy={false}
            disabled={false}
            press={worker.open}
          />
        )}
        <CardButton
          label="Deny…"
          look="plain"
          symbol={null}
          busy={spins("deny")}
          disabled={busy}
          press={() => go("deny")}
        />
      </View>
    </View>
  );
}

/** The chat's computer keeps "Always allow" as a rule of the repo. */
function useSavesRules(): boolean {
  const { remote } = useTranscript().computer;
  return remote !== null && remote.unaryVersion(REMOVE_RULE) !== null;
}

function SettledPermission({
  requestId,
  subject,
  request,
  settlement,
}: {
  requestId: string;
  subject: PermissionSubject;
  request: RequestSession<"permission">;
  settlement: ChatRequestSettlement;
}) {
  const colors = useCardColors();
  const { focused } = useTranscriptState();
  const ownerName = useOwnerName();
  const link = useAnswerLink(requestId, settlement);
  const savesRules = useSavesRules();
  const summary = permissionSummary(subject);
  const sentence = outcomeSentence(
    settlement.outcome,
    subject.kind === "fileEdit",
    savesRules,
  );
  const note = denialNote(settlement);
  return (
    <SettledCard
      label="Permission request from the agent"
      kind="Permission"
      verdict={verdictOf(settlement.outcome)}
      subject={summary.text}
      mono={summary.mono}
      at={settlement.at}
      link={link}
      notice={
        <Undelivered
          requestId={requestId}
          undelivered={request.live !== null}
          request={request}
        />
      }
    >
      <Body
        subject={subject}
        approval={request.live?.payload.approval ?? null}
      />
      {note === null ? null : (
        <Text selectable style={[styles.confirm, { color: colors.text }]}>
          {`${request.isOwner ? "Your note" : "Note"}: ${note}`}
        </Text>
      )}
      {sentence === null ? null : <Why>{sentence}</Why>}
      {focused ? null : (
        <SettledFacts
          settlement={settlement}
          isOwner={request.isOwner}
          ownerName={ownerName}
          toldAt={request.toldAt}
        />
      )}
    </SettledCard>
  );
}

/** What the answer means for the call, where the verdict alone does not say. */
export function outcomeSentence(
  outcome: ChatRequestSettlement["outcome"],
  edit: boolean,
  savesRules: boolean,
): string | null {
  const again = edit
    ? "The agent can make this edit again in this chat without asking."
    : "The agent can run this again in this chat without asking.";
  switch (outcome) {
    case "allowedInChat":
      return `${again} ${family}`;
    case "allowedAlways":
      return savesRules
        ? "The agent can do this in this repo from now on without asking."
        : again;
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

function permissionSummary(subject: PermissionSubject): {
  readonly text: string;
  readonly mono: boolean;
} {
  if (subject.kind === "fileEdit")
    return {
      text: fileEditPathSummary(subject.operation, subject.paths),
      mono: false,
    };
  const { segment } = subject;
  if (segment.inputDetail?.kind === "command")
    return { text: segment.inputDetail.command, mono: true };
  return {
    text:
      toolHeaderLine(
        segment.toolName,
        segment.inputSummary,
        segment.inputDetail,
      ) ??
      (segment.toolName === null ? null : bareToolName(segment.toolName)) ??
      segment.description ??
      "Permission",
    mono: true,
  };
}

const styles = StyleSheet.create({
  stack: { gap: 10 },
  worker: { fontSize: 13, lineHeight: 18, flexShrink: 1 },
  confirm: { fontSize: 15, lineHeight: 20 },
  ends: { flexDirection: "row", gap: 8 },
});
