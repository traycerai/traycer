import { useEffect, useMemo, useState } from "react";
import { FlatList, ScrollView, StyleSheet, View } from "react-native";
import {
  BOT_CHANNELS_COPY,
  SLACK_REFUSAL_COPY,
} from "@/components/task-bots/bot-channels/bot-channels-copy";
import {
  channelIdOfScopeKey,
  handleOfInput,
  isValidEmojiInput,
  slackHandleFieldHints,
  type SlackChannelSelection,
} from "@/components/task-bots/bot-channels/slack-channel-model";
import type {
  BotChannelsForm,
  SlackChannelRow,
} from "@/components/task-bots/bot-channels/use-bot-channels-form";
import { useAppearance } from "../../../appearance";
import { useBar } from "../../../shell/bar";
import { AppText, EmptyState, haptic } from "../../../shell/controls";
import { useNavigator } from "../../../shell/navigator";
import { Group, Row, SkeletonRows } from "../../../shell/rows";
import {
  useConnectorPages,
  useConnectorView,
  type ConnectorView,
} from "./forms";
import { Field, pageProps, Problem } from "./parts";

const nothing = () => undefined;

export function slackLabel(
  form: BotChannelsForm,
  row: Pick<SlackChannelRow, "scopeKey">,
): string {
  return (
    form.options.data?.find((option) => option.key === row.scopeKey)?.label ??
    channelIdOfScopeKey(row.scopeKey)
  );
}

/** A bot's sandbox going locks every edit except removing a channel. */
function locksOf({ channels, saving, sandboxRemoved }: ConnectorView) {
  const removeLocked = !channels.canEdit || saving;
  return { removeLocked, locked: removeLocked || sandboxRemoved };
}

function rulesOf({ mention, everyMessage, emoji }: SlackChannelSelection) {
  return [
    ...(mention ? [BOT_CHANNELS_COPY.mention] : []),
    ...(everyMessage ? [BOT_CHANNELS_COPY.everyMessage] : []),
    ...(emoji ? [BOT_CHANNELS_COPY.emoji] : []),
  ].join(" · ");
}

/** The handle a bot answers to in Slack, and the channels it is in. */
export function SlackPage() {
  const pages = useConnectorPages();
  const view = useConnectorView();
  const form = view.channels;
  const { locked } = locksOf(view);
  const refusal = form.slackRefusal;
  const taken = refusal === "handle_taken";
  const hints = slackHandleFieldHints({
    text: form.handleText,
    taken,
    disabled: locked,
  });
  const empty = handleOfInput(form.handleText) === "";
  const loading = form.channelList === "pending" || form.options.isPending;
  const bound = new Set(form.rows.map((row) => row.scopeKey));
  const more = form.options.data?.some((option) => !bound.has(option.key));
  return (
    <ScrollView {...pageProps}>
      <Group title={BOT_CHANNELS_COPY.handle}>
        <Field
          label={BOT_CHANNELS_COPY.handle}
          prefix="@"
          value={form.handleText}
          editable={!locked}
          onChangeText={form.setHandleText}
        />
      </Group>
      {(taken || hints.showFormatHint) && (
        <AppText
          kind="footnote"
          tone={!taken && empty ? "muted" : "error"}
          style={styles.hint}
        >
          {taken ? SLACK_REFUSAL_COPY.handle_taken : hints.formatHint}
        </AppText>
      )}
      {refusal !== null && !taken && (
        <Problem
          line={SLACK_REFUSAL_COPY[refusal]}
          tone="error"
          action={null}
        />
      )}
      {form.channelList === "outage" && (
        <Problem
          line={BOT_CHANNELS_COPY.loadFailed}
          tone="error"
          action={{
            label: BOT_CHANNELS_COPY.retry,
            disabled: form.channelListFetching,
            onPress: form.retryChannelList,
          }}
        />
      )}
      {form.options.isError && (
        <Problem
          line={BOT_CHANNELS_COPY.loadFailed}
          tone="error"
          action={{
            label: BOT_CHANNELS_COPY.retry,
            disabled: form.options.isFetching,
            onPress: () => void form.options.refetch(),
          }}
        />
      )}
      {loading && (
        <Group>
          <SkeletonRows count={3} />
        </Group>
      )}
      {form.channelList === "ready" && (form.rows.length > 0 || more) && (
        <Group title={BOT_CHANNELS_COPY.channels}>
          {form.rows.map((row) => (
            <Row
              key={row.id}
              title={`#${slackLabel(form, row)}`}
              subtitle={rulesOf(row.selection)}
              trailing="chevron"
              onPress={() =>
                pages.push(
                  `#${slackLabel(form, row)}`,
                  <ChannelRules id={row.id} />,
                  nothing,
                )
              }
            />
          ))}
          {more && (
            <Row
              title={BOT_CHANNELS_COPY.addChannel}
              symbol="plus"
              tone="accent"
              disabled={locked}
              onPress={() =>
                pages.push(
                  BOT_CHANNELS_COPY.addChannel,
                  <AddChannel />,
                  nothing,
                )
              }
            />
          )}
        </Group>
      )}
    </ScrollView>
  );
}

