import { FACTORY_DASHBOARD_REQUEST_NOTE_MAX } from "@traycer/protocol/host/factory-dashboard";
import { useMemo, useState, type ReactNode } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  copiedTab,
  pickedChart,
  type DashboardFormStart,
} from "@/components/factory-dashboard/dashboard-selection";
import {
  preferredRecipient,
  recipientsInBotOrder,
  taskRecipients,
  type Recipient,
} from "@/components/task-bots/recipients";
import {
  agentStatusText,
  lastChanger,
  offeredAgent,
  type AgentOfferReason,
} from "@/lib/factory-dashboard/dashboard-agent-offer";
import { type as text, useAppearance } from "../../../appearance";
import {
  AppText,
  haptic,
  IconButton,
  MenuButton,
  Symbol,
  type MenuItem,
} from "../../../parts";
import { useStage } from "../../../shell/navigator";
import { useScopeLive, useTaskScope } from "../scope";
import { BarButton } from "./bar";
import { useContinueInChat } from "./continue";
import type { ChangeSurface } from "./surface";

const NEW_BOT = "new-bot";

/**
 * Asks an agent to change the open tab, one chart of it, or to make a new
 * tab. Nothing is sent from here: the request goes to the agent's chat. Mount
 * it under the form's `opened`, whose words it starts with.
 */
export function AskPanel({
  surface,
  start,
}: {
  surface: ChangeSurface;
  start: DashboardFormStart;
}) {
  const { form } = surface;
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const agent = useChosenAgent(surface, start);
  const { pending, start: goOn } = useContinueInChat(surface);
  const [note, setNote] = useState(form.note.current);
  const adding = start.about.kind === "newTab";
  const ready = note.trim().length > 0 && !pending;
  return (
    <KeyboardStickyView offset={{ closed: 0, opened: bottom }}>
      <View
        style={[
          styles.panel,
          {
            backgroundColor: colors.sheet,
            borderTopColor: colors.border,
            paddingBottom: Math.max(bottom, 12),
          },
        ]}
      >
        <View style={styles.line}>
          <AppText kind="subhead" weight="600" accessibilityRole="header">
            {adding ? "New tab" : "Changing"}
          </AppText>
          <About surface={surface} start={start} disabled={pending} />
        </View>
        <TextInput
          accessibilityLabel={
            adding ? "What the new tab should show" : "What should change"
          }
          autoFocus
          multiline
          maxLength={FACTORY_DASHBOARD_REQUEST_NOTE_MAX}
          placeholder={
            adding ? "What should the tab show?" : "What should change?"
          }
          placeholderTextColor={colors.muted}
          value={note}
          // What is typed now would be in no request, and go with the form.
          editable={!pending}
          onChangeText={(next) => {
            form.note.current = next;
            setNote(next);
          }}
          style={[
            text.body,
            styles.field,
            { color: colors.text, backgroundColor: colors.fill },
          ]}
        />
        <View style={styles.line}>
          <Pick
            label={`Ask ${agent.chosen?.title ?? "New bot"}`}
            items={agent.items}
            disabled={pending}
          />
          {agent.status !== null && (
            <AppText kind="caption" tone="muted" style={styles.status}>
              {agent.status}
            </AppText>
          )}
        </View>
        <View style={styles.buttons}>
          <BarButton
            label="Cancel"
            look="ghost"
            pending={false}
            busy={false}
            onPress={form.cancel}
          />
          <BarButton
            label="Continue in chat"
            look="default"
            pending={pending}
            busy={!ready}
            onPress={() => void goOn(agent.chosen?.chatId ?? null)}
          />
        </View>
      </View>
    </KeyboardStickyView>
  );
}

/** What is being changed, and the way to change that. */
function About({
  surface,
  start,
  disabled,
}: {
  surface: ChangeSurface;
  start: DashboardFormStart;
  disabled: boolean;
}) {
  const { dashboard, form, open } = surface;
  const { about } = start;
  if (about.kind === "newTab") {
    const copied = copiedTab(dashboard.tabs, about.copyOf);
    const choose = (copyOf: string | null) => () => {
      haptic("selection");
      form.change({ about: { kind: "newTab", copyOf } });
    };
    return (
      <Pick
        label={`Start from: ${copied === null ? "Empty" : `Copy of ${copied.title}`}`}
        items={[
          {
            title: "Empty",
            selected: copied === null,
            onPress: choose(null),
          },
          ...dashboard.tabs.map((tab) => ({
            title: `Copy of ${tab.title}`,
            selected: tab.tabId === copied?.tabId,
            onPress: choose(tab.tabId),
          })),
        ]}
        disabled={disabled}
      />
    );
  }
  const picked = pickedChart(about, open.tab.tabId);
  if (picked === null)
    return (
      <>
        <Tag>Whole {open.tab.title} tab</Tag>
        {open.preview === null && (
          <AppText kind="caption" tone="muted" style={styles.status}>
            Tap a chart to change only that one
          </AppText>
        )}
      </>
    );
  return (
    <View style={styles.picked}>
      <Tag>{picked.title}</Tag>
      <IconButton
        symbol="xmark.circle.fill"
        label="Change the whole tab instead"
        tone="muted"
        size={16}
        disabled={disabled}
        onPress={() => form.change({ about: { kind: "tab" } })}
      />
    </View>
  );
}

