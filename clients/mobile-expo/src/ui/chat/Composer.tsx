import Feather from "@expo/vector-icons/Feather";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  type ComponentRef,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  Keyboard,
  type GestureResponderEvent,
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
  hideTime,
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
  hideTime: () => void;
}) {
  const { colors, dark } = useAppearance();
  const { height, width } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const [focused, setEditing] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const editing = focused || drawer;
  const [fieldHeight, setFieldHeight] = useState<number | null>(null);
  const [keyboardHeight, setKeyboardHeight] = useState(
    () => Keyboard.metrics()?.height ?? 0,
  );
  const [keyboard, setKeyboard] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const shown = Keyboard.addListener(
      Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow",
      ({ endCoordinates }) => {
        setKeyboard(true);
        setKeyboardHeight(endCoordinates.height);
      },
    );
    const hidden = Keyboard.addListener(
      Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide",
      () => {
        setKeyboard(false);
        setKeyboardHeight(0);
        if (Platform.OS === "android") setEditing(false);
      },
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
  const landscape = height < 560 && width > height;
  const compactHeight = landscape ? 56 : Math.min(136, height * 0.18);
  const ceiling = Math.max(
    compactHeight,
    Math.min(height * 0.36, (height - keyboardHeight) * 0.46),
  );
  const manual = !landscape && fieldHeight !== null;
  const size = manual ? Math.min(fieldHeight, ceiling) : null;
  const [contentHeight, setContentHeight] = useState(0);
  const overflow = contentHeight > (size ?? compactHeight) + 1;
  const measured = useRef(48);
  const origin = useRef<{
    x: number;
    y: number;
    initial: number;
    current: number | null;
    previous: number | null;
    collapsed: boolean;
  } | null>(null);

  function focusField() {
    setEditing(true);
    requestAnimationFrame(() => input.current?.focus());
  }
  function startResize({ nativeEvent }: GestureResponderEvent) {
    if (draft.sending || nativeEvent.touches.length > 1) return;
    origin.current = {
      x: nativeEvent.pageX,
      y: nativeEvent.pageY,
      initial: measured.current,
      current: null,
      previous: fieldHeight,
      collapsed: !editing,
    };
  }
  function cancelResize() {
    const start = origin.current;
    if (start) setFieldHeight(start.previous);
    origin.current = null;
  }
  function dragResize({ nativeEvent }: GestureResponderEvent) {
    const start = origin.current;
    if (!start || landscape) return;
    if (nativeEvent.touches.length > 1) return cancelResize();
    const dx = Math.abs(nativeEvent.pageX - start.x);
    const rise = start.y - nativeEvent.pageY;
    if (start.current === null) {
      if (Math.max(dx, Math.abs(rise)) < 6) return;
      if (Math.abs(rise) < dx * 1.25 || (start.collapsed && rise <= 0)) {
        origin.current = null;
        return;
      }
      selection();
    }
    // Screen coordinates stay fixed while the field grows under the finger.
    start.current = Math.max(
      48,
      Math.min(ceiling, Math.round(start.initial + rise)),
    );
    setFieldHeight(start.current);
  }
  function finishResize(event: GestureResponderEvent) {
    const start = origin.current;
    if (!start) return;
    if (event.nativeEvent.touches.length) return cancelResize();
    dragResize(event);
    origin.current = null;
    if (start.current !== null && start.current <= 50) {
      setFieldHeight(null);
      setEditing(false);
      input.current?.blur();
    } else if (
      start.collapsed &&
      (start.current !== null ||
        Math.hypot(
          event.nativeEvent.pageY - start.y,
          event.nativeEvent.pageX - start.x,
        ) < 10)
    ) {
      focusField();
    }
  }
  const resizeGesture = {
    onStartShouldSetResponder: () => true,
    onResponderGrant: startResize,
    onResponderMove: dragResize,
    onResponderRelease: finishResize,
    onResponderTerminate: cancelResize,
    onResponderTerminationRequest: () => false,
  };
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
  const showSend = !state.working || !!body.trim() || draft.sending;
  const showStop = state.working && ready;
  const viewSwitch = ready && toggleDetails && (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        showDetails ? "Show Focused view" : "Show Detailed view"
      }
      accessibilityState={{ selected: showDetails }}
      style={styles.eye}
      onPress={() => {
        selection();
        toggleDetails();
      }}
    >
      <Glyph
        name={showDetails ? "eye.fill" : "eye"}
        fallback="eye"
        size={20}
        color={showDetails ? colors.text : colors.muted}
      />
    </Pressable>
  );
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
  const rightInset =
    54 + (showSend && showStop ? 44 : 0) + (showDetails && viewSwitch ? 44 : 0);
  function send() {
    if (disabled || !thread.current) return;
    hideTime();
    selection();
    showLatest();
    setFieldHeight(null);
    void drafts.send(draftKey, thread.current);
  }
  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.dock,
        { paddingBottom: keyboard ? 6 : Math.max(8, bottom) },
      ]}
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
          {viewSwitch}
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
          {viewSwitch}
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
          <View style={!editing && styles.hidden} pointerEvents="box-none">
            <WorkspaceRow computer={computer} {...workspace} />
          </View>
          <View collapsable={false}>
            <Surface style={styles.field}>
              <TextInput
                ref={input}
                multiline
                onLayout={({ nativeEvent }) => {
                  measured.current = nativeEvent.layout.height;
                }}
                scrollEnabled={editing && overflow}
                onTouchStart={editing && !overflow ? startResize : undefined}
                onTouchMove={dragResize}
                onTouchEnd={finishResize}
                onTouchCancel={cancelResize}
                onContentSizeChange={(event) =>
                  setContentHeight(event.nativeEvent.contentSize.height)
                }
                editable={!draft.sending}
                accessibilityLabel="Message"
                accessibilityActions={
                  landscape
                    ? undefined
                    : [
                        {
                          name: "resize",
                          label: manual
                            ? "Shrink message field"
                            : "Expand message field",
                        },
                      ]
                }
                onAccessibilityAction={(event) => {
                  if (event.nativeEvent.actionName === "resize") {
                    setFieldHeight(manual ? null : ceiling);
                    focusField();
                  }
                }}
                placeholder={placeholder}
                placeholderTextColor={colors.muted}
                keyboardAppearance={dark ? "dark" : "light"}
                style={[
                  styles.input,
                  {
                    color: colors.text,
                    maxHeight: size ?? (editing ? compactHeight : 48),
                    height: size ?? undefined,
                    textAlignVertical: "top",
                  },
                  !editing && {
                    paddingLeft: 53,
                    paddingRight: rightInset,
                  },
                ]}
                value={body}
                onChangeText={edit}
                onFocus={() => {
                  hideTime();
                  setEditing(true);
                }}
                onPressIn={() => {
                  if (input.current?.isFocused()) setEditing(true);
                }}
                onBlur={() => {
                  setEditing(false);
                  if (!drawer) setFieldHeight(null);
                }}
              />
              {editing && !landscape && (
                <View
                  style={styles.resize}
                  accessible={false}
                  {...resizeGesture}
                >
                  <View
                    style={[styles.handle, { backgroundColor: colors.muted }]}
                  />
                </View>
              )}
              {/* Keep this responder mounted until a drag ends. Focusing
                  earlier would bring up the keyboard under the moving field. */}
              {!editing && !draft.sending && (
                <View
                  accessible={false}
                  style={[
                    StyleSheet.absoluteFill,
                    { left: 50, right: rightInset - 4 },
                  ]}
                  {...resizeGesture}
                />
              )}
              <View
                style={[styles.toolbar, !editing && styles.overlay]}
                pointerEvents="box-none"
              >
                <Pressable
                  accessibilityLabel="Attach"
                  accessibilityRole="button"
                  disabled={!ready || draft.sending}
                  style={[
                    styles.add,
                    { backgroundColor: dark ? "#ffffff16" : "#0000000d" },
                  ]}
                  hitSlop={4}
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
                {/* Keep the catalog mounted so a new chat can select its first model before focus. */}
                <View style={styles.space} pointerEvents="box-none">
                  <View
                    style={[
                      styles.models,
                      { backgroundColor: dark ? "#ffffff16" : "#0000000d" },
                      !editing && styles.hidden,
                    ]}
                  >
                    {ready &&
                      (workspace.folders !== null || workspace.failed) && (
                        <ModelControls
                          onDrawer={setDrawer}
                          input={input}
                          chat
                          computer={computer}
                          settings={settings}
                          directory={workspace.folders?.[0]?.root ?? null}
                          onChange={select}
                          disabled={draft.sending}
                        />
                      )}
                  </View>
                </View>
                {(editing || showDetails) && viewSwitch}
                {showStop && (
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
                {showSend && (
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
              </View>
            </Surface>
          </View>
        </>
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
  resize: {
    position: "absolute",
    left: "30%",
    right: "30%",
    top: 0,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  handle: { height: 4, width: 36, borderRadius: 2, opacity: 0.5 },
  field: { borderRadius: 26, minHeight: 50 },
  input: {
    paddingHorizontal: 16,
    paddingVertical: 13,
    fontSize: 17,
    lineHeight: 22,
    minHeight: 48,
    letterSpacing: -0.3,
  },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 7,
    paddingBottom: 7,
  },
  overlay: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    paddingBottom: 7,
  },
  add: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  space: { flex: 1, alignItems: "flex-start" },
  models: {
    borderRadius: 18,
    maxWidth: "100%",
    minHeight: 36,
    paddingHorizontal: 6,
    justifyContent: "center",
  },
  eye: {
    minWidth: 36,
    minHeight: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  button: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  hidden: { display: "none" },
});