/** What starts the bot in one channel. */
function ChannelRules({ id }: { id: string }) {
  const go = useNavigator();
  const view = useConnectorView();
  const form = view.channels;
  const { locked, removeLocked } = locksOf(view);
  const row = form.rows.find((item) => item.id === id);
  const gone = row === undefined;
  useEffect(() => {
    if (gone) go.back();
  }, [gone, go]);
  if (row === undefined) return null;
  const { selection } = row;
  const change = (next: Partial<SlackChannelSelection>) =>
    form.setSelection(id, { ...selection, ...next });
  return (
    <ScrollView {...pageProps}>
      <Group title="Starts on">
        <Row
          title={BOT_CHANNELS_COPY.mention}
          disabled={locked}
          toggle={{
            on: selection.mention,
            onChange: (mention) => change({ mention }),
          }}
        />
        <Row
          title={BOT_CHANNELS_COPY.everyMessage}
          disabled={locked}
          toggle={{
            on: selection.everyMessage,
            onChange: (everyMessage) => change({ everyMessage }),
          }}
        />
        <Row
          title={BOT_CHANNELS_COPY.emoji}
          disabled={locked}
          toggle={{
            on: selection.emoji,
            onChange: (emoji) => change({ emoji }),
          }}
        />
        {selection.emoji && (
          <Field
            label={BOT_CHANNELS_COPY.emoji}
            prefix={null}
            placeholder={BOT_CHANNELS_COPY.emojiPlaceholder}
            value={selection.emojiName}
            editable={!locked}
            invalid={!isValidEmojiInput(selection.emojiName)}
            onChangeText={(emojiName) => change({ emojiName })}
          />
        )}
      </Group>
      <Group>
        <Row
          title={`${BOT_CHANNELS_COPY.remove} #${slackLabel(form, row)}`}
          symbol="trash"
          tone="error"
          disabled={removeLocked}
          onPress={() => form.removeChannel(id)}
        />
      </Group>
    </ScrollView>
  );
}

/** A workspace can have thousands of channels, so only the visible are drawn. */
function AddChannel() {
  const go = useNavigator();
  const { colors } = useAppearance();
  const view = useConnectorView();
  const { rows, options, addChannel } = view.channels;
  const { locked } = locksOf(view);
  const [query, setQuery] = useState("");
  const { data } = options;
  const choices = useMemo(() => {
    const bound = new Set(rows.map((row) => row.scopeKey));
    return (data ?? []).filter((option) => !bound.has(option.key));
  }, [rows, data]);
  const shown = useMemo(() => {
    const wanted = query.trim().toLowerCase();
    return wanted === ""
      ? choices
      : choices.filter(({ label }) => label.toLowerCase().includes(wanted));
  }, [choices, query]);
  useBar({
    title: BOT_CHANNELS_COPY.addChannel,
    ...(choices.length > 8
      ? { search: { placeholder: "Search channels", onChange: setQuery } }
      : {}),
  });
  return (
    <FlatList
      {...pageProps}
      data={shown}
      keyExtractor={(option) => option.key}
      style={{ backgroundColor: colors.row }}
      ItemSeparatorComponent={() => (
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
      )}
      ListEmptyComponent={
        <EmptyState symbol="magnifyingglass" title="No channels found" />
      }
      renderItem={({ item }) => (
        <Row
          title={`#${item.label}`}
          disabled={locked}
          onPress={() => {
            haptic("tap");
            addChannel(item.key);
            go.back();
          }}
        />
      )}
    />
  );
}

const styles = StyleSheet.create({
  hint: { paddingHorizontal: 32, paddingTop: 6 },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 16 },
});
