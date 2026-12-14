import Feather from "@expo/vector-icons/Feather";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  type ComponentRef,
  type RefObject,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import type { Chat, ComputerClient, Conversation, Thread } from "../../client";
import { Action, common, useAppearance } from "../appearance";
import { Button } from "../parts";
import { ModelControls } from "../create/models";
import type { Drafts } from "../drafts";
import { splitReply } from "./reply";
import { QuoteStrip } from "./Transcript";
import { FilePicker, useFolders, WorkspaceRow } from "./WorkspaceRow";

export function Composer({
  stepSending,
  computer,
  taskId,
  chat,
  drafts,
  draftKey,
  state,
  thread,
  input,
  showLatest,
  showDetails,
  toggleDetails,
  reconnect,
  clearActions,
}: {
  stepSending: boolean;
  computer: ComputerClient;
  taskId: string;
  chat: Chat;
  drafts: Drafts;
  draftKey: string;
  state: Conversation;
  thread: RefObject<Thread | null>;
  input: RefObject<ComponentRef<typeof TextInput> | null>;
  showLatest: () => void;
  showDetails: boolean;
  toggleDetails: (() => void) | null;
  reconnect: () => void;
  clearActions: () => void;
}) {
  const { colors } = useAppearance();
  const { height, width } = useWindowDimensions();
  const [keyboard, setKeyboard] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const shown = Keyboard.addListener(
      Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow",
      () => setKeyboard(true),
    );
    const hidden = Keyboard.addListener(
      Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide",
      () => setKeyboard(false),
    );
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  const draft = useSyncExternalStore(drafts.subscribe, () =>
    drafts.read(draftKey),
  );
  const reply = splitReply(draft.text);
  const body = reply?.body ?? draft.text;
  const workspace = useFolders(computer, taskId, chat.id);
  const [picking, setPicking] = useState(false);
  const [sampleSettings, setSampleSettings] = useState<ChatRunSettings | null>(
    null,
  );
  const local = computer.remote === null;
  const settings = local
    ? (sampleSettings ?? state.settings ?? null)
    : (state.settings ?? null);
  const select = useCallback(
    (next: ChatRunSettings) => {
      if (local) setSampleSettings(next);
      else thread.current?.selectSettings?.(next);
    },
    [local, thread],
  );
  const compact = keyboard || (height < 560 && width > height);
  const ready = state.status === "ready";
  const disabled =
    stepSending ||
    !ready ||
    state.readOnly ||
    (!local && !settings) ||
    (local && state.working) ||
    draft.sending ||
    !body.trim();
  const placeholder =
    chat.kind === "thread"
      ? "Reply in this thread…"
      : chat.kind === "bot"
        ? chat.title
          ? "Message " + chat.title + "…"
          : "Message this bot…"
        : "Message…";
  const [selectedRequest, selectRequest] = useState<string | null>(null);
  const requests = state.approvals ?? [];
  const index = Math.max(
    0,
    requests.findIndex((item) => item.id === selectedRequest),
  );
  const approval = requests[index];
  const status =
    state.status === "connecting"
      ? "Connecting…"
      : state.status === "reconnecting"
        ? "Reconnecting…"
        : draft.sending || stepSending
          ? "Sending…"
          : state.working
            ? state.messages.at(-1)?.id.startsWith("live:") ||
              (local && state.messages.at(-1)?.role === "assistant")
              ? "Writing to you…"
              : "Working…"
            : null;
  function edit(next: string) {
    drafts.edit(draftKey, (reply?.prefix ?? "") + next);
  }
  function send() {
    if (disabled || !thread.current) return;
    clearActions();
    showLatest();
    void drafts.send(draftKey, thread.current);
  }
  return (
    <View style={[styles.dock, { paddingBottom: compact ? 6 : 0 }]}>
      {status && !approval && (
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.status, { color: colors.muted }]}
        >
          {status}
        </Text>
      )}
      {state.error && (!state.readOnly || state.status === "closed") ? (
        <Text
          accessibilityRole="alert"
          style={[styles.warning, { color: colors.error }]}
        >
          {state.error}
        </Text>
      ) : null}
      {draft.failed && (
        <Text
          accessibilityRole="alert"
          style={[styles.warning, { color: colors.error }]}
        >
          Delivery unconfirmed. Check the chat before sending again.
        </Text>
      )}
      {state.status === "closed" ? (
        <View style={styles.notice}>
          {!state.error && (
            <Text style={{ color: colors.muted }}>Chat disconnected.</Text>
          )}
          <Action label="Reconnect" onPress={reconnect} />
        </View>
      ) : approval ? (
        <ScrollView
          key={approval.id}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ gap: 10, padding: 14 }}
          style={[
            styles.frame,
            { borderColor: colors.border, maxHeight: height * 0.45 },
          ]}
        >
          {requests.length > 1 && (
            <View style={styles.notice}>
              <Button
                label="Previous request"
                icon="chevron-left"
                disabled={index === 0}
                onPress={() => selectRequest(requests[index - 1].id)}
              />
              <Text style={{ color: colors.muted }}>
                {index + 1} of {requests.length}
              </Text>
              <Button
                label="Next request"
                icon="chevron-right"
                disabled={index === requests.length - 1}
                onPress={() => selectRequest(requests[index + 1].id)}
              />
            </View>
          )}
          <Text
            accessibilityRole="header"
            style={{ color: colors.text, fontWeight: "600" }}
          >
            {approval.title}
          </Text>
          <Text
            selectable
            style={{ color: colors.text, fontSize: 15, lineHeight: 22 }}
          >
            {approval.detail}
          </Text>
          {ready &&
            approval.options.map((option) => (
              <Action
                key={option.id}
                label={option.label}
                onPress={() =>
                  thread.current?.answerApproval?.(approval.id, option.id)
                }
              />
            ))}
        </ScrollView>
      ) : state.readOnly ? (
        <View
          style={[styles.frame, styles.lock, { borderColor: colors.border }]}
        >
          <Feather name="lock" size={16} color={colors.muted} />
          <Text style={{ color: colors.muted, flexShrink: 1 }}>
            {state.error || "This chat is read-only."}
          </Text>
        </View>
      ) : (
        <>
          {reply && (
            <QuoteStrip
              author={reply.author}
              text={reply.quote}
              onRemove={() => drafts.edit(draftKey, body)}
            />
          )}
          <View
            style={[
              styles.frame,
              { borderColor: colors.border, backgroundColor: colors.surface },
              compact && styles.compact,
            ]}
          >
            <TextInput
              ref={input}
              multiline
              editable={!draft.sending}
              accessibilityLabel="Message"
              placeholder={placeholder}
              placeholderTextColor={colors.muted}
              style={[
                styles.input,
                {
                  color: colors.text,
                  maxHeight: Math.max(52, Math.min(144, height * 0.22)),
                },
                compact && styles.shortInput,
              ]}
              value={body}
              onChangeText={edit}
              onFocus={clearActions}
            />
            <View style={[styles.toolbar, compact && styles.shortBar]}>
              <View style={[styles.tools, compact && styles.hidden]}>
                <Pressable
                  accessibilityLabel="Attach"
                  accessibilityRole="button"
                  disabled={!ready || draft.sending}
                  hitSlop={4}
                  style={styles.button}
                  onPress={() => setPicking(true)}
                >
                  <Feather name="paperclip" size={18} color={colors.muted} />
                </Pressable>
                {ready && (workspace.folders !== null || workspace.failed) && (
                  <ModelControls
                    computer={computer}
                    settings={settings}
                    directory={workspace.folders?.[0]?.root ?? null}
                    onChange={select}
                    disabled={draft.sending}
                  />
                )}
              </View>
              {state.working && ready && (
                <Pressable
                  accessibilityLabel="Stop"
                  accessibilityRole="button"
                  style={[styles.button, { backgroundColor: colors.sent }]}
                  hitSlop={4}
                  onPress={() => thread.current?.stop?.()}
                >
                  <View
                    style={{
                      height: 11,
                      width: 11,
                      borderRadius: 2,
                      backgroundColor: colors.text,
                    }}
                  />
                </Pressable>
              )}
              <Pressable
                accessibilityLabel={draft.sending ? "Sending" : "Send message"}
                accessibilityRole="button"
                disabled={disabled}
                accessibilityState={{ disabled, busy: draft.sending }}
                onPress={send}
                hitSlop={5}
                style={({ pressed }) => [
                  styles.button,
                  { backgroundColor: disabled ? colors.selected : colors.text },
                  pressed && common.pressed,
                ]}
              >
                {draft.sending ? (
                  <ActivityIndicator color={colors.muted} />
                ) : (
                  <Feather
                    name="arrow-up"
                    size={18}
                    color={disabled ? colors.muted : colors.background}
                  />
                )}
              </Pressable>
            </View>
          </View>
        </>
      )}
      {!compact && (
        <WorkspaceRow
          computer={computer}
          {...workspace}
          detailed={showDetails}
          toggle={ready ? toggleDetails : null}
        />
      )}
      {picking && ready && !state.readOnly && !approval && (
        <FilePicker
          computer={computer}
          taskId={taskId}
          {...workspace}
          close={() => setPicking(false)}
          insert={(path) => {
            setPicking(false);
            edit((body ? body + " " : "") + "@" + path + " ");
            input.current?.focus();
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  dock: { paddingHorizontal: 15, paddingTop: 7 },
  status: { fontSize: 13, marginBottom: 8, marginLeft: 6 },
  warning: { paddingVertical: 8, fontSize: 14, lineHeight: 20 },
  notice: {
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 12,
  },
  lock: { padding: 14, gap: 10, alignItems: "center", flexDirection: "row" },
  frame: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 23 },
  input: {
    paddingHorizontal: 17,
    paddingTop: 13,
    paddingBottom: 8,
    fontSize: 16,
    lineHeight: 23,
    minHeight: 46,
  },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 9,
    paddingBottom: 9,
    paddingTop: 3,
  },
  tools: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    flex: 1,
    minWidth: 0,
  },
  button: {
    width: 31,
    height: 31,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  hidden: { display: "none" },
  compact: { flexDirection: "row", alignItems: "flex-end" },
  shortInput: { flex: 1, paddingVertical: 11, paddingRight: 6 },
  shortBar: { paddingBottom: 7, paddingRight: 7, paddingLeft: 0 },
});
