import Feather from "@expo/vector-icons/Feather";
import {
  type ComponentRef,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Alert,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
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
import { common, useAppearance } from "./appearance";
import { Composer } from "./chat/Composer";
import { quote, splitReply } from "./chat/reply";
import { Introduction, MessageRow } from "./chat/Transcript";
import type { Drafts } from "./drafts";

const connecting: Conversation = {
  messages: [],
  status: "connecting",
  working: false,
  readOnly: false,
  error: null,
};
interface Props {
  computer: ComputerClient;
  hostId: string;
  taskId: string;
  chat: Chat;
  drafts: Drafts;
  sample: boolean;
}

export function ChatScreen(props: Props) {
  const key = JSON.stringify([props.hostId, props.taskId, props.chat.id]);
  return <ConversationView key={key} {...props} draftKey={key} />;
}

function ConversationView({
  computer,
  taskId,
  chat,
  drafts,
  draftKey,
}: Props & { draftKey: string }) {
  const { colors, dark } = useAppearance();
  const { height } = useWindowDimensions();
  const [viewport, setViewport] = useState(height);
  const [now] = useState(Date.now);
  const [state, setState] = useState(connecting);
  const [attempt, setAttempt] = useState(0);
  const [detailed, setDetailed] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [away, setAway] = useState<{
    lastId: string | undefined;
    working: boolean;
  } | null>(null);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const thread = useRef<Thread | null>(null);
  const list = useRef<FlatList<Message>>(null);
  const following = useRef(true);
  const dragging = useRef(false);
  const measurements = useRef({ content: 0, viewport: 0 });
  const canSwitch = chat.kind === "bot" || chat.kind === "thread";
  const focused = canSwitch && !detailed;
  const lastId = state.messages.at(-1)?.id;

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

  // FlatList estimates the last row and can retain the pre-keyboard
  // viewport. Use both native measurements, whichever arrives last.
  const followLatest = useCallback(() => {
    const { content, viewport } = measurements.current;
    if (!following.current || !viewport || !content) return;
    list.current?.scrollToOffset({
      offset: Math.max(0, content - viewport),
      animated: false,
    });
  }, []);
  const showLatest = useCallback(() => {
    dragging.current = false;
    following.current = true;
    setAway(null);
    followLatest();
  }, [followLatest]);
  useEffect(() => {
    let frame: number | undefined;
    const subscription = Keyboard.addListener("keyboardDidShow", () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(followLatest);
    });
    return () => {
      subscription.remove();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [followLatest]);
  function beginScroll() {
    dragging.current = true;
    following.current = false;
    setExpanded(null);
  }
  function finishScroll({
    nativeEvent,
  }: NativeSyntheticEvent<NativeScrollEvent>) {
    // UIKit also emits momentum-end when a programmatic scroll is
    // interrupted by a resize. Only a reader gesture can turn follow off.
    if (!dragging.current) return;
    const { contentSize, contentOffset, layoutMeasurement } = nativeEvent;
    following.current =
      contentSize.height - contentOffset.y - layoutMeasurement.height < 56;
    if (following.current) {
      dragging.current = false;
      setAway(null);
    } else setAway((current) => current ?? { lastId, working: state.working });
  }
  const toggle = useCallback(
    (id: string) => setExpanded((prev) => (prev === id ? null : id)),
    [],
  );
  const clear = useCallback(() => setExpanded(null), []);
  const details = useCallback(() => {
    setExpanded(null);
    setDetailed(true);
  }, []);
  const reply = useCallback(
    (message: Message) => {
      const draft = drafts.read(draftKey);
      if (draft.sending) return;
      const author = message.role === "user" ? "You" : chat.title;
      const content = splitReply(message.text)?.body ?? message.text;
      drafts.edit(
        draftKey,
        quote(author, content) + (splitReply(draft.text)?.body ?? draft.text),
      );
      setExpanded(null);
      input.current?.focus();
    },
    [drafts, draftKey, chat.title],
  );
  const [stepSending, setStepSending] = useState(false);
  const sendStep = useCallback(
    (prompt: string) => {
      const stream = thread.current;
      if (!stream || drafts.read(draftKey).sending) return false;
      setStepSending(true);
      void stream
        .send(prompt)
        .catch(() => {
          if (stream === thread.current)
            Alert.alert(
              "Delivery unconfirmed",
              "Check the chat before sending again.",
            );
        })
        .finally(() => setStepSending(false));
      showLatest();
      return true;
    },
    [drafts, draftKey, showLatest],
  );
  const canStep =
    state.status === "ready" &&
    !state.readOnly &&
    !state.approvals?.length &&
    !stepSending &&
    !state.working &&
    (computer.remote === null || !!state.settings);
  const empty = state.messages.length === 0;
  return (
    <SafeAreaView
      edges={["bottom"]}
      style={[
        common.fill,
        { backgroundColor: dark ? colors.background : colors.card },
      ]}
      onLayout={(event) => setViewport(event.nativeEvent.layout.height)}
    >
      <KeyboardAvoidingView
        style={common.fill}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={height - viewport}
      >
        <View style={common.fill}>
          <FlatList
            ref={list}
            data={state.messages}
            contentContainerStyle={[
              styles.feed,
              {
                justifyContent: empty
                  ? "center"
                  : focused
                    ? "flex-end"
                    : "flex-start",
              },
            ]}
            keyExtractor={(item) => item.id}
            renderItem={({ item, index }) => (
              <MessageRow
                now={now}
                message={item}
                previous={state.messages[index - 1]}
                chat={chat}
                focused={focused}
                expanded={expanded === item.id}
                onToggle={toggle}
                onReply={focused && !state.readOnly ? reply : null}
                onDetails={details}
                onStep={canStep ? sendStep : null}
                streaming={state.working && item.id === lastId}
              />
            )}
            ListHeaderComponent={
              state.status === "ready" ? (
                <Introduction now={now} chat={chat} empty={empty} />
              ) : undefined
            }
            keyboardDismissMode={
              Platform.OS === "ios" ? "interactive" : "on-drag"
            }
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={(_, content) => {
              measurements.current.content = content;
              followLatest();
            }}
            onLayout={(event) => {
              measurements.current.viewport = event.nativeEvent.layout.height;
              followLatest();
            }}
            onScrollBeginDrag={beginScroll}
            onScrollEndDrag={finishScroll}
            onMomentumScrollEnd={finishScroll}
            onScrollToTop={(event) => {
              beginScroll();
              finishScroll(event);
            }}
          />
          {away && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Scroll to end"
              onPress={showLatest}
              hitSlop={6}
              style={[
                styles.pill,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              <Text
                style={{ color: colors.text, fontSize: 14, fontWeight: "500" }}
              >
                {state.working
                  ? "Working…"
                  : away.lastId !== lastId || away.working
                    ? "New reply"
                    : "Jump to latest"}
              </Text>
              <Feather name="chevron-down" color={colors.muted} size={16} />
            </Pressable>
          )}
        </View>
        <Composer
          stepSending={stepSending}
          computer={computer}
          taskId={taskId}
          chat={chat}
          drafts={drafts}
          draftKey={draftKey}
          thread={thread}
          input={input}
          state={state}
          showLatest={showLatest}
          clearActions={clear}
          showDetails={detailed}
          toggleDetails={
            canSwitch
              ? () => {
                  clear();
                  setDetailed((value) => !value);
                }
              : null
          }
          reconnect={() => {
            setState({ ...connecting, messages: state.messages });
            setAttempt((count) => count + 1);
          }}
        />
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  feed: {
    paddingHorizontal: 18,
    paddingTop: 6,
    paddingBottom: 16,
    flexGrow: 1,
  },
  pill: {
    position: "absolute",
    bottom: 8,
    alignSelf: "center",
    minHeight: 32,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 12,
  },
});