function Tag({ children }: { children: ReactNode }) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.tag, { backgroundColor: colors.fill }]}>
      <AppText kind="caption" weight="600" numberOfLines={1}>
        {children}
      </AppText>
    </View>
  );
}

/** A choice of several, drawn as the one that is taken now. */
function Pick({
  label,
  items,
  disabled,
}: {
  label: string;
  items: readonly MenuItem[];
  disabled: boolean;
}) {
  const { colors } = useAppearance();
  const face = (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      style={[styles.pick, { backgroundColor: colors.fill }]}
    >
      <AppText kind="footnote" weight="600" numberOfLines={1}>
        {label}
      </AppText>
      <Symbol
        name="chevron.up.chevron.down"
        size={10}
        weight="semibold"
        color={colors.muted}
      />
    </View>
  );
  return disabled ? face : <MenuButton items={items}>{face}</MenuButton>;
}

/** Whom the request goes to: the person's pick, or the agent offered. */
function useChosenAgent(
  { dashboard, form }: ChangeSurface,
  start: DashboardFormStart,
): {
  readonly chosen: Recipient | null;
  readonly status: string | null;
  readonly items: readonly MenuItem[];
} {
  const { task } = useTaskScope();
  const live = useScopeLive();
  const { task: staged, recent } = useStage();
  const { census, sessionHostId, botOrder, activity } = live;
  const recipients = useMemo(
    () =>
      recipientsInBotOrder(
        taskRecipients({ epicId: task.id, ...census }, sessionHostId, null),
        botOrder,
      ).filter((recipient) => recipient.canReceive),
    [botOrder, census, sessionHostId, task.id],
  );
  const { notices } = dashboard;
  const chatIds = recipients.map((recipient) => recipient.chatId);
  const isWorking = (chatId: string) => activity.turn.has(chatId);
  const used = staged?.id === task.id ? recent.map((chat) => chat.id) : [];
  const lastWrittenChatId = used.at(0) ?? null;
  const offer = offeredAgent({
    chatIds,
    notices,
    isWorking,
    lastWrittenChatId,
    fallbackChatId: preferredRecipient(recipients, used)?.chatId ?? null,
  });
  const picked =
    start.agentId !== null && chatIds.includes(start.agentId)
      ? start.agentId
      : null;
  const chatId =
    start.agentId === NEW_BOT ? null : (picked ?? offer?.chatId ?? null);
  const reason =
    chatId !== null && chatId === offer?.chatId
      ? offer.reason
      : reasonOf(chatId, lastChanger(notices, chatIds), lastWrittenChatId);
  const choose = (next: string) => () => {
    haptic("selection");
    form.change({ agentId: next });
  };
  return {
    chosen: recipients.find((recipient) => recipient.chatId === chatId) ?? null,
    status: chatId === null ? null : agentStatusText(isWorking(chatId), reason),
    items: [
      ...recipients.map((recipient): MenuItem => ({
        title: `${recipient.title} · ${isWorking(recipient.chatId) ? "Working" : "Idle"}`,
        symbol:
          recipient.kind === "bot" ? "face.smiling" : "arrow.turn.down.right",
        selected: recipient.chatId === chatId,
        onPress: choose(recipient.chatId),
      })),
      {
        title: "",
        inline: true,
        children: [
          {
            title: "New bot",
            symbol: "plus",
            selected: chatId === null,
            onPress: choose(NEW_BOT),
          },
        ],
      },
    ],
  };
}

function reasonOf(
  chatId: string | null,
  lastChangeBy: string | null,
  lastWrittenChatId: string | null,
): AgentOfferReason | null {
  if (chatId === null) return null;
  if (chatId === lastChangeBy) return "lastChange";
  return chatId === lastWrittenChatId ? "lastWritten" : null;
}

const styles = StyleSheet.create({
  panel: {
    gap: 10,
    paddingTop: 12,
    paddingHorizontal: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  field: {
    minHeight: 44,
    maxHeight: 130,
    paddingHorizontal: 14,
    paddingTop: 11,
    paddingBottom: 11,
    borderRadius: 16,
    borderCurve: "continuous",
  },
  status: { flex: 1 },
  buttons: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  picked: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    marginVertical: -12,
  },
  tag: {
    flexShrink: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  pick: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 32,
    paddingHorizontal: 12,
    borderRadius: 16,
  },
});
