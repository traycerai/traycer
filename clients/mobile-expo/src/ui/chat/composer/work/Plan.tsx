import { useState } from "react";
import { ScrollView, StyleSheet, TextInput, View } from "react-native";
import type {
  ChatCodexGoalAction,
  CodexGoal,
} from "@traycer/protocol/host/agent/gui/codex-goal";
import {
  CODEX_GOAL_STATUS_LABEL,
  codexGoalStatusControl,
  codexGoalUsage,
} from "@/components/chat/chat-codex-goal";
import type { SegmentTodoItem } from "@/stores/composer/chat-store";
import { call } from "../../../../live/directory/rpc";
import { useAppearance } from "../../../appearance";
import { AppText, Chip, haptic, Symbol, toast } from "../../../parts";
import { useChatState, useSession } from "../../segments/cards/session";
import { mayAct } from "../access";
import type { WorkPlace } from "./data";

const MARKS = {
  completed: { symbol: "checkmark.circle.fill", tone: "success" },
  in_progress: { symbol: "circle.dotted", tone: "accent" },
  pending: { symbol: "circle", tone: "muted" },
  cancelled: { symbol: "xmark.circle", tone: "muted" },
} as const;

/** The agent's own plan. */
export function TodoList({ items }: { items: readonly SegmentTodoItem[] }) {
  const { colors } = useAppearance();
  const cancelled = items.filter(({ status }) => status === "cancelled").length;
  const done = items.filter(({ status }) => status === "completed").length;
  return (
    <ScrollView contentContainerStyle={styles.list}>
      <AppText kind="footnote" tone="muted">
        {`${done}/${items.length} done${cancelled > 0 ? `, ${cancelled} cancelled` : ""}`}
      </AppText>
      {items.map(({ id, status, text, activeForm }) => {
        const { symbol, tone } = MARKS[status];
        const over = status === "completed" || status === "cancelled";
        return (
          <View key={id} accessible style={styles.item}>
            <Symbol name={symbol} size={18} color={colors[tone]} />
            <AppText
              kind="subhead"
              tone={over ? "muted" : "text"}
              weight={status === "in_progress" ? "500" : "400"}
              accessibilityLabel={`${text}, ${status.replace("_", " ")}`}
              style={[styles.words, status === "cancelled" && styles.struck]}
            >
              {status === "in_progress" ? (activeForm ?? text) : text}
            </AppText>
          </View>
        );
      })}
    </ScrollView>
  );
}

/** What the chat works toward, and its controls. */
export function GoalView({
  place,
  goal,
}: {
  place: WorkPlace;
  goal: CodexGoal;
}) {
  const { colors } = useAppearance();
  const { remote } = place.computer;
  const canAct = useChatState(useSession(), mayAct, false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<{
    /** The objective it was opened on. A newer one drops the edit. */
    readonly base: string;
    readonly text: string;
  } | null>(null);
  const editable = goal.status !== "complete";
  const editing =
    draft !== null && editable && canAct && draft.base === goal.objective
      ? draft
      : null;
  const send = async (action: ChatCodexGoalAction) => {
    if (busy || remote === null) return;
    setBusy(true);
    try {
      const { outcome } = await call(
        remote,
        "chat.codexGoal",
        { epicId: place.taskId, chatId: place.chat.id, action },
        null,
      );
      if (outcome !== "applied") throw new Error(outcome);
      haptic("success");
      setDraft(null);
    } catch {
      haptic("error");
      toast({ message: "Couldn’t change the goal.", tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  const control = codexGoalStatusControl(goal.status);
  const words = editing?.text.trim() ?? "";
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={styles.list}
    >
      {editing === null ? (
        <AppText kind="body" selectable>
          {goal.objective}
        </AppText>
      ) : (
        <TextInput
          accessibilityLabel="Goal"
          autoFocus
          multiline
          editable={!busy}
          value={editing.text}
          onChangeText={(text) => setDraft({ base: editing.base, text })}
          style={[
            styles.input,
            { color: colors.text, backgroundColor: colors.fill },
          ]}
        />
      )}
      <AppText kind="footnote" tone="muted">
        {`${CODEX_GOAL_STATUS_LABEL[goal.status]} · ${codexGoalUsage(goal)}`}
      </AppText>
      {canAct && (
        <View style={styles.controls}>
          {editing !== null ? (
            <>
              <Chip
                label="Save"
                symbol="checkmark"
                onPress={() => {
                  if (words && words !== goal.objective.trim())
                    void send({
                      kind: "set",
                      objective: words,
                      tokenBudget: null,
                    });
                }}
              />
              <Chip label="Cancel" onPress={() => setDraft(null)} />
            </>
          ) : (
            <>
              {control !== null && (
                <Chip
                  label={control === "pause" ? "Pause" : "Resume"}
                  symbol={control === "pause" ? "pause.fill" : "play.fill"}
                  onPress={() => void send({ kind: control })}
                />
              )}
              {editable && (
                <Chip
                  label="Edit"
                  symbol="pencil"
                  onPress={() =>
                    setDraft({ base: goal.objective, text: goal.objective })
                  }
                />
              )}
              <Chip
                label="Clear"
                symbol="trash"
                onPress={() => void send({ kind: "clear" })}
              />
            </>
          )}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  list: { padding: 16, gap: 14 },
  item: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  words: { flex: 1 },
  struck: { textDecorationLine: "line-through" },
  input: {
    minHeight: 96,
    borderRadius: 12,
    borderCurve: "continuous",
    padding: 12,
    fontSize: 17,
    textAlignVertical: "top",
  },
  controls: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
