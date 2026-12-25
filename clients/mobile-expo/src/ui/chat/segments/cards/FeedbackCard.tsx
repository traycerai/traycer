import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import type { ToolCallFeedbackDraftStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  ChatFeedbackDraftDecision,
  ChatFeedbackDraftErrorCode,
} from "@traycer/protocol/host/chat/feedback-draft";
import { chatNoun } from "@/lib/display-title";
import { ownValue } from "@/lib/own-value";
import { call, type Answer } from "../../../../live/directory/rpc";
import { useNavigator } from "../../../shell/navigator";
import { useCarryTranscript, useTranscript } from "../context";
import {
  Alert,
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
import { useChatState, useSession } from "./session";

type Draft = ToolCallFeedbackDraftStamp;

const categories: Readonly<Record<string, string>> = {
  tool_problem: "Tool problem",
  missing_capability: "Missing capability",
  unmet_user_expectation: "Didn't work as expected",
  suggestion: "Suggestion",
};

const settledWords = {
  sent: "Sent",
  skipped: "Skipped",
  unknown: "Reviewed",
} as const;

/** "agent", "bot", "thread" or "worker", for the chat this card is in. */
function useChatNoun(): string {
  const { kind } = useTranscript().chat;
  return chatNoun(kind === "worker" ? "agent" : (kind ?? "chat"));
}

/** A note about Traycer the agent drafted. Nothing goes out until Send. */
export function FeedbackCard({
  blockId,
  stamp,
  askedAt,
}: {
  blockId: string;
  stamp: Draft;
  askedAt: number | null;
}) {
  const [decided, setDecided] = useState<Draft | null>(null);
  const open = (draft: Draft) =>
    draft.state === "pending" || draft.state === "failed";
  const draft = decided !== null && open(stamp) ? decided : stamp;
  const about = [
    ownValue(categories, draft.category) ?? "Feedback",
    ...(draft.toolName === null ? [] : [draft.toolName]),
  ].join(" · ");
  if (draft.state === "pending" || draft.state === "failed")
    return (
      <OpenDraft
        blockId={blockId}
        draft={draft}
        about={about}
        askedAt={askedAt}
        onDecided={setDecided}
      />
    );
  return (
    <SettledCard
      label="Feedback for Traycer"
      kind={about}
      verdict={{
        ...verdictOf(draft.state === "sent" ? "answered" : "skipped"),
        words: settledWords[draft.state],
      }}
      subject={"Feedback for Traycer · " + about}
      mono={false}
      at={null}
      link={null}
      notice={null}
    >
      <Fields draft={draft} />
      {draft.state === "sent" ? <Why>Sent to the Traycer team.</Why> : null}
    </SettledCard>
  );
}

function refusalLine(code: ChatFeedbackDraftErrorCode, noun: string): string {
  switch (code) {
    case "not-allowed":
      return `Nothing was sent: you can't act on this ${noun}.`;
    case "session-unavailable":
      return `Nothing was sent: this ${noun}'s host isn't available.`;
    case "not-draft-block":
    case "already-decided":
      return "Nothing was sent: this feedback draft can't be decided.";
  }
}

function OpenDraft({
  blockId,
  draft,
  about,
  askedAt,
  onDecided,
}: {
  blockId: string;
  draft: Draft;
  about: string;
  askedAt: number | null;
  onDecided: (draft: Draft) => void;
}) {
  const { computer, taskId, chat } = useTranscript();
  const { remote } = computer;
  const colors = useCardColors();
  const navigator = useNavigator();
  const carry = useCarryTranscript();
  const noun = useChatNoun();
  const canAct = useChatState(
    useSession(),
    (state) => (state.access === null ? null : state.access.canAct),
    null,
  );
  const [diagnostics, setDiagnostics] = useState(draft.suggestDiagnostics);
  const [busy, setBusy] = useState<ChatFeedbackDraftDecision | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const readOnly =
    canAct === false
      ? `Only someone who can act in this ${noun} can send it.`
      : remote !== null &&
          remote.unaryVersion("chat.feedbackDraft.decide") === null
        ? "Update Traycer on this computer to send it."
        : null;
  const away = remote === null;
  const block = { epicId: taskId, chatId: chat.id, blockId };
  const decide = (decision: ChatFeedbackDraftDecision) => {
    if (remote === null) return;
    commit();
    setBusy(decision);
    setProblem(null);
    call(
      remote,
      "chat.feedbackDraft.decide",
      {
        ...block,
        decision,
        includeDiagnostics: decision === "send" && diagnostics,
        clientActionId: globalThis.crypto.randomUUID(),
      },
      null,
    )
      .then((answer) => {
        if (answer.feedbackDraft !== null) onDecided(answer.feedbackDraft);
        else if (answer.kind === "error") {
          refused();
          setProblem(refusalLine(answer.code, noun));
        }
      })
      .catch(() => {
        refused();
        setProblem("Couldn't send the feedback");
      })
      .finally(() => setBusy(null));
  };
  const held = away || canAct === null || busy !== null;
  return (
    <OpenCard
      label="Feedback for Traycer"
      kind={"Feedback for Traycer · " + about}
      waiting={false}
      at={askedAt}
      aside={null}
      footer={
        readOnly !== null ? (
          <Why>{readOnly}</Why>
        ) : (
          <View style={styles.actions}>
            <View style={styles.toggle}>
              <View style={styles.toggleText}>
                <Text style={[styles.value, { color: colors.text }]}>
                  Include diagnostic data
                </Text>
                <Why>
                  {draft.suggestDiagnostics
                    ? "The agent suggested this. You can turn it off. "
                    : "Logs from this machine and app and host details, as in Report an issue. "}
                  <Text
                    accessibilityRole="link"
                    disabled={away}
                    suppressHighlighting
                    onPress={() =>
                      navigator.present({
                        title: "Diagnostic data",
                        detents: "half",
                        render: () => carry(<Diagnostics {...block} />),
                      })
                    }
                    style={{ color: colors.link }}
                  >
                    View
                  </Text>
                </Why>
              </View>
              <Switch
                accessibilityLabel="Include diagnostic data"
                value={diagnostics}
                onValueChange={setDiagnostics}
                disabled={held}
              />
            </View>
            <Buttons
              main={
                <CardButton
                  label="Send"
                  look="primary"
                  busy={busy === "send"}
                  disabled={held}
                  symbol={null}
                  press={() => decide("send")}
                />
              }
              others={
                <CardButton
                  label="Skip"
                  look="secondary"
                  busy={busy === "skip"}
                  disabled={held}
                  symbol={null}
                  press={() => decide("skip")}
                />
              }
            />
            {away ? (
              <Why>
                This feedback draft is unavailable. Try again when its computer
                is connected.
              </Why>
            ) : null}
          </View>
        )
      }
    >
      <Why>
        Drafted a note for the Traycer team. It hasn&apos;t been sent; you can
        review it below.
      </Why>
      <Fields draft={draft} />
      {draft.state === "failed" ? (
        <Alert>
          {`Not sent${
            draft.failureReason === null
              ? ""
              : `: ${draft.failureReason.replace(/\.$/, "")}`
          }. You can try again.`}
        </Alert>
      ) : null}
      {problem === null ? null : <Alert>{problem}</Alert>}
    </OpenCard>
  );
}

function Fields({ draft }: { draft: Draft }) {
  return (
    <View style={styles.fields}>
      <Field label="Trying to do" value={draft.goal} />
      <Field label="What happened" value={draft.observed} />
      {draft.suggestion === null ? null : (
        <Field label="Suggestion" value={draft.suggestion} />
      )}
    </View>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  const colors = useCardColors();
  return (
    <View style={styles.field}>
      <Why>{label}</Why>
      <Text selectable style={[styles.value, { color: colors.text }]}>
        {value}
      </Text>
    </View>
  );
}

/** What Send attaches while the switch is on. */
function Diagnostics(block: {
  epicId: string;
  chatId: string;
  blockId: string;
}) {
  const { remote } = useTranscript().computer;
  const { epicId, chatId, blockId } = block;
  const [preview, setPreview] = useState<
    Answer<"chat.feedbackDraft.preview"> | "failed" | null
  >(null);
  useEffect(() => {
    if (remote === null) return;
    const reading = new AbortController();
    call(
      remote,
      "chat.feedbackDraft.preview",
      { epicId, chatId, blockId },
      reading.signal,
    ).then(
      (answer) => setPreview(answer),
      () => {
        if (!reading.signal.aborted) setPreview("failed");
      },
    );
    return () => reading.abort();
  }, [blockId, chatId, epicId, remote]);
  if (preview === null) return <ActivityIndicator style={styles.wait} />;
  return (
    <ScrollView contentContainerStyle={styles.sheet}>
      {preview === "failed" || preview.kind === "error" ? (
        <Why>The diagnostic data could not be read.</Why>
      ) : (
        <>
          <Why>What Send attaches when this is on.</Why>
          {preview.details.map((detail) => (
            <Field
              key={detail.label}
              label={detail.label}
              value={detail.value}
            />
          ))}
          <Mono text={preview.logTail} />
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  fields: { gap: 10 },
  field: { gap: 2 },
  value: { fontSize: 17, lineHeight: 22 },
  actions: { gap: 12 },
  toggle: { flexDirection: "row", alignItems: "center", gap: 12 },
  toggleText: { flex: 1, gap: 2 },
  wait: { padding: 32 },
  sheet: { padding: 20, gap: 14 },
});
