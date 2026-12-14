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
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Action, common, useAppearance } from "../appearance";
import { Button } from "../parts";
import { ModelControls } from "../create/models";
import type { Drafts } from "../drafts";
import { splitReply } from "./reply";
import { Glyph, selection, Surface } from "./Chrome";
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
  const { colors, dark } = useAppearance();
  const { height, width } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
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
  const placeholder = chat.kind === "thread" ? "Reply in thread…" : "Message…";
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
          : null;
  function edit(next: string) {
    drafts.edit(draftKey, (reply?.prefix ?? "") + next);
  }
  function send() {
    if (disabled || !thread.current) return;
    clearActions();
    selection();
    showLatest();
    void drafts.send(draftKey, thread.current);
  }
  return (
    <View
      pointerEvents="box-none"
      style={[styles.dock, { paddingBottom: compact ? 6 : bottom }]}
    >
      {status && !approval && (
        <Text
          accessibilityLiveRegion="polite"
          style={[
            styles.status,
            { color: colors.muted, backgroundColor: colors.surface },
          ]}
        >
          {status}
        </Text>
      )}
      {state.error && (!state.readOnly || state.status === "closed") ? (
        <Text
          accessibilityRole="alert"
          style={[
            styles.warning,
            { color: colors.error, backgroundColor: colors.surface },
          ]}
        >
          {state.error}
        </Text>
      ) : null}
      {draft.failed && (
        <Text
          accessibilityRole="alert"
          style={[
            styles.warning,
            { color: colors.error, backgroundColor: colors.surface },
          ]}
        >
          Delivery unconfirmed. Check the chat before sending again.
        </Text>
      )}
      {state.status === "closed" ? (
        <View
          style={[
            styles.notice,
            { backgroundColor: colors.surface, borderRadius: 19 },
          ]}
        >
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
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
              maxHeight: height * 0.45,
            },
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
          style={[
            styles.frame,
            styles.lock,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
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
          <View pointerEvents="box-none" style={styles.entry}>
            <Surface style={styles.add} interactive>
              <Pressable
                accessibilityLabel="Attach"
                accessibilityRole="button"
                disabled={!ready || draft.sending}
                style={styles.add}
                onPress={() => {
                  selection();
                  setPicking(true);
                }}
              >
                <Glyph
                  name="plus"
                  fallback="plus"
                  size={21}
                  color={colors.text}
                />
              </Pressable>
            </Surface>
            <Surface style={styles.field}>
              <TextInput
                ref={input}
                multiline
                editable={!draft.sending}
                accessibilityLabel="Message"
                placeholder={placeholder}
                placeholderTextColor={colors.muted}
                keyboardAppearance={dark ? "dark" : "light"}
                style={[
                  styles.input,
                  {
                    color: colors.text,
                    maxHeight: Math.max(52, Math.min(144, height * 0.22)),
                  },
                ]}
                value={body}
                onChangeText={edit}
                onFocus={clearActions}
              />
              {state.working && ready && (
                <Pressable
                  accessibilityLabel="Stop"
                  accessibilityRole="button"
                  style={[styles.button, { backgroundColor: colors.text }]}
                  hitSlop={4}
                  onPress={() => {
                    selection();
                    thread.current?.stop?.();
                  }}
                >
                  <Glyph
                    name="stop.fill"
                    fallback="square"
                    size={14}
                    color={colors.background}
                  />
                </Pressable>
              )}
              {(!state.working || !!body.trim() || draft.sending) && (
                <Pressable
                  accessibilityLabel={
                    draft.sending ? "Sending" : "Send message"
                  }
                  accessibilityRole="button"
                  disabled={disabled}
                  accessibilityState={{ disabled, busy: draft.sending }}
                  onPress={send}
                  hitSlop={4}
                  style={({ pressed }) => [
                    styles.button,
                    {
                      backgroundColor: disabled
                        ? dark
                          ? "#464649"
                          : "#d1d1d6"
                        : "#0879ec",
                    },
                    pressed && common.pressed,
                  ]}
                >
                  {draft.sending ? (
                    <ActivityIndicator color={colors.muted} />
                  ) : (
                    <Glyph
                      name="arrow.up"
                      fallback="arrow-up"
                      size={20}
                      color="#ffffff"
                    />
                  )}
                </Pressable>
              )}
            </Surface>
          </View>
        </>
      )}
      <View
        pointerEvents="box-none"
        style={[styles.toolbar, compact && styles.hidden]}
      >
        <WorkspaceRow
          computer={computer}
          {...workspace}
          detailed={showDetails}
          toggle={ready ? toggleDetails : null}
        >
          {ready &&
            !state.readOnly &&
            (workspace.folders !== null || workspace.failed) && (
              <ModelControls
                chat
                computer={computer}
                settings={settings}
                directory={workspace.folders?.[0]?.root ?? null}
                onChange={select}
                disabled={draft.sending}
              />
            )}
        </WorkspaceRow>
      </View>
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
  dock: { paddingHorizontal: 12, paddingTop: 5 },
  status: {
    alignSelf: "flex-start",
    borderRadius: 14,
    overflow: "hidden",
    paddingVertical: 6,
    paddingHorizontal: 12,
    fontSize: 13,
    marginBottom: 6,
  },
  warning: {
    borderRadius: 16,
    overflow: "hidden",
    paddingHorizontal: 14,
    marginBottom: 6,
    paddingVertical: 8,
    fontSize: 14,
    lineHeight: 20,
  },
  notice: {
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 12,
  },
  lock: { padding: 14, gap: 10, alignItems: "center", flexDirection: "row" },
  frame: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 23 },
  entry: { flexDirection: "row", alignItems: "flex-end", gap: 9 },
  add: {
    height: 44,
    width: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  field: {
    flex: 1,
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    minHeight: 44,
    borderRadius: 23,
    paddingRight: 6,
    paddingLeft: 16,
  },
  input: {
    flex: 1,
    paddingVertical: 11,
    fontSize: 17,
    lineHeight: 22,
    minHeight: 44,
    letterSpacing: -0.3,
  },
  toolbar: { paddingTop: 7, paddingBottom: 3 },
  button: {
    width: 32,
    height: 32,
    borderRadius: 16,
    marginBottom: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  hidden: { display: "none" },
});
