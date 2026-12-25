import type { SFSymbol } from "expo-symbols";
import { memo, useEffect, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  githubMentionSectionForStep,
  type MentionFlowStep,
  type MentionMenuEntry,
  ROOT_MENTION_STEP,
} from "@/lib/composer/mentions";
import { isDismissedMentionQuery } from "@/lib/composer/mentions/mention-dismissal";
import { mentionAttrsFromAttachment } from "@/lib/composer/tiptap-json-content";
import type { SlashCommand } from "@/lib/composer/types";
import { formatCompactRelativeTime } from "@/lib/relative-time";
import { useMentionPickMemoryStore } from "@/stores/composer/mention-pick-memory-store";
import { useAppearance } from "../../appearance";
import { AppText, haptic, IconButton, MenuButton, Symbol } from "../../parts";
import { Surface } from "../Chrome";
import {
  commandAllowed,
  commandNode,
  type CommandSource,
  START_ONLY,
  useCommands,
} from "./commands";
import type { Field } from "./field";
import type { MentionFilter } from "./mention-github";
import { type MentionSource, useMentionPage } from "./mentions";
import type { Trigger } from "./trigger";

const ROW = 46;

/** The `@` or `/` list over the message field, for the word being typed. */
export function WordMenu({
  field,
  mentions,
  commands,
  maxHeight,
}: {
  field: Field;
  mentions: MentionSource;
  commands: CommandSource | null;
  maxHeight: number;
}) {
  const trigger = useSyncExternalStore(field.subscribe, field.trigger);
  if (trigger === null) return null;
  if (trigger.kind === "mention")
    return (
      <Mentions
        key={trigger.start}
        field={field}
        source={mentions}
        trigger={trigger}
        maxHeight={maxHeight}
      />
    );
  return commands === null ? null : (
    <Commands
      key={trigger.start}
      field={field}
      source={commands}
      trigger={trigger}
      maxHeight={maxHeight}
    />
  );
}

function mentionNode(action: MentionMenuEntry["action"]): JsonContent | null {
  if (action.kind === "mention-user")
    return {
      type: "mention",
      attrs: { contextType: "user", id: action.userId, label: action.label },
    };
  if (action.kind === "complete")
    return {
      type: "mention",
      attrs: mentionAttrsFromAttachment(action.mention),
    };
  return null;
}

function Mentions({
  field,
  source,
  trigger,
  maxHeight,
}: {
  field: Field;
  source: MentionSource;
  trigger: Trigger;
  maxHeight: number;
}) {
  const [step, setStep] = useState<MentionFlowStep>(ROOT_MENTION_STEP);
  const page = useMentionPage(source, step, trigger.query);
  const dismissed =
    page.nothing ||
    isDismissedMentionQuery(
      trigger.query,
      githubMentionSectionForStep(step) !== null,
    );
  useEffect(() => {
    if (dismissed) field.closeMenu();
  }, [dismissed, field]);
  function pick(entry: MentionMenuEntry) {
    haptic("selection");
    const { action } = entry;
    if (action.kind === "back") return setStep(ROOT_MENTION_STEP);
    if (action.kind === "navigate") {
      if (action.clearQuery) field.clearQuery();
      return setStep(action.step);
    }
    // A row can outlive the word it was drawn for by a keystroke.
    const word = field.trigger();
    const node = mentionNode(action);
    if (node === null || word === null) return;
    useMentionPickMemoryStore
      .getState()
      .recordPick(source.remote.hostId, entry.id, Date.now());
    field.insertToken(word, node);
  }
  const rows = page.entries.filter((entry) => entry.action.kind !== "back");
  return (
    <List
      title={page.title}
      back={step.kind === "root" ? null : () => setStep(ROOT_MENTION_STEP)}
      close={() => field.closeMenu()}
      rows={rows}
      keyOf={(entry) => entry.id}
      draw={(entry) => <MentionRow entry={entry} onPick={pick} />}
      loading={page.loading}
      note={
        rows.length || page.loading ? page.error : (page.error ?? page.empty)
      }
      retry={null}
      filter={page.filter}
      maxHeight={maxHeight}
    />
  );
}

