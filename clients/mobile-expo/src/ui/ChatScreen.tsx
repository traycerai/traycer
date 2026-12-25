import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  Pressable,
  StyleSheet,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { Chat, ComputerClient, Thread } from "../client";
import { lookAt } from "../live/directory/notifications";
import { useAppearance } from "./appearance";
import { Surface } from "./chat/Chrome";
import { mayAct } from "./chat/composer/access";
import { ChatDock, type DockHandle } from "./chat/composer/ChatDock";
import { ReplyVoice } from "./chat/composer/ReplyVoice";
import { useChatRoots } from "./chat/folders/gate";
import { useDetailed } from "./chat/header/detailed";
import { ChatFind } from "./chat/search/ChatFind";
import { KeepClear } from "./chat/segments/cards/clearance";
import { useChatState } from "./chat/segments/cards/session";
import { TranscriptList, type TranscriptHandle } from "./chat/TranscriptList";
import { type ReplyTarget, TranscriptScope } from "./chat/TranscriptScope";
import { AppText, haptic, Symbol, toast } from "./parts";
import { openArtifact } from "./resources/artifacts/open";
import { useOpenFile } from "./resources/files/useOpenFile";
import { type ChatFocus, useNavigator } from "./shell/navigator";
import { useScreenActive } from "./shell/stack";

interface Props {
  computer: ComputerClient;
  hostId: string;
  taskId: string;
  chat: Chat;
  headerHeight?: number;
  /** Where to land. The screen calls `onFocused` once it has gone there. */
  focus: ChatFocus | null;
  onFocused: () => void;
}

export function ChatScreen(props: Props) {
  const key = JSON.stringify([props.hostId, props.taskId, props.chat.id]);
  return <OpenChat key={key} {...props} />;
}

const inTurn = (state: ChatSessionState) => state.activeTurn !== null;
const nothing = () => undefined;

function useThread(
  computer: ComputerClient,
  taskId: string,
  chatId: string,
): Thread | null {
  const [thread, setThread] = useState<Thread | null>(null);
  useEffect(() => {
    const opened = computer.open(taskId, chatId);
    setThread(opened);
    let away = AppState.currentState === "background";
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "background") away = true;
      else if (state === "active" && away) {
        away = false;
        opened.refresh();
      }
    });
    return () => {
      listener.remove();
      setThread(null);
      opened.close();
    };
  }, [computer, taskId, chatId]);
  return thread;
}

/** How tall the dock is once it is still. A drag moves it on every frame. */
function useDockHeight(): [number, (event: LayoutChangeEvent) => void] {
  const [height, setHeight] = useState(0);
  const waiting = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (waiting.current !== null) clearTimeout(waiting.current);
    },
    [],
  );
  const measure = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    const next = Math.round(nativeEvent.layout.height);
    if (waiting.current === null) setHeight(next);
    else clearTimeout(waiting.current);
    waiting.current = setTimeout(() => {
      waiting.current = null;
      setHeight(next);
    }, 90);
  }, []);
  return [height, measure];
}

