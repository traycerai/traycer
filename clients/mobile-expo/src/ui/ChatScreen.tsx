import Feather from "@expo/vector-icons/Feather";
import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type {
  Chat,
  ComputerClient,
  Conversation,
  Message,
  Thread,
} from "../client";
import { Action, common, useAppearance } from "./appearance";
import type { Drafts } from "./drafts";

const connecting: Conversation = {
  messages: [],
  status: "connecting",
  readOnly: false,
  working: false,
  error: null,
};

export function ChatScreen({
  computer,
  hostId,
  taskId,
  chat,
  drafts,
  sample,
}: {
  computer: ComputerClient;
  hostId: string;
  taskId: string;
  chat: Chat;
  drafts: Drafts;
  sample: boolean;
}) {
  const { colors } = useAppearance();
  const { height } = useWindowDimensions();
  const [headerHeight, setHeaderHeight] = useState(0);
  const [state, setState] = useState(connecting);
  const [attempt, setAttempt] = useState(0);
  const thread = useRef<Thread | null>(null);
  const key = JSON.stringify([hostId, taskId, chat.id]);
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.read(key));

  useEffect(() => {
    let active = true;
    function publish(next: Conversation) {
      if (active) setState(next);
    }
    try {
      thread.current = computer.open(taskId, chat.id, publish);
    } catch {
      publish({ ...connecting, status: "closed" });
    }
    return () => {
      active = false;
      thread.current?.close();
      thread.current = null;
    };
  }, [computer, taskId, chat.id, attempt]);

  const disabled =
    state.status !== "ready" ||
    state.readOnly ||
    (sample && state.working) ||
    draft.sending ||
    !draft.text.trim();
  const list = useRef<FlatList<Message>>(null);
  const following = useRef(true);
  const [jump, setJump] = useState(false);
  function showLatest() {
    following.current = true;
    setJump(false);
    list.current?.scrollToEnd({ animated: false });
  }
  function followLatest() {
    if (following.current) list.current?.scrollToEnd({ animated: false });
  }

  function pauseFollowing() {
    following.current = false;
  }
  function finishScroll({
    nativeEvent,
  }: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentSize, contentOffset, layoutMeasurement } = nativeEvent;
    following.current =
      contentSize.height - contentOffset.y - layoutMeasurement.height < 56;
    setJump(!following.current);
  }

  const status =
    state.status === "connecting"
      ? "Connecting…"
      : state.status === "reconnecting"
        ? "Reconnecting…"
        : state.working
          ? "Working…"
          : null;

  return (
    <SafeAreaView
      edges={["bottom", "left", "right"]}
      style={[common.fill, { backgroundColor: colors.card }]}
      onLayout={({ nativeEvent }) =>
        setHeaderHeight(height - nativeEvent.layout.height)
      }
    >
      <KeyboardAvoidingView
        style={common.fill}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={headerHeight}
      >
        <View style={common.fill}>
          <FlatList
            ref={list}
            contentContainerStyle={styles.transcript}
            data={state.messages}
            keyExtractor={(item) => item.id}
            renderItem={({ item }) => <Bubble message={item} />}
            keyboardDismissMode={
              Platform.OS === "ios" ? "interactive" : "on-drag"
            }
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={followLatest}
            onLayout={followLatest}
            onScrollBeginDrag={pauseFollowing}
            onMomentumScrollBegin={pauseFollowing}
            onScrollEndDrag={finishScroll}
            onMomentumScrollEnd={finishScroll}
            onScrollToTop={finishScroll}
            ListEmptyComponent={
              state.status === "ready" && !state.working && !state.error ? (
                <View style={common.center}>
                  <Feather
                    name="message-square"
                    color={colors.muted}
                    size={26}
                  />
                  <Text style={[common.body, { color: colors.muted }]}>
                    Send a message to start this chat.
                  </Text>
                </View>
              ) : undefined
            }
            ListFooterComponent={
              status ? (
                <View
                  style={styles.status}
                  accessible
                  accessibilityLiveRegion="polite"
                >
                  <ActivityIndicator color={colors.muted} />
                  <Text style={{ color: colors.muted }}>{status}</Text>
                </View>
              ) : undefined
            }
          />
          {jump && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Jump to latest message"
              style={[
                common.action,
                styles.jump,
                { backgroundColor: colors.text },
              ]}
              onPress={showLatest}
            >
              <Feather name="arrow-down" color={colors.card} size={20} />
            </Pressable>
          )}
        </View>
        {!!state.error && (
          <Text
            accessibilityRole="alert"
            numberOfLines={3}
            style={[styles.warning, { color: colors.error }]}
          >
            {state.error}
          </Text>
        )}
        {draft.failed && (
          <Text
            accessibilityRole="alert"
            style={[styles.warning, { color: colors.error }]}
          >
            Delivery unconfirmed. Check the chat before sending again.
          </Text>
        )}
        {state.status === "closed" && (
          <View style={styles.notice}>
            {!state.error && (
              <Text style={{ color: colors.muted }}>Chat disconnected.</Text>
            )}
            <Action
              label="Reconnect"
              onPress={() => {
                setState({ ...connecting, messages: state.messages });
                setAttempt((value) => value + 1);
              }}
            />
          </View>
        )}
        <View
          style={[
            styles.composer,
            { borderColor: colors.border, backgroundColor: colors.background },
          ]}
        >
          <TextInput
            accessibilityLabel="Message"
            placeholder={state.readOnly ? "Read-only chat" : "Message…"}
            placeholderTextColor={colors.muted}
            style={[
              styles.input,
              { color: colors.text, maxHeight: Math.min(144, height * 0.22) },
            ]}
            multiline
            value={draft.text}
            editable={!state.readOnly && !draft.sending}
            onChangeText={(text) => drafts.edit(key, text)}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={draft.sending ? "Sending" : "Send message"}
            accessibilityState={{ disabled, busy: draft.sending }}
            disabled={disabled}
            style={({ pressed }) => [common.action, pressed && common.pressed]}
            onPress={() => {
              if (thread.current && !disabled) {
                showLatest();
                void drafts.send(key, thread.current);
              }
            }}
          >
            <View
              style={[
                styles.send,
                { backgroundColor: disabled ? colors.border : colors.text },
              ]}
            >
              {draft.sending ? (
                <ActivityIndicator color={colors.muted} />
              ) : (
                <Feather
                  name="arrow-up"
                  size={21}
                  color={disabled ? colors.muted : colors.card}
                />
              )}
            </View>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const Bubble = memo(function Bubble({ message }: { message: Message }) {
  const { colors } = useAppearance();
  const sent = message.role === "user";
  if (message.role === "system") {
    return (
      <Text selectable style={[styles.system, { color: colors.muted }]}>
        {message.text}
      </Text>
    );
  }
  return (
    <View
      style={[
        styles.bubble,
        sent
          ? {
              backgroundColor: colors.sent,
              alignSelf: "flex-end",
              maxWidth: "86%",
            }
          : { borderColor: colors.border, borderWidth: 1 },
      ]}
    >
      <Text
        selectable
        accessibilityLabel={`${sent ? "You" : "Agent"}, ${message.text}`}
        style={{ color: colors.text, fontSize: 16, lineHeight: 24 }}
      >
        {message.text}
      </Text>
    </View>
  );
});

const styles = StyleSheet.create({
  transcript: { padding: 16, gap: 10, flexGrow: 1 },
  bubble: {
    alignSelf: "flex-start",
    borderRadius: 16,
    paddingVertical: 10,
    paddingHorizontal: 15,
    maxWidth: "100%",
  },
  system: {
    textAlign: "center",
    fontSize: 14,
    lineHeight: 20,
    paddingVertical: 6,
  },
  status: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 30 },
  jump: {
    position: "absolute",
    bottom: 12,
    alignSelf: "center",
    borderRadius: 24,
  },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    flexWrap: "wrap",
  },
  warning: { paddingHorizontal: 16, paddingVertical: 8, textAlign: "center" },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    borderWidth: 1,
    borderRadius: 24,
    marginHorizontal: 12,
    marginVertical: 8,
    padding: 3,
  },
  input: {
    flex: 1,
    paddingLeft: 13,
    paddingRight: 6,
    paddingVertical: 11,
    fontSize: 17,
    minHeight: 44,
  },
  send: {
    width: 34,
    height: 34,
    borderRadius: 17,
    justifyContent: "center",
    alignItems: "center",
  },
});