const MentionRow = memo(
  function MentionRow({
    entry,
    onPick,
  }: {
    entry: MentionMenuEntry;
    onPick: (entry: MentionMenuEntry) => void;
  }) {
    const { colors } = useAppearance();
    const detail = entry.detail || entry.description;
    const [now] = useState(Date.now);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[entry.labelPrefix, entry.label, detail]
          .filter(Boolean)
          .join(", ")}
        accessibilityState={{ disabled: entry.disabledReason !== null }}
        disabled={entry.disabledReason !== null}
        onPress={() => onPick(entry)}
        style={({ pressed }) => [
          styles.row,
          pressed && { backgroundColor: colors.fill },
          entry.disabledReason !== null && styles.off,
        ]}
      >
        <Symbol name={symbolOf(entry)} size={17} color={colors.muted} />
        <View style={styles.words}>
          <AppText kind="subhead" weight="500" numberOfLines={1}>
            {entry.labelPrefix !== null && (
              <AppText kind="subhead" tone="muted">
                {entry.labelPrefix}{" "}
              </AppText>
            )}
            {entry.label}
          </AppText>
          {!!detail && (
            <AppText kind="caption" tone="muted" numberOfLines={1}>
              {detail}
            </AppText>
          )}
        </View>
        {entry.archived && (
          <AppText kind="caption" tone="muted">
            Archived
          </AppText>
        )}
        {entry.updatedAt !== null && (
          <AppText kind="caption" tone="muted">
            {formatCompactRelativeTime(entry.updatedAt, now)}
          </AppText>
        )}
        {entry.action.kind === "navigate" && (
          <Symbol name="chevron.right" size={12} color={colors.muted} />
        )}
      </Pressable>
    );
  },
  (before, after) => before.entry === after.entry,
);

const CATEGORY_SYMBOLS: Readonly<Record<string, SFSymbol>> = {
  "provider:bots": "bubble.left.and.bubble.right",
  "provider:members": "person.2",
  "provider:artifacts": "doc.richtext",
  "provider:hosts": "desktopcomputer",
  "provider:files": "doc",
  "provider:folders": "folder",
  "provider:worktree": "arrow.triangle.branch",
  "provider:git": "arrow.triangle.branch",
  "provider:pull-requests": "arrow.triangle.pull",
  "provider:issues": "smallcircle.filled.circle",
  "provider:epic": "square.stack",
  "provider:threads": "text.bubble",
  "provider:workers": "gearshape.2",
  "provider:browser-tab": "globe",
  "provider:terminals": "terminal",
};

function symbolOf(entry: MentionMenuEntry): SFSymbol {
  const { action } = entry;
  if (action.kind === "mention-user") return "person";
  if (action.kind !== "complete")
    return CATEGORY_SYMBOLS[entry.id] ?? "arrow.triangle.branch";
  switch (action.mention.contextType) {
    case "file":
      return "doc";
    case "folder":
      return "folder";
    case "worktree":
    case "git":
      return "arrow.triangle.branch";
    case "github_pull_request":
      return "arrow.triangle.pull";
    case "github_issue":
      return "smallcircle.filled.circle";
    case "epic":
      return "square.stack";
    case "chat":
      return "bubble.left";
    case "terminal":
      return "terminal";
    case "host":
      return "desktopcomputer";
    case "browser-tab":
      return "globe";
    default:
      return "doc.richtext";
  }
}

function Commands({
  field,
  source,
  trigger,
  maxHeight,
}: {
  field: Field;
  source: CommandSource;
  trigger: Trigger;
  maxHeight: number;
}) {
  const { commands, loading, failed, retry } = useCommands(
    source,
    trigger.query,
  );
  const nothing = !loading && !failed && !commands.length;
  function pick(command: SlashCommand) {
    const word = field.trigger();
    if (word === null) return;
    haptic("selection");
    field.insertToken(word, commandNode(command, word));
  }
  return (
    <List
      title="Slash commands"
      back={null}
      close={() => field.closeMenu()}
      rows={commands}
      keyOf={(command) => command.name}
      draw={(command) => (
        <CommandRow
          command={command}
          character={trigger.character}
          allowed={commandAllowed(command, trigger)}
          onPick={pick}
        />
      )}
      loading={loading}
      note={
        failed
          ? "Couldn't load commands"
          : nothing
            ? "No matching commands"
            : null
      }
      retry={failed ? retry : null}
      filter={null}
      maxHeight={maxHeight}
    />
  );
}