function OpenChat({
  computer,
  hostId,
  taskId,
  chat,
  headerHeight,
  focus,
  onFocused,
}: Props) {
  const { colors, dark } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const go = useNavigator();
  const active = useScreenActive();
  const thread = useThread(computer, taskId, chat.id);
  useEffect(() => thread?.setShown(active), [thread, active]);
  const session = thread?.session ?? null;
  const canAct = useChatState(session, mayAct, false);
  const working = useChatState(session, inTurn, false);
  const loaded = useChatState(session, (state) => state.snapshotLoaded, false);
  const roots = useChatRoots(session);
  const openPath = useOpenFile();

  const detailed = useDetailed(chat);

  const list = useRef<TranscriptHandle>(null);
  const dock = useRef<DockHandle>(null);
  const [dockHeight, measureDock] = useDockHeight();
  const [near, setNear] = useState(true);
  const [unseen, setUnseen] = useState(0);

  useEffect(
    () =>
      active
        ? lookAt({
            originHostId: hostId,
            epicId: taskId,
            chatId: near ? chat.id : null,
          })
        : undefined,
    [active, near, hostId, taskId, chat.id],
  );

  const landed = useRef<ChatFocus | null>(null);
  useEffect(() => {
    if (focus === null || landed.current === focus) return;
    const { jump, artifactId, threadId } = focus;
    if (jump !== undefined && !loaded) return;
    landed.current = focus;
    if (jump !== undefined)
      void list.current?.goTo(jump).then((found) => {
        if (!found) toast({ message: "That message is no longer here." });
      });
    if (artifactId !== undefined)
      openArtifact(
        go,
        { id: taskId, title: "" },
        { artifactId, threadId: threadId ?? null },
      );
    onFocused();
  }, [focus, loaded, go, taskId, onFocused]);

  const showLatest = useCallback(() => list.current?.scrollToLatest(true), []);
  const onSent = useCallback(() => list.current?.scrollToLatest(false), []);
  const showDetailed = useCallback(
    () => setCourierDetailedView(chat.id, true),
    [chat.id],
  );
  const reply = useCallback(
    (target: ReplyTarget) => dock.current?.reply(target),
    [],
  );
  const edit = useCallback(
    (message: ChatMessage) => dock.current?.edit(message),
    [],
  );
  const sendStep = useCallback(
    (prompt: string) => dock.current?.sendText(prompt) ?? false,
    [],
  );
  const openChat = useCallback(
    (chatId: string) => go.openChatId({ id: taskId, title: "" }, chatId, null),
    [go, taskId],
  );
  const openFile = useCallback(
    (path: string, line: number | null) =>
      openPath(
        path,
        line,
        (roots ?? []).map((folder) => folder.root),
      ),
    [openPath, roots],
  );

  const rest = Math.max(8, bottom);
  const lift = { closed: 0, opened: rest - 6 };
  return (
    <View
      style={[
        styles.fill,
        { backgroundColor: dark ? colors.background : colors.card },
      ]}
    >
      <TranscriptScope
        computer={computer}
        taskId={taskId}
        chat={chat}
        thread={thread}
        focused={!detailed}
        canAct={canAct}
        working={working}
        openChat={openChat}
        openFile={openFile}
        onSendStep={sendStep}
        onReply={reply}
        onEdit={edit}
        onDetailed={detailed ? null : showDetailed}
      >
        <ChatFind />
        <TranscriptList
          handle={list}
          topInset={headerHeight ?? 6}
          bottomInset={dockHeight}
          onNearEnd={setNear}
          onUnseen={setUnseen}
          onScrollBegin={nothing}
        />
        <ReplyVoice thread={thread} chat={chat} focused={!detailed} />
        {!near && (
          <KeyboardStickyView
            offset={lift}
            pointerEvents="box-none"
            style={[styles.over, { bottom: dockHeight }]}
          >
            <Animated.View
              pointerEvents="box-none"
              entering={FadeIn.duration(120)}
              exiting={FadeOut.duration(120)}
            >
              <KeepClear style={styles.clear}>
                <JumpButton unseen={unseen} onPress={showLatest} />
              </KeepClear>
            </Animated.View>
          </KeyboardStickyView>
        )}
        <KeyboardStickyView
          offset={lift}
          pointerEvents="box-none"
          style={styles.over}
        >
          <View
            pointerEvents="box-none"
            style={[styles.dock, { paddingBottom: rest }]}
            onLayout={measureDock}
          >
            <ChatDock
              handle={dock}
              computer={computer}
              hostId={hostId}
              taskId={taskId}
              chat={chat}
              thread={thread}
              roots={roots}
              detailed={detailed}
              onSent={onSent}
            />
          </View>
        </KeyboardStickyView>
      </TranscriptScope>
    </View>
  );
}

function JumpButton({
  unseen,
  onPress,
}: {
  unseen: number;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <Surface style={styles.pill} interactive>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          unseen > 0 ? "New reply, jump to latest" : "Jump to latest"
        }
        hitSlop={5}
        onPress={() => {
          haptic("selection");
          onPress();
        }}
        style={styles.jump}
      >
        <Symbol
          name="arrow.down"
          size={14}
          weight="semibold"
          color={colors.text}
        />
        {unseen > 0 && (
          <AppText kind="footnote" weight="500">
            New reply
          </AppText>
        )}
      </Pressable>
    </Surface>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  over: { position: "absolute", left: 0, right: 0, bottom: 0 },
  dock: { paddingHorizontal: 12, paddingTop: 5 },
  clear: { alignSelf: "center" },
  pill: { borderRadius: 21, marginVertical: 3 },
  jump: {
    minHeight: 36,
    minWidth: 36,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 10,
    gap: 6,
  },
});
