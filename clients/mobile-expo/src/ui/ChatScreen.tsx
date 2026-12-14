import { MessageActions } from "./chat/MessageActions";
import { Glyph, Surface, selection } from "./chat/Chrome";
import {
  type ComponentRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  AppState,
  Alert,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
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
  ChatAttachment,
  ComputerClient,
  Conversation,
  Message,
  Thread,
} from "../client";
import { common, useAppearance } from "./appearance";
import { visibleMessages } from "../live/transcript";
import { Artifacts } from "./resources/artifacts";
import { Button } from "./parts";
import { AttachmentViewer } from "./chat/AttachmentViewer";
import { Composer } from "./chat/Composer";
import { quote, splitReply } from "./chat/reply";
import { timeSeparator } from "./chat/time";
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
  headerHeight?: number;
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
  headerHeight,
}: Props & { draftKey: string }) {
  const { colors, dark } = useAppearance();
  const { height } = useWindowDimensions();
  const [dockHeight, measureDock] = useState(0);
  const [viewport, setViewport] = useState(height);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    const timer = setTimeout(
      () => setNow(Date.now()),
      midnight.getTime() - Date.now(),
    );
    return () => clearTimeout(timer);
  }, [now]);
  const [state, setState] = useState(connecting);
  const [attempt, setAttempt] = useState(0);
  const [detailed, setDetailed] = useState(false);
  const [attachment, openImage] = useState<ChatAttachment | null>(null);
  const [artifact, openArtifact] = useState<string | null>(null);
  const [held, setHeld] = useState<{ message: Message; y: number } | null>(
    null,
  );
  const hold = useCallback((message: Message, y: number) => {
    selection();
    Keyboard.dismiss();
    setHeld({ message, y });
  }, []);
  const [timestampId, setTimestampId] = useState<string | null>(null);
  const [away, setAway] = useState<{
    lastId: string | undefined;
  } | null>(null);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const thread = useRef<Thread | null>(null);
  const list = useRef<FlatList<Message>>(null);
  const following = useRef(true);
  const dragging = useRef(false);

  const canSwitch = chat.kind === "bot" || chat.kind === "thread";
  const focused = canSwitch && !detailed;
  const messages = useMemo(
    () => visibleMessages(state.messages, focused),
    [state.messages, focused],
  );
  // Put the newest bubble at native offset zero. Older pages extend the
  // far end without changing the offsets of any rows already on screen.
  const newestFirst = useMemo(() => [...messages].reverse(), [messages]);
  const lastId = messages.at(-1)?.id;
  const firstId = messages[0]?.id;
  const requestedFirst = useRef<string | undefined | null>(null);
  const loadingEarlier = useRef(false);
  const consecutiveLoads = useRef(0);
  useEffect(() => {
    requestedFirst.current = null;
    loadingEarlier.current = false;
    consecutiveLoads.current = 0;
  }, [state.windowId]);
  const requestEarlier = useCallback(() => {
    if (
      state.status !== "ready" ||
      !state.earlier ||
      state.earlier === "loading" ||
      loadingEarlier.current
    )
      return;
    consecutiveLoads.current++;
    requestedFirst.current = firstId;
    loadingEarlier.current = true;
    thread.current?.loadEarlier?.();
  }, [firstId, state.status, state.earlier]);
  useEffect(() => {
    if (state.earlier === "loading") return;
    loadingEarlier.current = false;
    if (state.status !== "ready" || state.earlier !== "available") {
      requestedFirst.current = null;
      return;
    }
    // A whole page of activity can project to zero bubbles. Keep going
    // until the reader sees an earlier message or reaches the beginning.
    const stillAtSeam = requestedFirst.current === firstId;
    requestedFirst.current = null;
    // Bound automatic reads when the host has a long run of activity.
    // Another gesture or an explicit tap can always continue.
    if (consecutiveLoads.current < 4 && (stillAtSeam || !messages.length))
      requestEarlier();
  }, [
    firstId,
    messages.length,
    state.status,
    state.earlier,
    requestEarlier,
    state.messages,
  ]);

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
    let backgrounded = AppState.currentState === "background";
    const listener = AppState.addEventListener("change", (next) => {
      if (next === "background") backgrounded = true;
      if (next === "active" && backgrounded) {
        backgrounded = false;
        setNow(Date.now());
        thread.current?.refresh?.();
      }
    });
    return () => {
      listener.remove();
      active = false;
      thread.current?.close();
      thread.current = null;
    };
  }, [computer, taskId, chat.id, attempt]);

  const showLatest = useCallback(() => {
    dragging.current = false;
    following.current = true;
    setAway(null);
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }, []);
  function beginScroll() {
    consecutiveLoads.current = 0;
    dragging.current = true;
    following.current = false;
    setTimestampId(null);
  }
  // The list is inverted. Hide the button during the glide back, well before
  // momentum ends. A small dead band prevents flicker at the boundary.
  function updateJump(offset: number) {
    if (offset <= 96) {
      if (away) setAway(null);
    } else if (offset >= 132 && !away) setAway({ lastId });
  }
  function finishScroll({
    nativeEvent,
  }: NativeSyntheticEvent<NativeScrollEvent>) {
    // UIKit also emits momentum-end when a programmatic scroll is
    // interrupted by a resize. Only a reader gesture can turn follow off.
    if (!dragging.current) return;
    following.current = nativeEvent.contentOffset.y <= 96;
    dragging.current = false;
    updateJump(nativeEvent.contentOffset.y);
  }
  const toggleTime = useCallback(
    (id: string) => setTimestampId((prev) => (prev === id ? null : id)),
    [],
  );
  const hideTime = useCallback(() => setTimestampId(null), []);
  const details = useCallback(() => {
    setTimestampId(null);
    setDetailed(true);
  }, []);
  const reply = useCallback(
    (message: Message) => {
      const draft = drafts.read(draftKey);
      if (draft.sending) return;
      const author =
        message.role === "user" ? "You" : (message.author ?? chat.title);
      const content =
        (splitReply(message.text)?.body ?? message.text) ||
        message.attachments?.map((a) => a.name).join(", ") ||
        "";
      drafts.edit(
        draftKey,
        quote(author, content) + (splitReply(draft.text)?.body ?? draft.text),
      );
      setTimestampId(null);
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
  const empty = messages.length === 0;
  return (
    <SafeAreaView
      edges={[]}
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
            inverted
            data={newestFirst}
            maintainVisibleContentPosition={
              away ? { minIndexForVisible: 0 } : undefined
            }
            contentContainerStyle={[
              styles.feed,
              {
                // The list is inverted. Reserve room for the measured input
                // only at rest, so scrolling can pass behind the controls.
                paddingTop: dockHeight + 8,
                paddingBottom: headerHeight ?? 6,
                justifyContent: empty
                  ? "center"
                  : focused
                    ? "flex-start"
                    : "flex-end",
              },
            ]}
            keyExtractor={(item) => item.id}
            renderItem={({ item, index }) => (
              <MessageRow
                separator={timeSeparator(newestFirst, index, now)}
                message={item}
                previous={newestFirst[index + 1]}
                next={newestFirst[index - 1]}
                chat={chat}
                focused={focused}
                showTime={timestampId === item.id}
                onToggleTime={toggleTime}
                onHold={hold}
                openArtifact={openArtifact}
                openImage={openImage}
                onStep={canStep ? sendStep : null}
                streaming={state.working && item.id === lastId}
              />
            )}
            ListHeaderComponent={
              !state.syncing &&
              state.working &&
              !state.approvals?.length &&
              state.status === "ready" &&
              !state.readOnly ? (
                <View style={styles.activity} accessibilityLiveRegion="polite">
                  <ActivityIndicator size="small" color={colors.muted} />
                  <Text style={{ fontSize: 13, color: colors.muted }}>
                    Working…
                  </Text>
                </View>
              ) : undefined
            }
            ListFooterComponent={
              state.syncing ? (
                <ActivityIndicator
                  accessibilityLabel="Loading messages"
                  color={colors.muted}
                />
              ) : state.status === "ready" ? (
                <>
                  {state.earlier && (
                    <Pressable
                      accessibilityRole="button"
                      disabled={state.earlier === "loading"}
                      onPress={() => {
                        consecutiveLoads.current = 0;
                        following.current = false;
                        requestEarlier();
                      }}
                      style={{
                        alignSelf: "center",
                        paddingVertical: 12,
                        paddingHorizontal: 14,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 14,
                          fontWeight: "500",
                          color: colors.muted,
                        }}
                      >
                        {state.earlier === "loading"
                          ? "Loading earlier messages…"
                          : state.earlier === "failed"
                            ? "Try loading earlier messages again"
                            : "Load earlier messages"}
                      </Text>
                    </Pressable>
                  )}
                  {(!empty || !state.earlier) && (
                    <Introduction now={now} chat={chat} empty={empty} />
                  )}
                </>
              ) : undefined
            }
            keyboardDismissMode={
              Platform.OS === "ios" ? "interactive" : "on-drag"
            }
            keyboardShouldPersistTaps="handled"
            scrollEventThrottle={16}
            onScroll={({ nativeEvent }) => {
              const { contentSize, contentOffset, layoutMeasurement } =
                nativeEvent;
              if (dragging.current) updateJump(contentOffset.y);
              if (
                !following.current &&
                contentSize.height -
                  contentOffset.y -
                  layoutMeasurement.height <
                  180 &&
                state.earlier === "available" &&
                consecutiveLoads.current < 4
              )
                requestEarlier();
            }}
            onScrollBeginDrag={beginScroll}
            onScrollEndDrag={(event) => {
              const velocity = event.nativeEvent.velocity?.y;
              if (!velocity || Math.abs(velocity) < 0.05) finishScroll(event);
              else updateJump(event.nativeEvent.contentOffset.y);
            }}
            onMomentumScrollEnd={finishScroll}
            onScrollToTop={showLatest}
          />
          {away && (
            <View
              pointerEvents="box-none"
              style={[styles.overlay, { bottom: dockHeight }]}
            >
              <Surface style={styles.pill} interactive>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Jump to latest"
                  onPress={showLatest}
                  hitSlop={5}
                  style={styles.jump}
                >
                  <Glyph
                    name="arrow.down"
                    fallback="arrow-down"
                    color={colors.text}
                    size={15}
                  />
                  {away.lastId !== lastId && (
                    <Text
                      style={{
                        color: colors.text,
                        fontSize: 13,
                        fontWeight: "500",
                      }}
                    >
                      New reply
                    </Text>
                  )}
                </Pressable>
              </Surface>
            </View>
          )}
          <View
            style={styles.overlay}
            pointerEvents="box-none"
            onLayout={({ nativeEvent }) =>
              measureDock(nativeEvent.layout.height)
            }
          >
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
              hideTime={hideTime}
              showDetails={detailed}
              toggleDetails={
                canSwitch
                  ? () => {
                      hideTime();
                      showLatest();
                      setDetailed((value) => !value);
                    }
                  : null
              }
              reconnect={() => {
                setState({ ...connecting, messages: state.messages });
                setAttempt((count) => count + 1);
              }}
            />
          </View>
        </View>
      </KeyboardAvoidingView>
      {held && (
        <MessageActions
          message={held.message}
          anchor={held.y}
          author={
            held.message.role === "user"
              ? "You"
              : (held.message.author ?? chat.title)
          }
          close={() => setHeld(null)}
          reply={
            focused && !state.readOnly && !held.message.card
              ? () => reply(held.message)
              : null
          }
          detailed={focused ? details : null}
          react={
            state.status === "ready" &&
            !state.readOnly &&
            state.reactions &&
            held.message.role === "assistant" &&
            (computer.remote === null
              ? !state.working
              : !!held.message.replyBlockId)
              ? (emoji) => {
                  const stream = thread.current;
                  void stream
                    ?.react?.(held.message.id, emoji)
                    .catch((err: Error) => {
                      if (thread.current === stream)
                        Alert.alert("Reaction unavailable", err.message);
                    });
                }
              : null
          }
        />
      )}
      {attachment && (
        <AttachmentViewer
          attachment={attachment}
          remote={computer.remote}
          taskId={taskId}
          chatId={chat.id}
          close={() => openImage(null)}
        />
      )}
      {artifact && (
        <Modal
          visible
          animationType="slide"
          presentationStyle="pageSheet"
          onRequestClose={() => openArtifact(null)}
        >
          <SafeAreaView
            edges={["bottom"]}
            style={[common.fill, { backgroundColor: colors.background }]}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                paddingHorizontal: 12,
              }}
            >
              <Text
                style={{
                  fontSize: 16,
                  fontWeight: "600",
                  color: colors.text,
                  flex: 1,
                }}
              >
                Artifacts
              </Text>
              <Button
                icon="x"
                label="Close artifact"
                onPress={() => openArtifact(null)}
              />
            </View>
            <Artifacts
              remote={computer.remote}
              task={{ id: taskId, title: chat.title }}
              initialId={artifact}
              comments={false}
            />
          </SafeAreaView>
        </Modal>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  feed: {
    paddingHorizontal: 14,

    flexGrow: 1,
  },
  activity: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    marginTop: 9,
    marginLeft: 4,
  },
  overlay: { position: "absolute", left: 0, right: 0, bottom: 0 },
  pill: { alignSelf: "center", borderRadius: 21, marginVertical: 3 },
  jump: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    minWidth: 36,
    justifyContent: "center",
    paddingHorizontal: 10,
    gap: 6,
  },
});
