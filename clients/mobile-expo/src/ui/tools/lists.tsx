import { useEffect, useState } from "react";
import {
  Clipboard,
  FlatList,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { Chat, ComputerClient } from "../../client";
import { common, useAppearance, Action } from "../appearance";
import { Markdown } from "../chat/Markdown";
import { ChatScreen } from "../ChatScreen";
import { Drafts } from "../drafts";
import { Choices } from "../parts";
import { Bar, Detail, Note, Read, Row, Tool } from "../resources/controls";
import type { ListProps } from "./screens";
import { SampleTerminal } from "./SampleTerminal";
import { sampleText } from "./sample";
import { skillSummary, skillText, type Skill } from "./skills";
import { terminalOutput, type Terminal } from "./terminals";

function Output({ text }: { text: string }) {
  const { colors } = useAppearance();
  return (
    <ScrollView style={common.fill} contentContainerStyle={{ padding: 12 }}>
      <Text selectable style={[styles.mono, { color: colors.text }]}>
        {text}
      </Text>
    </ScrollView>
  );
}

export function TerminalList({
  computer,
  epicId,
  initial,
  refresh,
}: ListProps<Terminal[]>) {
  const { colors } = useAppearance();
  const { remote } = computer;
  const [rows, setRows] = useState(initial);
  const [selected, select] = useState<Terminal | null>(null);
  const [menu, actions] = useState<Terminal | null>(null);
  const [renaming, rename] = useState<Terminal | null>(null);
  const [name, setName] = useState("");
  const [adding, add] = useState(false);
  function create(cwd: string) {
    const terminal: Terminal = {
      id: globalThis.crypto.randomUUID(),
      hostId: "sample",
      title: cwd === "~" ? computer.name : "storefront · New Terminal",
      cwd,
      status: "running",
      grid: { cols: 80, rows: 24 },
    };
    setRows([...rows, terminal]);
    select(terminal);
  }
  if (renaming && remote === null)
    return (
      <Detail title="Rename terminal" back={() => rename(null)}>
        <TextInput
          accessibilityLabel="Terminal name"
          value={name}
          onChangeText={setName}
          autoFocus
          selectTextOnFocus
          style={{
            margin: 14,
            padding: 12,
            color: colors.text,
            borderRadius: 10,
            backgroundColor: colors.sent,
          }}
        />
        {!!name.trim() && (
          <Action
            label="Rename"
            onPress={() => {
              setRows(
                rows.map((row) =>
                  row.id === renaming.id ? { ...row, title: name.trim() } : row,
                ),
              );
              rename(null);
            }}
          />
        )}
      </Detail>
    );
  if (selected)
    return (
      <Detail title={selected.title} back={() => select(null)}>
        {!!selected.cwd && <Note>{selected.cwd}</Note>}
        {remote === null ? (
          <SampleTerminal terminal={selected} />
        ) : selected.status !== "running" ? (
          <Note>
            {selected.status === "dormant"
              ? "Terminal asleep"
              : "Runtime status unavailable"}
          </Note>
        ) : (
          <Read
            remote={remote}
            load={async (source) => {
              if (!source) throw new Error("Disconnected");
              return terminalOutput({ remote: source, epicId }, selected);
            }}
          >
            {(text, reload) => (
              <>
                <Output text={text} />
                <Action label="Refresh" onPress={reload} />
              </>
            )}
          </Read>
        )}
      </Detail>
    );
  return (
    <>
      <ScrollView>
        {remote === null ? (
          <Row icon="plus" label="New terminal" onPress={() => add(true)} />
        ) : (
          <Bar>
            <View style={common.fill} />
            <Tool
              icon="refresh-cw"
              label="Refresh terminals"
              onPress={refresh}
            />
          </Bar>
        )}
        {rows.length === 0 && <Note>No terminals yet.</Note>}
        {rows.map((row) => {
          const local = row.hostId === (remote?.hostId ?? "sample");
          const detail = !local
            ? "Other computer · Not connected"
            : row.status === "unknown"
              ? "Runtime status unavailable"
              : undefined;
          return (
            <View
              style={styles.line}
              key={JSON.stringify([row.hostId, row.id])}
            >
              <View style={common.fill}>
                <Row
                  icon="terminal"
                  label={row.title}
                  description={detail}
                  onPress={local ? () => select(row) : undefined}
                />
              </View>
              <Tool
                icon="more-horizontal"
                label={"Actions for " + row.title}
                onPress={() => actions(row)}
              />
            </View>
          );
        })}
      </ScrollView>
      {adding && remote === null && (
        <Choices
          title="New terminal"
          close={() => add(false)}
          options={[
            {
              title: "storefront",
              icon: "folder",
              action: () => create("~/storefront"),
            },
            {
              title: "Home directory",
              icon: "home",
              action: () => create("~"),
            },
          ]}
        />
      )}
      {menu && (
        <Choices
          title={menu.title}
          close={() => actions(null)}
          options={
            remote === null
              ? [
                  {
                    title: "Rename",
                    icon: "edit-2",
                    action: () => {
                      setName(menu.title);
                      rename(menu);
                    },
                  },
                  {
                    title: "Copy ID",
                    icon: "copy",
                    action: () => Clipboard.setString(menu.id),
                  },
                  {
                    title: "Close terminal",
                    icon: "x",
                    action: () =>
                      setRows(rows.filter((row) => row.id !== menu.id)),
                  },
                ]
              : [
                  {
                    title: "Copy ID",
                    icon: "copy",
                    action: () => Clipboard.setString(menu.id),
                  },
                ]
          }
        />
      )}
    </>
  );
}

function SkillRow({
  computer,
  epicId,
  item,
  select,
}: {
  computer: ComputerClient;
  epicId: string;
  item: Skill;
  select: () => void;
}) {
  const { remote } = computer;
  const [summary, setSummary] = useState(() =>
    remote ? { title: "", description: "" } : skillSummary(sampleText[item.id]),
  );
  useEffect(() => {
    if (remote === null) {
      return;
    }
    const lifetime = new AbortController();
    const cancel = () => lifetime.abort();
    if (remote.signal.aborted) return;
    remote.signal.addEventListener("abort", cancel);
    void skillText(
      { remote: { ...remote, signal: lifetime.signal }, epicId },
      item,
    ).then(
      (text) => {
        if (!lifetime.signal.aborted) {
          const { title, description } = skillSummary(text);
          setSummary({ title, description });
        }
      },
      () => {
        /* The folder name still identifies an unavailable file. */
      },
    );
    return () => {
      remote.signal.removeEventListener("abort", cancel);
      cancel();
    };
  }, [remote, item, epicId]);
  return (
    <Row
      icon="book-open"
      label={summary.title || item.name}
      description={summary.description}
      onPress={select}
    />
  );
}

export function SkillList({
  computer,
  epicId,
  initial,
  refresh,
}: ListProps<Skill[]>) {
  const { remote } = computer;
  const { colors } = useAppearance();
  const [selected, select] = useState<Skill | null>(null);
  const [bot, setBot] = useState<Chat | null>(null);
  const [asking, ask] = useState(false);
  const [drafts] = useState(() => new Drafts());
  const hostId = remote?.hostId ?? "sample";
  useEffect(() => {
    let mounted = true;
    void computer.chats(epicId).then(
      (chats) => {
        if (mounted)
          setBot(
            chats
              .filter(
                (chat) =>
                  chat.kind === "bot" && !chat.archived && !chat.remoteHostId,
              )
              .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))[0] ??
              null,
          );
      },
      () => {
        if (mounted) setBot(null);
      },
    );
    return () => {
      mounted = false;
    };
  }, [computer, epicId]);
  if (asking && bot)
    return (
      <Detail title={bot.title} back={() => ask(false)}>
        <ChatScreen
          computer={computer}
          taskId={epicId}
          chat={bot}
          drafts={drafts}
          hostId={hostId}
          sample={remote === null}
        />
      </Detail>
    );
  if (selected)
    return (
      <Detail title={selected.name + "/SKILL.md"} back={() => select(null)}>
        <Read
          remote={remote}
          load={async (source) =>
            source === null
              ? sampleText[selected.id]
              : skillText({ remote: source, epicId }, selected)
          }
        >
          {(text) => {
            const { body, description } = skillSummary(text);
            return (
              <ScrollView contentContainerStyle={{ padding: 16 }}>
                {!!description && (
                  <Text
                    selectable
                    style={{
                      color: colors.muted,
                      marginBottom: 12,
                      fontSize: 14,
                    }}
                  >
                    {description}
                  </Text>
                )}
                <Markdown text={body || text} />
              </ScrollView>
            );
          }}
        </Read>
      </Detail>
    );
  return (
    <>
      <Bar>
        <Text
          accessibilityRole="header"
          style={[
            common.fill,
            {
              color: colors.text,
              fontSize: 14,
              fontWeight: "600",
              paddingLeft: 12,
            },
          ]}
        >
          Skills {initial.length}
        </Text>
        {remote !== null && (
          <Tool icon="refresh-cw" label="Refresh skills" onPress={refresh} />
        )}
        {bot && (
          <Tool
            icon="plus"
            label="Ask a bot to add a skill"
            onPress={() => {
              const key = JSON.stringify([hostId, epicId, bot.id]);
              if (!drafts.read(key).text)
                drafts.edit(key, "Add a skill to this task: ");
              ask(true);
            }}
          />
        )}
      </Bar>
      <FlatList
        data={initial}
        keyExtractor={(item) => item.id}
        initialNumToRender={8}
        ListEmptyComponent={<Note>No skills yet.</Note>}
        renderItem={({ item }) => (
          <SkillRow
            computer={computer}
            epicId={epicId}
            item={item}
            select={() => select(item)}
          />
        )}
      />
    </>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center" },
  mono: {
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    fontSize: 13,
    lineHeight: 19,
  },
});