const CommandRow = memo(
  function CommandRow({
    command,
    character,
    allowed,
    onPick,
  }: {
    command: SlashCommand;
    character: string;
    allowed: boolean;
    onPick: (command: SlashCommand) => void;
  }) {
    const { colors } = useAppearance();
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${command.name}, ${command.description}`}
        accessibilityHint={allowed ? undefined : START_ONLY}
        accessibilityState={{ disabled: !allowed }}
        disabled={!allowed}
        onPress={() => onPick(command)}
        style={({ pressed }) => [
          styles.row,
          pressed && { backgroundColor: colors.fill },
          !allowed && styles.off,
        ]}
      >
        <View style={styles.words}>
          <AppText kind="subhead" weight="500" numberOfLines={1}>
            {character + command.name}
            {!!command.argumentHint && (
              <AppText kind="caption" tone="muted">
                {" " + command.argumentHint}
              </AppText>
            )}
          </AppText>
          <AppText kind="caption" tone="muted" numberOfLines={1}>
            {allowed ? command.description : START_ONLY}
          </AppText>
        </View>
      </Pressable>
    );
  },
  (before, after) =>
    before.command === after.command &&
    before.allowed === after.allowed &&
    before.character === after.character,
);

function List<Row>({
  title,
  back,
  close,
  rows,
  keyOf,
  draw,
  loading,
  note,
  retry,
  filter,
  maxHeight,
}: {
  title: string;
  back: (() => void) | null;
  close: () => void;
  rows: readonly Row[];
  keyOf: (row: Row) => string;
  draw: (row: Row) => React.JSX.Element;
  loading: boolean;
  note: string | null;
  retry: (() => void) | null;
  filter: MentionFilter | null;
  maxHeight: number;
}) {
  const { colors } = useAppearance();
  return (
    <Surface style={[styles.menu, { maxHeight }]}>
      <View style={styles.head}>
        {back !== null && (
          <IconButton
            symbol="chevron.left"
            label="Back to mentions"
            size={15}
            onPress={back}
          />
        )}
        <AppText
          kind="footnote"
          tone="muted"
          weight="600"
          accessibilityRole="header"
          style={[styles.title, back === null && styles.inset]}
        >
          {title}
        </AppText>
        {loading && <ActivityIndicator size="small" color={colors.muted} />}
        {filter !== null && (
          <MenuButton items={filter.items} title="Filter">
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel={filter.active ? "Filter (active)" : "Filter"}
              style={styles.filter}
            >
              <Symbol
                name={
                  filter.active
                    ? "line.3.horizontal.decrease.circle.fill"
                    : "line.3.horizontal.decrease.circle"
                }
                size={17}
                color={filter.active ? colors.accent : colors.muted}
              />
            </View>
          </MenuButton>
        )}
        <IconButton
          symbol="xmark"
          label="Close"
          size={13}
          tone="muted"
          onPress={close}
        />
      </View>
      <FlatList
        data={rows}
        keyExtractor={keyOf}
        renderItem={({ item }) => draw(item)}
        getItemLayout={(_, index) => ({
          length: ROW,
          offset: ROW * index,
          index,
        })}
        initialNumToRender={8}
        windowSize={5}
        keyboardShouldPersistTaps="always"
        style={styles.list}
        ListFooterComponent={
          note === null ? undefined : (
            <View style={styles.note}>
              <AppText kind="footnote" tone="muted" style={styles.title}>
                {note}
              </AppText>
              {retry !== null && (
                <IconButton label="Retry" tone="accent" onPress={retry} />
              )}
            </View>
          )
        }
      />
    </Surface>
  );
}

const styles = StyleSheet.create({
  menu: { borderRadius: 22, marginBottom: 8, overflow: "hidden" },
  head: { flexDirection: "row", alignItems: "center", minHeight: 40 },
  title: { flex: 1 },
  filter: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  inset: { paddingLeft: 16 },
  list: { flexGrow: 0, flexShrink: 1 },
  row: {
    height: ROW,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
  },
  words: { flex: 1 },
  off: { opacity: 0.45 },
  note: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    minHeight: 44,
  },
});
