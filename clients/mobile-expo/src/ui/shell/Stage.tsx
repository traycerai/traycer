import { useCallback, useEffect, useState } from "react";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationOptions } from "@react-navigation/native-stack";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isUnavailableEpicCode } from "@/lib/epics/unavailable-epic";
import { useRegionShown } from "@/lib/layout-overrides";
import { useOnboardingDue } from "@/stores/onboarding/onboarding-store";
import type { ComputerClient, Task } from "../../client";
import { lookAt } from "../../live/directory/notifications";
import { common, useAppearance } from "../appearance";
import { ChatHeader } from "../chat/header/ChatHeader";
import { ChatHost } from "../ChatHost";
import { ChatScreen } from "../ChatScreen";
import { HomeScreen } from "../create/home/HomeScreen";
import { TerminalsButton } from "../create/home/TerminalsButton";
import { TaskMigration } from "../inbox/migration/TaskMigration";
import { panels } from "../navigation";
import { FirstRunTip, useFirstRunGuide } from "../onboarding/FirstRunTip";
import { RoleNotice } from "../task";
import { useTaskLive } from "../task/live";
import { MoveBar } from "../task/move";
import { BellButton } from "./BellButton";
import { IconButton } from "./controls";
import { useDrawerData } from "./drawer-data";
import { Notices } from "./Notices";
import { useFrame } from "./frame-context";
import type { Place } from "./frame";
import { Guard } from "./Guard";
import { LoadFailed } from "./LoadFailed";
import { Monitor } from "./monitor/Monitor";
import { useNavigator } from "./navigator";
import { Opening } from "./Opening";
import { useScreenActive } from "./stack";
import { StageBar } from "./StageBar";
import { TaskPage } from "./TaskPage";
import { PanelBody } from "./TaskPanel";
import { NeedsComputer, useWaiting } from "./Waiting";

/** The first screen of the stack: the composer, a chat, or a task's panel. */
export function Stage() {
  const { frame, computer, hostId, sample } = useFrame();
  const { colors, dark } = useAppearance();
  const navigation = useNavigation();
  const welcome = useOnboardingDue() && !sample;
  const { top } = useSafeAreaInsets();
  const { place } = frame;
  const active = useScreenActive();
  const taskId = place.kind === "home" ? null : place.task.id;
  const chat = place.kind === "chat" ? place.chat : null;
  const chatId = chat?.id ?? null;
  const originHostId = chat ? (chat.remoteHostId ?? hostId) : null;
  // The first-run welcome covers the app in black.
  const light = dark || welcome;
  useEffect(() => {
    const options: NativeStackNavigationOptions = {
      statusBarStyle: light ? "light" : "dark",
    };
    navigation.setOptions(options);
  }, [navigation, light]);
  // What the person is looking at stops being news.
  useEffect(() => {
    if (active && computer?.remote && taskId)
      return lookAt({ originHostId, epicId: taskId, chatId });
  }, [active, computer, taskId, chatId, originHostId]);
  const page =
    place.kind === "home" ? (
      <Home />
    ) : place.kind === "opening" ? (
      <Opening
        key={JSON.stringify([place.task.id, place.chatId])}
        place={place}
      />
    ) : place.kind === "panel" ? (
      <TaskPage task={place.task} title={panels[place.panel]}>
        <PanelBody task={place.task} panel={place.panel} />
      </TaskPage>
    ) : (
      <ChatPage place={place} />
    );
  return (
    <View style={[common.fill, { backgroundColor: colors.background }]}>
      {computer && place.kind !== "home" ? (
        <Served key={place.task.id} computer={computer} task={place.task}>
          {page}
        </Served>
      ) : (
        page
      )}
      <Notices computer={computer} top={top + 62}>
        {computer && place.kind === "chat" && (
          <Moving computer={computer} task={place.task} />
        )}
      </Notices>
    </View>
  );
}

/**
 * The task's page, once its computer serves the task. An old task's chats
 * cannot be read until the computer has brought it up to date, so the page
 * mounts after that and reads them again.
 */
function Served({
  computer,
  task,
  children,
}: {
  computer: ComputerClient;
  task: Task;
  children: React.ReactNode;
}) {
  const { live, retry } = useTaskLive(computer, task.id);
  const go = useNavigator();
  const { refusal } = live;
  // A task that is not there any more closes by itself.
  if (refusal !== null && !isUnavailableEpicCode(refusal.code))
    return (
      <TaskPage task={task} title={task.title}>
        <LoadFailed computer={computer} refusal={refusal} retry={retry} />
      </TaskPage>
    );
  if (live.migration.status === "idle")
    return (
      <>
        <RoleNotice live={live} />
        {children}
      </>
    );
  return (
    <TaskPage task={task} title={task.title}>
      <TaskMigration
        computer={computer}
        taskId={task.id}
        migration={live.migration}
        onClose={() => go.closeTask(task.id)}
      />
    </TaskPage>
  );
}

/** A task is read-only while it moves, so its chats say so. */
function Moving({ computer, task }: { computer: ComputerClient; task: Task }) {
  const { live } = useTaskLive(computer, task.id);
  return <MoveBar computer={computer} task={task} live={live} />;
}

function Home() {
  const { computer } = useFrame();
  const go = useNavigator();
  const guide = useFirstRunGuide();
  const usage = useRegionShown("usageLimits");
  const monitor = useRegionShown("resourceMonitor");
  return (
    <>
      <StageBar title={null}>
        {usage && (
          <IconButton
            symbol="chart.bar"
            label="Usage"
            onPress={() => go.openSettings("usage")}
          />
        )}
        {monitor && (
          <IconButton
            symbol="cpu"
            label="Resources"
            onPress={() =>
              go.present({
                title: "Resources",
                detents: "half",
                render: () => <Monitor />,
              })
            }
          />
        )}
        <BellButton />
        {computer && <TerminalsButton computer={computer} />}
      </StageBar>
      <Guard name="This page">
        <NeedsComputer>
          {computer && <HomeScreen computer={computer} />}
        </NeedsComputer>
      </Guard>
      {guide && <MenuTip />}
    </>
  );
}
/** Points a new person at their tasks, unless there are none. */
function MenuTip() {
  const { top, left } = useSafeAreaInsets();
  const { status, tasks } = useDrawerData();
  const go = useNavigator();
  if (status === "ready" && !tasks.length) return null;
  return (
    <FirstRunTip
      step="tasks-menu"
      points="up"
      arrow={25}
      onAction={() => go.openDrawer()}
      style={{ position: "absolute", top: top + 60, left: left + 12 }}
    />
  );
}

function ChatPage({ place }: { place: Extract<Place, { kind: "chat" }> }) {
  const { computer, hostId, dispatch } = useFrame();
  const waiting = useWaiting();
  const [header, measure] = useState(0);
  const { task, chat, focus } = place;
  const landed = useCallback(() => dispatch({ type: "landed" }), [dispatch]);
  if (!computer || waiting)
    return (
      <TaskPage task={task} title={chat.title}>
        {null}
      </TaskPage>
    );
  return (
    <>
      <Guard key={chat.id} name="This chat">
        <ChatHost computer={computer} task={task} chat={chat}>
          {(owner, selected) => (
            <ChatScreen
              computer={owner}
              hostId={owner.remote?.hostId ?? hostId ?? ""}
              taskId={task.id}
              chat={selected}
              headerHeight={header}
              focus={focus}
              onFocused={landed}
            />
          )}
        </ChatHost>
      </Guard>
      <ChatHeader
        computer={computer}
        task={task}
        chat={chat}
        measure={measure}
      />
    </>
  );
}
