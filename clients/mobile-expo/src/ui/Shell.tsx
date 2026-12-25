import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Alert, BackHandler, Keyboard, Platform, View } from "react-native";
import { FullWindowOverlay } from "react-native-screens";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { Computer, ComputerClient } from "../client";
import { common } from "./appearance";
import { DiagramEngine } from "./chat/markdown/diagram/engine";
import { RequestWatch } from "./create/dashboard/changes/drafts";
import { FACTORY_TEXT, startNewTask } from "./create/drafts/open";
import { SandboxSends } from "./create/home/SandboxSends";
import { History } from "./History";
import { HomePage } from "./inbox/home/HomePage";
import { InboxWatch } from "./inbox/InboxWatch";
import { panels } from "./navigation";
import { endFirstRunGuide } from "./onboarding/FirstRunTip";
import { Notifications } from "./Notifications";
import { SearchScreen } from "./search/SearchScreen";
import { Computers } from "./shell/Computers";
import { Drawer, useDrawerForm } from "./shell/Drawer";
import { sidebarKept } from "./shell/drawer-settings";
import { EMPTY_FRAME, reduceFrame, type SavedFrame } from "./shell/frame";
import { FrameContext, type Trouble } from "./shell/frame-context";
import {
  type Navigator,
  NavigatorContext,
  type Stage as StageValue,
  StageContext,
  useStage,
} from "./shell/navigator";
import { Settings } from "./shell/screens";
import { saveFrame } from "./shell/session";
import { AppStack, dismissAll, presentSheet, pushRoot } from "./shell/stack";
import { Stage } from "./shell/Stage";
import { StoreRepair } from "./shell/StoreRepair";
import { receiveTargets } from "./shell/targets";
import { PanelBody, panelFor, switchPanel, TaskPanel } from "./shell/TaskPanel";
import { Toasts } from "./shell/toast";
import { ToastBridge } from "./settings/agents/runtime/toasts";
import { BellWatch, useAttention } from "./shell/BellButton";
import { FrameWatch } from "./shell/FrameWatch";
import { useTrail } from "./shell/useTrail";
import { Sidebar } from "./Sidebar";
import { openChatSettings, startNewChat } from "./task";

interface Props {
  userId: string | null;
  sample: boolean;
  saved: SavedFrame | null;
  /** Null until the first computer answers. */
  computer: ComputerClient | null;
  hostId: string | null;
  trouble: Trouble | null;
  retry: () => void;
  computers: () => Promise<readonly Computer[]>;
  useComputer: (computer: Computer) => void;
  signOut: () => void;
}

function Home() {
  return <HomePage computer={useStage().computer} />;
}

