import { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  KIND_NOUN,
  kindsText,
  openRequestsHeadline,
} from "@/components/chat/open-requests-text";
import { questionReplyText } from "@/components/chat/segments/request-question-values";
import { mentionRootsFromWorktreeBinding } from "@/hooks/composer/use-workspace-mention-roots";
import { AppText, Group, IconButton, Row, Symbol } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { Surface } from "../../Chrome";
import { closedFieldKey, titleKind } from "../../composer/access";
import {
  TranscriptProvider,
  useCarryTranscript,
  useChatName,
  useLiveTranscript,
  useTranscript,
  useTranscriptState,
} from "../context";
import { KeepClear } from "./clearance";
import { useCardColors } from "./kit";
import { PermissionCard } from "./PermissionCard";
import {
  type OpenRequest,
  requestSubject,
  requestTitle,
  useOpenRequests,
} from "./requests";
import { useChatState, useSession } from "./session";

type WorkerRequest = NonNullable<OpenRequest["child"]>;

/** How much waits on the person here, over the message field. */
export function NeedsYou() {
  const { chat, computer } = useTranscript();
  const hostId = computer.remote?.hostId ?? "";
  const kind = titleKind(chat);
  const answerable = useChatState(
    useSession(),
    (state) => closedFieldKey(state, hostId, kind) === "",
    false,
  );
  return answerable ? <Chip /> : null;
}

function Chip() {
  const colors = useCardColors();
  const navigator = useNavigator();
  const carry = useCarryTranscript();
  const { goTo } = useTranscript();
  const requests = useOpenRequests();
  const count = requests.length;
  const only = count === 1 && requests[0].child === null ? requests[0] : null;
  const words = openRequestsHeadline(count);
  useEffect(() => {
    if (count > 0) AccessibilityInfo.announceForAccessibility(words);
  }, [count, words]);
  if (count === 0) return null;
  return (
    <KeepClear style={styles.place}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${words}: ${kindsText(requests)}`}
        hitSlop={6}
        onPress={() => {
          if (only !== null)
            goTo({ kind: "block", blockId: only.request.blockId });
          else
            navigator.present({
              title: "Open requests",
              detents: "half",
              render: () => carry(<OpenRequests />),
            });
        }}
        style={({ pressed }) => pressed && styles.dim}
      >
        <Surface style={styles.chip} interactive>
          <View style={[styles.dot, { backgroundColor: colors.notice }]} />
          <AppText kind="footnote" weight="600">
            {words}
          </AppText>
        </Surface>
      </Pressable>
    </KeepClear>
  );
}

function OpenRequests() {
  const { bottom } = useSafeAreaInsets();
  const navigator = useNavigator();
  const { chat, goTo, reply } = useTranscript();
  const { canAct, focused } = useTranscriptState();
  const canReply = canAct && focused && chat.kind !== "worker";
  const ownBot = useChatName(chat.threadOf ?? chat.id);
  const botName = ownBot ?? "Bot";
  const binding = useChatState(
    useSession(),
    (state) => state.worktreeBinding,
    null,
  );
  const roots = mentionRootsFromWorktreeBinding(binding);
  const requests = useOpenRequests();
  const own = requests.filter(({ child }) => child === null);
  const none = requests.length === 0;
  const listed = useRef(false);
  useEffect(() => {
    if (!none) listed.current = true;
    else if (listed.current) navigator.back();
  }, [navigator, none]);
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[styles.sheet, { paddingBottom: bottom + 16 }]}
    >
      {own.length === 0 ? null : (
        <Group>
          {own.map(({ request }) => (
            <View key={request.id} style={styles.own}>
              <View style={styles.title}>
                <Row
                  title={requestTitle(request, roots)}
                  subtitle={KIND_NOUN[request.kind].label}
                  trailing={
                    request.kind === "input" && canReply ? null : "chevron"
                  }
                  onPress={() => {
                    navigator.back();
                    goTo({ kind: "block", blockId: request.blockId });
                  }}
                />
              </View>
              {request.kind === "input" && canReply ? (
                <IconButton
                  symbol="arrowshape.turn.up.left"
                  label={`Reply to ${requestTitle(request, roots)}`}
                  onPress={() => {
                    navigator.back();
                    reply({
                      author: botName,
                      text: questionReplyText(request.payload),
                      messageId: null,
                      blockId: request.blockId,
                      mine: false,
                    });
                  }}
                />
              ) : null}
            </View>
          ))}
        </Group>
      )}
      {requests.map(({ child }) =>
        child === null ? null : (
          <WorkerRow key={child.request.id} asked={child} />
        ),
      )}
    </ScrollView>
  );
}

/** A worker's permission. Its card opens here, as this chat has no row of it. */
function WorkerRow({ asked }: { asked: WorkerRequest }) {
  const colors = useCardColors();
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.worker}>
      <Group>
        <Row
          title={requestTitle(asked.request, [])}
          subtitle={`${KIND_NOUN.permission.label} · ${asked.chat.name}`}
          trailing={
            <Symbol
              name={open ? "chevron.up" : "chevron.down"}
              size={13}
              weight="semibold"
              color={colors.muted}
            />
          }
          onPress={() => setOpen(!open)}
        />
      </Group>
      {open ? <WorkerCard asked={asked} /> : null}
    </View>
  );
}

/** Answered through the worker's own session, on the worker's computer. */
function WorkerCard({ asked }: { asked: WorkerRequest }) {
  const navigator = useNavigator();
  const services = useTranscript();
  const state = useTranscriptState();
  const { names } = useLiveTranscript().get();
  const { chat, computer, request, thread } = asked;
  const own = useMemo(
    () => ({
      ...services,
      computer,
      chat: { id: chat.id, title: chat.name, kind: "worker" as const },
      thread: () => thread,
    }),
    [chat.id, chat.name, computer, services, thread],
  );
  return (
    <TranscriptProvider services={own} state={state} names={names}>
      <PermissionCard
        subject={requestSubject(request)}
        stamp={{
          requestId: request.id,
          input: null,
          secret: null,
          settlement: null,
        }}
        worker={{
          name: chat.name,
          open: () => {
            navigator.back();
            services.openChat(chat.id);
          },
        }}
      />
    </TranscriptProvider>
  );
}

const styles = StyleSheet.create({
  place: { alignSelf: "flex-end" },
  dim: { opacity: 0.6 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minHeight: 32,
    paddingHorizontal: 12,
    borderRadius: 16,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  sheet: { padding: 16, gap: 12 },
  worker: { gap: 8 },
  own: { flexDirection: "row", alignItems: "center" },
  title: { flex: 1 },
});
