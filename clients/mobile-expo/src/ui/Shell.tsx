import { nextDraft, type TaskDrafts } from "./create/taskDrafts";
import { type InitialWorkspace, saveOpenTasks } from "./openTasks";
import { ChatHost } from "./ChatHost";
import { ChatIdentity } from "./ChatIdentity";
import Feather from "@expo/vector-icons/Feather";
import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  AppState,
  BackHandler,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { Chat, ComputerClient, Task } from "../client";
import { common, Loading, useAppearance } from "./appearance";
import { BotSwitcher } from "./chat/BotSwitcher";
import { ChatBar } from "./chat/Chrome";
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
import { PanelContent, TaskSheet } from "./TaskViews";

type Choice = { title: string; icon: Icon; action: () => void };
type Dialog = "switcher" | "sidebar" | "task" | "menu" | "tabs" | null;
export function Shell({
  computer,
  hostId,
  drafts,
  initial,
  draft,
  changeDraft,
  switchHost,
  signOut,
}: {
  computer: ComputerClient;
  hostId: string;
  drafts: Drafts;
  initial: InitialWorkspace;
  draft: TaskDrafts;
  changeDraft: (text: TaskDrafts) => void;
  switchHost: () => void;
  signOut: () => void;
}) {
  const { colors } = useAppearance();
  const sample = computer.remote === null;
  const [trail, navigate] = useState<Trail>({
    pages: [initial.page],
    index: 0,
  });
  const page = trail.pages[trail.index];
  const [dialog, show] = useState<Dialog>(null);
  const [tabs, setTabs] = useState(initial.tabs);
  const [tabsEdited, editTabs] = useState(false);
  const [unresolved, setUnresolved] = useState<readonly string[]>(
    initial.unresolved ?? [],
  );
  const recover = useCallback(
    (tasks: readonly Task[], remaining: readonly string[]) => {
      setUnresolved(remaining);
      setTabs((prev) => mergeRows(prev, tasks));
    },
    [],
  );
  const [excluded, exclude] = useState<string[]>([]);
  const focus = trail.pages
    .slice(0, trail.index + 1)
    .reverse()
    .find(
      (entry) =>
        entry.type === "task" ||
        (entry.type === "create" && entry.kind === "task"),
    );
  useEffect(() => {
    // A restore or background repair is never a user edit. Do not overwrite
    // saved tabs if a cold host returned a partial list or a fallback draft.
    if (focus && (focus !== initial.page || tabsEdited))
      saveOpenTasks(computer, tabs, focus, unresolved);
  }, [computer, tabs, focus, initial, unresolved, tabsEdited]);
  const [opened, setOpened] = useState(() => {
    const entries = new Map<string, readonly Chat[]>();
    if (initial.page.type === "task" && initial.page.chat)
      entries.set(initial.page.task.id, [initial.page.chat]);
    return entries;
  });
  const [editing, setEditing] = useState<Chat | null>(null);
  function edit(c: Chat) {
    // iOS must finish dismissing its task sheet before presenting the editor.
    if (dialog !== "task" || Platform.OS !== "ios") dismiss();
    setEditing(c);
  }
  const [panel, choose] = useState<Panel>(
    initial.page.type === "task" ? initial.page.panel : "bots",
  );
  const [headerHeight, measureHeader] = useState(0);
  const [pending, wait] = useState(false);
  const [needs, mark] = useState(new Map<string, number>());
  const [intent] = useState(createRequestTracker);
  const task = page.type === "task" ? page.task : null;
  const chat = page.type === "task" ? page.chat : null;
  const last = task ? (opened.get(task.id)?.[0] ?? null) : null;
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
      const current = prev.pages[prev.index];
      const pages =
        step < 0 && current.type === "create" && current.kind !== "task"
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
    else show("sidebar");
  }
  useEffect(() => {
    if (page.type === "settings") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      back();
      return true;
    });
    return () => sub.remove();
  });
  const visibleTask = dialog === "task";
  function showTask() {
    Keyboard.dismiss();
    show("task");
  }
  function display(item: Task, selected: Chat | null, section: Panel) {
    editTabs(true);
    setUnresolved((ids) =>
      ids.includes(item.id) ? ids.filter((id) => id !== item.id) : ids,
    );
    setTabs((rows) => mergeRows(rows, [item]));
    if (selected)
      setOpened((prev) =>
        new Map(prev).set(item.id, [
          selected,
          ...(prev.get(item.id) ?? []).filter((c) => c.id !== selected.id),
        ]),
      );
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
    const current = wanted ?? (!targetId ? opened.get(item.id)?.[0] : null);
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
        : (rows.find((c) => c.kind === "bot" && !c.remoteHostId) ??
          rows.find((c) => c.kind === "bot") ??
          rows[0]);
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
    editTabs(true);
    setTabs((prev) => prev.filter((t) => t.id !== item.id));
    setOpened((prev) => {
      const next = new Map(prev);
      next.delete(item.id);
      return next;
    });
    navigate((prev) => closeTask(prev, item.id));
  }
  function create(kind: "task" | "factory" | "worker" | "bot") {
    if (kind === "task") changeDraft(nextDraft(draft, ""));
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
  const tabChoices: Choice[] = task
    ? [
        ...(opened.get(task.id) ?? []).map((c) => ({
          title: c.title,
          icon: icons[sectionFor(c)],
          action: () => openChat(task, c),
        })),
        { title: "In this task", icon: "list", action: showTask },
        { title: "New bot", icon: "plus", action: () => create("bot") },
      ]
    : [];
  const content =
    page.type === "settings" ? (
      <SettingsPage
        initialSection={page.section}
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
        draft={draft}
        changeDraft={changeDraft}
        switchHost={switchHost}
        onCancel={page.kind === "task" ? () => show("sidebar") : back}
        onCreated={(item, newChat, initial) => {
          if (page.kind === "task") changeDraft({ ...draft, text: "" });
          computer.addSample?.(item, newChat, initial);
          if (newChat) openChat(item, newChat);
          else display(item, null, "bots");
        }}
      />
    ) : (
      page.type === "task" &&
      (page.chat ? (
        <ChatHost computer={computer} task={page.task} chat={page.chat}>
          {(owner, selected) => (
            <ChatScreen
              computer={owner}
              hostId={owner.remote?.hostId ?? hostId}
              taskId={page.task.id}
              chat={selected}
              headerHeight={headerHeight}
              drafts={drafts}
              sample={sample}
            />
          )}
        </ChatHost>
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
  const home = page.type === "create" && page.kind === "task";
  const isSettings = page.type === "settings";
  return (
    <View style={common.fill}>
      <Drawer
        open={dialog === "sidebar"}
        enabled={
          !isSettings && !pending && (dialog === null || dialog === "sidebar")
        }
        show={show}
        sidebar={
          <Sidebar
            computer={computer}
            tabs={tabs}
            unresolved={unresolved}
            recover={recover}
            excluded={excluded}
            exclude={exclude}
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
              if (item.id !== task?.id) display(item, null, "bots");
              choose("bots");
              show("task");
            }}
          />
        }
      >
        <SafeAreaView
          edges={
            chat ? ["top", "left", "right"] : ["top", "left", "right", "bottom"]
          }
          style={[common.fill, { backgroundColor: colors.background }]}
        >
          <View style={common.fill}>
            {chat && task ? (
              <ChatBar
                chat={chat}
                task={task}
                measure={measureHeader}
                sidebar={() => show("sidebar")}
                badge={needs.size > 0}
                panels={showTask}
                tabs={() => {
                  Keyboard.dismiss();
                  show(dialog === "switcher" ? null : "switcher");
                }}
                edit={() => edit(chat)}
              >
                {dialog === "switcher" && (
                  <BotSwitcher
                    key={task.id}
                    computer={computer}
                    task={task}
                    chat={chat}
                    recent={opened.get(task.id) ?? []}
                    close={dismiss}
                    open={(item) => openChat(task, item)}
                    edit={() => edit(chat)}
                    create={() => create("bot")}
                  />
                )}
              </ChatBar>
            ) : (
              !isSettings && (
                <View
                  style={[
                    layout.row,
                    {
                      backgroundColor: colors.background,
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
                  {!home && !task ? (
                    <Button icon="chevron-left" label="Back" onPress={back} />
                  ) : null}
                  {home ? (
                    <>
                      <View style={common.fill} />
                      <Button
                        icon="pie-chart"
                        label="Usage"
                        onPress={() =>
                          go({ type: "settings", section: "Usage" })
                        }
                      />
                      <Button
                        icon="cpu"
                        label="Host resources"
                        onPress={() =>
                          go({ type: "settings", section: "Overview" })
                        }
                      />
                    </>
                  ) : page.type === "task" ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Open tabs"
                      onPress={() => show("tabs")}
                      style={[
                        layout.row,
                        { flex: 1, minHeight: 44, paddingLeft: 4 },
                      ]}
                    >
                      <Feather
                        name={icons[page.panel]}
                        size={16}
                        color={colors.muted}
                      />
                      <Text
                        numberOfLines={1}
                        style={[layout.title, { color: colors.text }]}
                      >
                        {title}
                      </Text>
                      <Feather
                        name="chevron-down"
                        color={colors.muted}
                        size={14}
                      />
                    </Pressable>
                  ) : (
                    <Text
                      numberOfLines={1}
                      style={[layout.title, { flex: 1, color: colors.text }]}
                    >
                      {title}
                    </Text>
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
                      icon="more-horizontal"
                      label="Show what is in this task"
                      onPress={showTask}
                    />
                  ) : page.type === "history" ? (
                    <Button
                      icon="plus"
                      label="New task"
                      onPress={() => create("task")}
                    />
                  ) : null}
                  {!home && !task && (
                    <Button
                      icon="more-horizontal"
                      label="More"
                      onPress={() => show("menu")}
                    />
                  )}
                </View>
              )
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
        </SafeAreaView>
      </Drawer>
      {visibleTask && task && (
        <TaskSheet
          closingForEdit={!!editing}
          close={dismiss}
          edit={edit}
          computer={computer}
          task={task}
          panel={panel}
          open={(item) => openChat(task, item)}
          create={create}
          last={chat ?? last}
          choose={choose}
          closeTask={() => close(task)}
          expand={() => display(task, null, panel)}
        />
      )}
      {editing && task && !visibleTask && (
        <ChatHost
          computer={computer}
          task={task}
          chat={editing}
          cancel={() => setEditing(null)}
        >
          {(owner, selected) => (
            <ChatIdentity
              computer={owner}
              task={task}
              chat={selected}
              close={() => setEditing(null)}
              onSave={(updated) => {
                computer.editSample?.(task.id, updated);
                setOpened((prev) =>
                  new Map(prev).set(
                    task.id,
                    (prev.get(task.id) ?? []).map((c) =>
                      c.id === updated.id ? updated : c,
                    ),
                  ),
                );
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
        </ChatHost>
      )}
      {dialog === "menu" && (
        <Choices
          title={task?.title ?? computer.name}
          options={menu}
          close={dismiss}
        />
      )}
      {dialog === "tabs" && task && (
        <Choices title={task.title} close={dismiss} options={tabChoices} />
      )}
    </View>
  );
}
