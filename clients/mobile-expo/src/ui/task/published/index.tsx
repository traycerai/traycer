import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  publishedChatLockReason,
  replicaChatLockReason,
} from "@/components/epic-canvas/renderers/published-chat-lock-reason";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { isUnlabelledCloudChat } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { cloudChatBelongsToViewer } from "@/lib/chats/cloud-chat-view-ownership";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import { displayTitle } from "@/lib/display-title";
import type { ComputerClient } from "../../../client";
import { useReadable } from "../../../live/directory/use-readable";
import { common, useAppearance } from "../../appearance";
import {
  TranscriptList,
  type TranscriptHandle,
} from "../../chat/TranscriptList";
import { PublishedChatProvider } from "../../chat/segments/context";
import { TranscriptScope } from "../../chat/TranscriptScope";
import { useBar } from "../../shell/bar";
import { AppText, Chip, EmptyState, Symbol } from "../../shell/controls";
import {
  useNavigator,
  type Navigator,
  type TaskRef,
} from "../../shell/navigator";
import { toast } from "../../shell/toast";
import { usePlaces, useTaskLive, type Places } from "../live";
import { publishedCopy, type CopyState } from "./copy";
import { useNames, type NameOf } from "./names";
import { kindOf, liveChat, onTeamComputer, opensLive } from "./where";

/**
 * Opens a chat of the task that only Traycer cloud lists: on its computer when
 * that is a team's and can be reached, else as the last copy its owner
 * published, read-only.
 */
export function openShared(
  navigator: Navigator,
  computer: ComputerClient,
  task: TaskRef,
  chat: CloudChatSummaryV14,
  places: Places,
): void {
  if (opensLive(chat, places)) {
    navigator.openChat(task, liveChat(chat), null);
    return;
  }
  navigator.pushRoot({
    title: displayTitle(chat.title ?? "", kindOf(chat)),
    render: () => <Published computer={computer} task={task} opened={chat} />,
  });
}

const ignore = () => undefined;
const refuse = () => false;

function Published({
  computer,
  task,
  opened,
}: {
  computer: ComputerClient;
  task: TaskRef;
  opened: CloudChatSummaryV14;
}) {
  const go = useNavigator();
  const { colors, dark } = useAppearance();
  const { live } = useTaskLive(computer, task.id);
  const places = usePlaces(computer);
  const nameOf = useNames(computer, task.id, !onTeamComputer(opened));
  const chat = useMemo(() => {
    const key = cloudChatRowKey(opened.identity);
    return (
      live.cloudChats.find((item) => cloudChatRowKey(item.identity) === key) ??
      opened
    );
  }, [live.cloudChats, opened]);
  const kind = kindOf(chat);
  const [copy] = useState(() => publishedCopy(computer, opened, kind));
  const state = useReadable(copy);
  const { headSha256 } = chat;
  useEffect(() => copy.follow(headSha256), [copy, headSha256]);

  const title = displayTitle(chat.title ?? "", kind);
  useBar({ title });
  const shown = useMemo(() => {
    const { remoteHostId: _, ...own } = liveChat(chat);
    return own;
  }, [chat]);

  const latest = useRef({ live, places });
  useEffect(() => {
    latest.current = { live, places };
  });
  const openChat = useMemo(
    () => (chatId: string) => {
      const { live: now, places: known } = latest.current;
      const shared = now.rows.some(({ id }) => id === chatId)
        ? undefined
        : now.cloudChats.find(({ identity }) => identity.chatId === chatId);
      if (shared === undefined) go.openChatId(task, chatId, null);
      else openShared(go, computer, task, shared, known);
    },
    [computer, go, task],
  );
  const list = useRef<TranscriptHandle>(null);

  if (state.kind === "missing")
    return (
      <View style={[common.fill, { backgroundColor: colors.background }]}>
        <EmptyState
          symbol="lock.doc"
          title={state.title}
          detail={state.detail ?? undefined}
          action={
            state.mayRetry
              ? { label: "Try again", onPress: copy.retry }
              : undefined
          }
        />
      </View>
    );
  return (
    <View
      style={[
        common.fill,
        { backgroundColor: dark ? colors.background : colors.card },
      ]}
    >
      <PublishedChatProvider value={opened.identity}>
        <TranscriptScope
          computer={computer}
          taskId={task.id}
          chat={shown}
          thread={state.kind === "ready" ? state.thread : null}
          focused
          canAct={false}
          working={false}
          openChat={openChat}
          openFile={() =>
            toast({ message: "This file is on another computer." })
          }
          onSendStep={refuse}
          onReply={ignore}
          onEdit={null}
          onDetailed={null}
        >
          <View style={common.fill}>
            <TranscriptList
              handle={list}
              topInset={6}
              bottomInset={0}
              onNearEnd={ignore}
              onUnseen={ignore}
              onScrollBegin={ignore}
            />
          </View>
        </TranscriptScope>
      </PublishedChatProvider>
      {state.kind === "ready" && (
        <Footer
          text={reasonOf(state, {
            chat,
            kind,
            nameOf,
            places,
            viewerId: computer.remote?.userId ?? null,
          })}
          open={
            opensLive(chat, places)
              ? () => go.openChat(task, liveChat(chat), null)
              : null
          }
        />
      )}
    </View>
  );
}

function reasonOf(
  { facts, refresh }: Extract<CopyState, { kind: "ready" }>,
  {
    chat,
    kind,
    nameOf,
    places,
    viewerId,
  }: {
    readonly chat: CloudChatSummaryV14;
    readonly kind: ChatTitleKind;
    readonly nameOf: NameOf;
    readonly places: Places;
    readonly viewerId: string | null;
  },
): string {
  const place = places.get(chat.ownerHostId);
  const owner = {
    ownerIsReachable: place !== undefined && place.away === null,
    ownerRefusesStore: false,
    ownerIsThisHost: false,
    ownedByViewer: cloudChatBelongsToViewer(chat, viewerId),
    environmentOwned: onTeamComputer(chat),
    ownerName: nameOf(chat.creatorUserId ?? chat.identity.ownerUserId),
    ownerLabel: place?.name ?? "the host",
    unlabelled: isUnlabelledCloudChat(chat),
    ownerReportsCurrent: false,
    unreadableCount: facts.unreadableCount,
    chatKind: kind,
  };
  return facts.source === "replica"
    ? replicaChatLockReason(owner)
    : publishedChatLockReason({
        ...owner,
        fidelityNotice: facts.fidelityNotice,
        publishedAt: facts.publishedAt,
        refresh,
      });
}

/** Where the message field would be: why there is none. */
function Footer({ text, open }: { text: string; open: (() => void) | null }) {
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.footer,
        { borderColor: colors.border, paddingBottom: Math.max(12, bottom) },
      ]}
    >
      <Symbol name="lock" size={13} color={colors.muted} />
      <AppText
        kind="footnote"
        tone="muted"
        accessibilityLiveRegion="polite"
        style={styles.reason}
      >
        {text}
      </AppText>
      {open !== null && <Chip label="Open live" onPress={open} />}
    </View>
  );
}

const styles = StyleSheet.create({
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingTop: 10,
    paddingHorizontal: 18,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  reason: { flex: 1 },
});