/** The signed-in app: the task list, the page beside it, and the screens above. */
export function Shell(props: Props) {
  const { userId, sample, computer, hostId, trouble, retry } = props;
  const [frame, dispatch] = useReducer(
    reduceFrame,
    props.saved?.frame ?? EMPTY_FRAME,
  );
  const form = useDrawerForm();
  const docked = form !== "drawer";
  const [pulled, setPulled] = useState(false);
  const [beside, setBeside] = useState(false);
  const kept = useSyncExternalStore(sidebarKept.subscribe, sidebarKept.get);
  const open = !docked ? pulled : form === "docked" ? beside : kept;
  const [depth, setDepth] = useState(0);
  const attention = useAttention();
  const trail = useTrail(frame, dispatch);
  const steps = useSettingsStore((state) => state.mobileSwipeHistory);

  // The start tries this computer first, so a launch without one keeps it.
  const lastHostId = useRef(props.saved?.hostId ?? null);
  useEffect(() => {
    lastHostId.current = hostId ?? lastHostId.current;
    if (!sample) saveFrame(userId, { hostId: lastHostId.current, frame });
  }, [userId, sample, hostId, frame]);

  const now = { ...props, frame, open, docked, form };
  const latest = useRef(now);
  useLayoutEffect(() => {
    latest.current = now;
  });

  const go = useMemo((): Navigator => {
    const closeDrawer = () => {
      setPulled(false);
    };
    // A place is never under a sheet or a pushed screen.
    const arrive = () => {
      Keyboard.dismiss();
      dismissAll();
      closeDrawer();
    };
    const root = (screen: Parameters<Navigator["pushRoot"]>[0]) => {
      const { open: covered, docked: beside } = latest.current;
      pushRoot(screen, !covered || beside);
      closeDrawer();
    };
    const readComputers = () => latest.current.computers();
    const navigator: Navigator = {
      home() {
        arrive();
        dispatch({ type: "home" });
      },
      newTask(text) {
        arrive();
        startNewTask(text);
        dispatch({ type: "home" });
      },
      newFactory() {
        arrive();
        startNewTask(FACTORY_TEXT);
        dispatch({ type: "home" });
      },
      openTask(task) {
        arrive();
        endFirstRunGuide();
        dispatch({ type: "open", task, chatId: null, focus: null });
      },
      openChat(task, chat, focus) {
        arrive();
        endFirstRunGuide();
        dispatch({ type: "chat", task, chat, focus });
      },
      openChatId(task, chatId, focus) {
        arrive();
        endFirstRunGuide();
        dispatch({ type: "open", task, chatId, focus });
      },
      openPanel(task, panel) {
        Keyboard.dismiss();
        if (switchPanel(task.id, panel)) return;
        presentSheet({
          title: task.title,
          detents: "half",
          render: () => <TaskPanel task={task} initial={panel} />,
        });
      },
      openPanelScreen: (task, panel) =>
        root({
          title: panels[panel],
          render: () => <PanelBody task={task} panel={panel} />,
        }),
      newChat(task, kind) {
        const { computer: client } = latest.current;
        if (client) startNewChat({ navigator, computer: client, task, kind });
      },
      editChat(task, chat) {
        const { computer: client } = latest.current;
        if (client) openChatSettings(navigator, client, task, chat);
      },
      closeTask: (taskId) => dispatch({ type: "close", taskId }),

      openDrawer() {
        Keyboard.dismiss();
        const { form: shape, open: shown } = latest.current;
        if (shape === "drawer") setPulled(true);
        else if (shape === "docked") setBeside(!shown);
        else sidebarKept.set(!shown);
      },
      openHomePage: () => root({ title: "Home", render: () => <Home /> }),
      openHistory: () => root({ title: "History", render: () => <History /> }),
      openNotifications: () =>
        presentSheet({
          title: "Notifications",
          detents: "full",
          render: () => <Notifications />,
        }),
      openSearch: () =>
        root({ title: "Search", render: () => <SearchScreen query={null} /> }),
      openSettings: (section) =>
        presentSheet({
          title: "Settings",
          detents: "full",
          bare: true,
          render: () => <Settings section={section} />,
        }),
      switchComputer: () =>
        presentSheet({
          title: "Hosts",
          detents: "half",
          offline: true,
          render: () => (
            <Computers
              read={readComputers}
              currentId={latest.current.hostId}
              choose={(item) => {
                dismissAll();
                latest.current.useComputer(item);
              }}
            />
          ),
        }),
      signOut: () => {
        if (latest.current.sample) latest.current.signOut();
        else
          Alert.alert(
            "Sign out?",
            "You’ll need to sign in again to use Traycer in this app.",
            [
              { text: "Cancel", style: "cancel" },
              {
                text: "Sign out",
                style: "destructive",
                onPress: () => {
                  dismissAll();
                  latest.current.signOut();
                },
              },
            ],
          );
      },

      push: (screen) => root(screen),
      pushRoot: (screen) => root(screen),
      present: presentSheet,
      back: () => undefined,
      dismissAll,
    };
    return navigator;
  }, []);

  useEffect(
    () =>
      receiveTargets((target) => {
        if (target.kind === "notifications") go.openNotifications();
        else if (target.kind === "settings") go.openSettings(target.section);
        else {
          const { taskId, chatId, focus } = target;
          const held = latest.current.frame.tabs.find(
            (tab) => tab.task.id === taskId,
          );
          const task = held?.task ?? {
            id: taskId,
            title: target.title ?? "Task",
          };
          if (chatId) go.openChatId(task, chatId, focus);
          else go.openTask(task);
        }
      }),
    [go],
  );
  useEffect(() => {
    if (!open || docked) return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      setPulled(false);
      return true;
    });
    return () => listener.remove();
  }, [open, docked]);

  const { place } = frame;
  const task = place.kind === "home" ? null : place.task;
  const chat = place.kind === "chat" ? place.chat : null;
  const recent = task
    ? frame.tabs.find((tab) => tab.task.id === task.id)?.chats
    : undefined;
  const stage = useMemo(
    (): StageValue | null =>
      computer && {
        computer,
        hostId: hostId ?? "",
        task,
        chat,
        recent: recent ?? [],
        attention,
      },
    [computer, hostId, task, chat, recent, attention],
  );
  const state = useMemo(
    () => ({
      frame,
      dispatch,
      computer,
      hostId,
      trouble,
      retry,
      userId,
      sample,
    }),
    [frame, computer, hostId, trouble, retry, userId, sample],
  );
  const showPanel = useCallback(() => {
    if (task) go.openPanel(task, panelFor(chat));
  }, [go, task, chat]);
  return (
    <FrameContext value={state}>
      <StageContext value={stage}>
        <NavigatorContext value={go}>
          <View style={common.fill}>
            <Drawer
              open={open}
              onOpen={setPulled}
              swipe={depth === 0}
              onLeftEdge={steps ? trail.back : null}
              onRightEdge={steps ? trail.forward : task ? showPanel : null}
              sidebar={<Sidebar />}
            >
              <AppStack stage={Stage} onChange={setDepth} />
            </Drawer>
            <FrameWatch computer={computer} frame={frame} dispatch={dispatch} />
            <InboxWatch />
            <ToastBridge />
            {computer && <BellWatch computer={computer} />}
            {computer && <SandboxSends />}
            {computer && <StoreRepair computer={computer} />}
            {computer?.remote && task && (
              <RequestWatch
                key={task.id}
                remote={computer.remote}
                epicId={task.id}
              />
            )}
            <DiagramEngine />
            {Platform.OS === "ios" ? (
              <FullWindowOverlay
                unstable_accessibilityContainerViewIsModal={false}
              >
                <Toasts />
              </FullWindowOverlay>
            ) : (
              <Toasts />
            )}
          </View>
        </NavigatorContext>
      </StageContext>
    </FrameContext>
  );
}
