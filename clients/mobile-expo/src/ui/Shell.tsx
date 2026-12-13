import { restoreOpenTasks, saveOpenTasks } from "./openTasks";
import { ChatIdentity } from "./ChatIdentity";
import Feather from "@expo/vector-icons/Feather";
import { useEffect, useState } from "react";
import {
  Alert,
  AppState,
  BackHandler,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { Chat, ComputerClient, Task } from "../client";
import { common, Loading, useAppearance } from "./appearance";
import { ChatScreen } from "./ChatScreen";
import { CreatePage } from "./create";
import type { Drafts } from "./drafts";
import { History } from "./History";
import {
  createRequestTracker,
  closeTask,
  mergeRows,
  panels,
  sectionFor,
  visit,
  type Page,
  type Panel,
  type Trail,
} from "./navigation";
import { loadNotices, Notifications } from "./Notifications";
import { Button, Choices, Drawer, icons, layout, type Icon } from "./parts";
import { SettingsPage } from "./settings";
import { Sidebar } from "./Sidebar";
import { Mascot } from "./Mascot";
import { PanelContent, TaskDrawer } from "./TaskViews";

type Choice = { title: string; icon: Icon; action: () => void };
type Dialog = "sidebar" | "task" | "menu" | "tabs" | null;
export function Shell({
  computer,
  hostId,
  drafts,
  switchHost,
  signOut,
}: {
  computer: ComputerClient;
  hostId: string;
  drafts: Drafts;
  switchHost: () => void;
  signOut: () => void;
}) {
  const { colors } = useAppearance();
  const sample = computer.remote === null;
  const [trail, navigate] = useState<Trail>({
    pages: [{ type: "history" }],
    index: 0,
  });
  const page = trail.pages[trail.index];
  const [dialog, show] = useState<Dialog>(null);
  const [restored, setRestored] = useState(false);
  const [tabs, setTabs] = useState<readonly Task[]>([]);
  useEffect(() => {
    if (restored) saveOpenTasks(computer, tabs);
  }, [computer, tabs, restored]);
  const [opened, setOpened] = useState<Record<string, readonly Chat[]>>({});
  const [editing, setEditing] = useState<Chat | null>(null);
  function edit(c: Chat) {
    dismiss();
    setEditing(c);
  }
  const [panel, choose] = useState<Panel>("bots");
  const [pending, wait] = useState(false);
  const [needs, mark] = useState(new Map<string, number>());
  const [intent] = useState(createRequestTracker);
  const task = page.type === "task" ? page.task : null;
  const chat = page.type === "task" ? page.chat : null;
  const last = task ? (opened[task.id]?.[0] ?? null) : null;
  const title =
    page.type === "task"
      ? (page.chat?.title ?? panels[page.panel])
      : page.type === "create"
        ? "New " + page.kind
        : page.type === "notifications"
          ? "Notifications"
          : "History";
  useEffect(() => {
    let active = true;
    void restoreOpenTasks(computer).then(
      (items) => {
        if (active) {
          setTabs((prev) => mergeRows(items, prev));
          setRestored(true);
        }
      },
      () => undefined,
    );
    const refresh = () =>
      void loadNotices(computer, "attention").then(
        (notices) => {
          if (!active) return;
          const counts = new Map<string, number>();
          for (const n of notices)
            if (n.epicId) counts.set(n.epicId, 1 + (counts.get(n.epicId) ?? 0));
          mark(counts);
        },
        () => undefined,
      );
    refresh();
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    return () => {
      active = false;
      listener.remove();
      intent.cancel();
    };
  }, [computer, intent]);
  function dismiss() {
    show(null);
    wait(false);
    intent.cancel();
  }
  function go(next: Page) {
    dismiss();
    navigate((prev) => visit(prev, next));
  }
  function move(step: number) {
    dismiss();
    navigate((prev) => {
      const pages =
        step < 0 && prev.pages[prev.index].type === "create"
          ? prev.pages.slice(0, prev.index)
          : prev.pages;
      return {
        pages,
        index: Math.max(0, Math.min(prev.index + step, pages.length - 1)),
      };
    });
  }
  function back() {
    if (dialog || pending) {
      dismiss();
      return;
    }
    if (trail.index) move(-1);
    else switchHost();
  }
  useEffect(() => {
    if (page.type === "settings") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      back();
      return true;
    });
    return () => sub.remove();
  });
  const swipe = PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) =>
      g.x0 < 24 && g.dx > 12 && Math.abs(g.dy) < g.dx * 0.5,
    onPanResponderRelease: (_, g) => {
      if (g.dx > 50 || g.vx > 0.6) show("sidebar");
    },
  });
  function display(item: Task, selected: Chat | null, section: Panel) {
    setTabs((rows) => mergeRows(rows, [item]));
    if (selected)
      setOpened((prev) => ({
        ...prev,
        [item.id]: [
          selected,
          ...(prev[item.id] ?? []).filter((c) => c.id !== selected.id),
        ],
      }));
    choose(section);
    go({ type: "task", task: item, chat: selected, panel: section });
  }
  function openChat(item: Task, selected: Chat) {
    display(item, selected, sectionFor(selected));
  }
  async function openTask(
    item: Task,
    wanted: Chat | null,
    targetId?: string | null,
  ) {
    const current = wanted ?? (!targetId ? opened[item.id]?.[0] : null);
    if (current) {
      openChat(item, current);
      return;
    }
    const currentRequest = intent.start();
    show(null);
    wait(true);
    try {
      const rows = await computer.chats(item.id);
      if (!currentRequest()) return;
      const selected = targetId
        ? rows.find((c) => c.id === targetId)
        : (rows.find((c) => c.kind === "bot") ?? rows[0]);
      if (selected) openChat(item, selected);
      else {
        display(item, null, "bots");
        show("task");
      }
    } catch {
      if (!currentRequest()) return;
      wait(false);
      Alert.alert(
        "Couldn’t load chats",
        "Try another computer or open the task panels here.",
        [
          { text: "Cancel" },
          { text: "Open panels", onPress: () => display(item, null, "bots") },
          { text: "Switch computer", onPress: switchHost },
        ],
      );
    }
  }
  function close(item: Task) {
    dismiss();
    setTabs((prev) => prev.filter((t) => t.id !== item.id));
    setOpened((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    navigate((prev) => closeTask(prev, item.id));
  }
  function create(kind: "task" | "factory" | "worker" | "bot") {
    go({
      type: "create",
      kind,
      task: kind === "worker" || kind === "bot" ? task : null,
    });
  }
  const history = () => go({ type: "history" });
  const notifications = () => go({ type: "notifications" });
  const settings = () => go({ type: "settings" });
  const menu: Choice[] = [
    { title: "New task", icon: "plus", action: () => create("task") },
    { title: "New factory", icon: "box", action: () => create("factory") },
    { title: "History", icon: "clock", action: history },
    { title: "Settings", icon: "settings", action: settings },
    { title: "Switch computer", icon: "monitor", action: switchHost },
    {
      title: sample ? "Exit sample" : "Sign out",
      icon: "log-out",
      action: signOut,
    },
  ];
  if (task)
    menu.unshift(
      { title: "In this task", icon: "list", action: () => show("task") },
      { title: "New bot", icon: "plus", action: () => create("bot") },
      { title: "Close task", icon: "x", action: () => close(task) },
    );
  if (chat)
    menu.unshift({
      title: chat.kind === "bot" ? "Bot settings" : "Rename",
      icon: "edit-2",
      action: () => edit(chat),
    });
  const content =
    page.type === "settings" ? (
      <SettingsPage
        computer={computer}
        name={computer.name}
        onSwitch={switchHost}
        onSignOut={signOut}
        onStart={() => create("task")}
        onClose={back}
      />
    ) : page.type === "history" ? (
      <History
        computer={computer}
        open={(item) => void openTask(item, null)}
        create={() => create("task")}
      />
    ) : page.type === "notifications" ? (
      <Notifications
        computer={computer}
        open={(id, chatId) =>
          void openTask(
            tabs.find((t) => t.id === id) ?? { id, title: "Task" },
            null,
            chatId,
          )
        }
      />
    ) : page.type === "create" ? (
      <CreatePage
        computer={computer}
        kind={page.kind}
        task={page.task}
        onCancel={page.kind === "task" ? history : back}
        onCreated={(item, newChat, initial) => {
          computer.addSample?.(item, newChat, initial);
          if (newChat) openChat(item, newChat);
          else display(item, null, "bots");
        }}
      />
    ) : (
      page.type === "task" &&
      (page.chat ? (
        <ChatScreen
          key={JSON.stringify([page.task.id, page.chat.id])}
          computer={computer}
          hostId={hostId}
          taskId={page.task.id}
          chat={page.chat}
          drafts={drafts}
          sample={sample}
        />
      ) : (
        <PanelContent
          edit={edit}
          computer={computer}
          task={page.task}
          panel={page.panel}
          open={(item) => openChat(page.task, item)}
          create={create}
        />
      ))
    );
  const isSettings = page.type === "settings";
  return (
    <SafeAreaView
      edges={
        chat ? ["top", "left", "right"] : ["top", "left", "right", "bottom"]
      }
      style={[common.fill, { backgroundColor: colors.background }]}
    >
      <View style={common.fill} {...(isSettings ? {} : swipe.panHandlers)}>
        {!isSettings && (
          <View
            style={[
              layout.row,
              {
                backgroundColor: colors.surface,
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderColor: colors.border,
                paddingHorizontal: 4,
                gap: 0,
                minHeight: 48,
              },
            ]}
          >
            <Button
              icon="menu"
              label="Tasks and factories"
              onPress={() => show("sidebar")}
            />
            {page.type === "create" || page.type === "notifications" ? (
              <Button icon="chevron-left" label="Back" onPress={back} />
            ) : null}
            {page.type === "task" ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open tabs"
                onLongPress={chat ? () => edit(chat) : undefined}
                onPress={() => show("tabs")}
                style={[layout.row, { flex: 1, minHeight: 44, paddingLeft: 4 }]}
              >
                {chat ? (
                  <Mascot chat={chat} />
                ) : (
                  <Feather
                    name={icons[page.panel]}
                    size={16}
                    color={colors.muted}
                  />
                )}
                <Text
                  numberOfLines={1}
                  style={[layout.title, { color: colors.text }]}
                >
                  {title}
                </Text>
                <Feather name="chevron-down" color={colors.muted} size={14} />
              </Pressable>
            ) : (
              <Text
                numberOfLines={1}
                style={[layout.title, { flex: 1, color: colors.text }]}
              >
                {title}
              </Text>
            )}
            {sample && !task && (
              <Text style={{ color: colors.muted, fontSize: 11 }}>Sample</Text>
            )}
            {page.type !== "notifications" && (
              <Button
                icon="bell"
                label="Notifications"
                badge={needs.size > 0}
                onPress={notifications}
              />
            )}
            {task ? (
              <Button
                icon="list"
                label="Show what is in this task"
                onPress={() => show("task")}
              />
            ) : page.type === "history" ? (
              <Button
                icon="plus"
                label="New task"
                onPress={() => create("task")}
              />
            ) : null}
            <Button
              icon="more-horizontal"
              label="More"
              onPress={() => show("menu")}
            />
          </View>
        )}
        {content}
        {pending && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel opening task"
            onPress={dismiss}
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: colors.background, opacity: 0.93 },
            ]}
          >
            <Loading label="Opening task…" />
          </Pressable>
        )}
      </View>
      {dialog === "sidebar" && (
        <Drawer close={dismiss} wide={false}>
          <Sidebar
            computer={computer}
            tabs={tabs}
            current={task?.id ?? null}
            needs={needs}
            back={trail.index ? () => move(-1) : null}
            forward={
              trail.index < trail.pages.length - 1 ? () => move(1) : null
            }
            history={history}
            notifications={notifications}
            settings={settings}
            switchHost={() => {
              dismiss();
              switchHost();
            }}
            signOut={signOut}
            create={create}
            close={close}
            open={(item, selected) => void openTask(item, selected)}
            showPanels={(item) => {
              display(item, null, "bots");
              show("task");
            }}
          />
        </Drawer>
      )}
      {dialog === "task" && task && (
        <Drawer close={dismiss} wide>
          <TaskDrawer
            edit={edit}
            computer={computer}
            task={task}
            panel={panel}
            open={(item) => openChat(task, item)}
            create={create}
            last={last}
            choose={choose}
            menu={() => show("menu")}
            expand={() => display(task, null, panel)}
          />
        </Drawer>
      )}
      {editing && task && (
        <ChatIdentity
          computer={computer}
          task={task}
          chat={editing}
          close={() => setEditing(null)}
          onSave={(updated) => {
            computer.editSample?.(task.id, updated);
            setOpened((prev) => ({
              ...prev,
              [task.id]: (prev[task.id] ?? []).map((c) =>
                c.id === updated.id ? updated : c,
              ),
            }));
            navigate((prev) => ({
              ...prev,
              pages: prev.pages.map((entry) =>
                entry.type === "task" &&
                entry.task.id === task.id &&
                entry.chat?.id === updated.id
                  ? { ...entry, chat: updated }
                  : entry,
              ),
            }));
          }}
        />
      )}
      {dialog === "menu" && (
        <Choices
          title={task?.title ?? computer.name}
          options={menu}
          close={dismiss}
        />
      )}
      {dialog === "tabs" && task && (
        <Choices
          title={task.title}
          close={dismiss}
          options={[
            ...(opened[task.id] ?? []).map((c) => ({
              title: c.title,
              icon: icons[sectionFor(c)],
              action: () => openChat(task, c),
            })),
            { title: "In this task", icon: "list", action: () => show("task") },
            { title: "New bot", icon: "plus", action: () => create("bot") },
          ]}
        />
      )}
    </SafeAreaView>
  );
}
