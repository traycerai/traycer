import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  HOST_FROZEN_WORD,
  hostSandboxStateWord,
} from "@traycer/protocol/host/host-status";
import { type ReactNode, useEffect, useMemo } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { formatStopwatch } from "@/lib/format-duration";
import {
  boxSandboxOf,
  type ChatSandboxLine,
  type ChatSandboxState,
  type ChatSandboxView,
  resolveChatSandbox,
  sandboxSendRefusal,
} from "@/lib/sandboxes/chat-sandbox-state";
import { sandboxFrozenCause } from "@/lib/sandboxes/sandbox-row-lines";
import { CANCEL, costLine } from "@/lib/sandboxes/sandbox-strings";
import type { Chat, ChatSession } from "../../../client";
import { useAppearance } from "../../appearance";
import { titleKind } from "../../chat/composer/access";
import type { ComposerMessage } from "../../chat/composer/Composer";
import { Surface } from "../../chat/Chrome";
import { useChatState } from "../../chat/segments/cards/session";
import { useElapsed } from "../../chat/segments/work/clock";
import { AppText, Chip, haptic, toast } from "../../parts";
import { useStage } from "../../shell/navigator";
import { useHosts } from "../computers/placement";
import { fileElsewhere } from "../home/files";
import { payerOf } from "./payer";
import {
  cancelWaking,
  dismissStopped,
  sleepingKey,
  type SleepingChat,
  useWaking,
  wakeChat,
  type WakingChat,
} from "./waking";

export interface RestingChat {
  /** Takes the message, starts the sandbox, then delivers it there. */
  readonly send: (message: ComposerMessage) => boolean;
  /** Starts the sandbox and leaves what is typed in the field. */
  readonly start: () => void;
  /** Why nothing can be sent now, in words for the person. */
  readonly refusal: string | null;
}

interface Asked {
  readonly taskId: string;
  readonly chat: Chat;
  readonly session: ChatSession | null;
}

const NONE: ChatSandboxState = { kind: "none" };

/**
 * The field of a chat whose sandbox is asleep or on its way. Null for every
 * other chat, which sends for itself.
 */
export function useRestingChat(asked: Asked): RestingChat | null {
  const { computer } = useStage();
  const { place, view } = useChatSandbox(asked);
  const waking = useWaking(({ running }) =>
    place === null ? undefined : running[sleepingKey(place)],
  );
  const box = boxSandboxOf(view);
  const open = waking !== undefined || box !== undefined;
  const refusal =
    waking === undefined
      ? sandboxSendRefusal(box, "none")
      : waking.holding
        ? "Your last message is still waiting for the sandbox."
        : null;
  return useMemo(
    () =>
      place === null || !open
        ? null
        : {
            refusal,
            send(message) {
              const elsewhere = fileElsewhere(message.typed);
              if (elsewhere !== null) {
                toast({
                  message: `${elsewhere} isn’t on this phone. Start the sandbox first, then attach it again.`,
                  tone: "error",
                });
                return false;
              }
              return wakeChat(computer, place, message);
            },
            start: () => void wakeChat(computer, place, null),
          },
    [computer, place, open, refusal],
  );
}

/**
 * What the chat's sandbox is doing: asleep and what waking it costs, starting
 * with Cancel, or why the last start ended. Draws nothing for other chats.
 */
export function RestingLine(asked: Asked): ReactNode {
  const { computer } = useStage();
  const { place, view } = useChatSandbox(asked);
  const { taskId, chat } = asked;
  const key = sleepingKey({ taskId, chatId: chat.id });
  const waking = useWaking(({ running }) => running[key]);
  const stopped = useWaking((state) => state.stopped[key]);
  useShown(key);
  if (waking !== undefined)
    return (
      <Starting
        waking={waking}
        cancel={() => cancelWaking({ taskId, chatId: chat.id })}
      />
    );
  const { line } = view;
  if (line === null && stopped === undefined) return null;
  const wakes = place !== null && view.composer.kind === "wake";
  return (
    <Surface style={styles.line}>
      {stopped !== undefined && (
        <AppText kind="footnote" tone="notice" accessibilityRole="alert">
          {stopped.reason}
        </AppText>
      )}
      {line !== null && (
        <AppText kind="footnote" tone="muted">
          {lineText(line, wakes)}
        </AppText>
      )}
      {wakes && (
        <View style={styles.actions}>
          <Chip
            label={
              view.composer.sandbox.sandbox.state === "stopped"
                ? "Start"
                : "Resume"
            }
            symbol="play.fill"
            onPress={() => {
              haptic("tap");
              wakeChat(computer, place, null);
            }}
          />
        </View>
      )}
    </Surface>
  );
}

function Starting({
  waking,
  cancel,
}: {
  waking: WakingChat;
  cancel: () => void;
}) {
  const { colors } = useAppearance();
  const seconds = useElapsed(waking.startedAt, 0, null);
  return (
    <Surface style={[styles.line, styles.step]}>
      <ActivityIndicator size="small" color={colors.muted} />
      <AppText
        kind="footnote"
        tone="muted"
        accessibilityLabel={waking.label}
        style={styles.words}
      >
        {`${waking.label} · ${formatStopwatch(seconds)}`}
      </AppText>
      {!waking.sending && (
        <Chip
          label={CANCEL}
          onPress={() => {
            haptic("tap");
            cancel();
          }}
        />
      )}
    </Surface>
  );
}

function lineText(line: ChatSandboxLine, wakes: boolean): string {
  const { state, text } = line;
  if (state.kind !== "resting" || state.configuration === null) return text;
  const { sandbox, configuration } = state;
  if (sandbox.frozen)
    return [
      `${hostSandboxStateWord(sandbox.state)} · ${HOST_FROZEN_WORD}`,
      sandboxFrozenCause(
        configuration.kind === "personal"
          ? configuration
          : { ...configuration, environmentId: sandbox.environmentId },
      ),
    ].join("\n");
  const price = sandbox.priceMcPerHour;
  return [
    text,
    ...(wakes
      ? [
          sandbox.state === "stopped"
            ? "starts from a cold boot when you send"
            : "resumes when you send",
        ]
      : []),
    ...(price === null
      ? []
      : [costLine(price.awakeMc, price.offer ?? null, configuration)]),
  ].join(" · ");
}

function useChatSandbox({ taskId, chat, session }: Asked): {
  readonly place: SleepingChat | null;
  readonly view: ChatSandboxView;
} {
  const { computer } = useStage();
  const { hosts, viewerId } = useHosts(computer);
  const hostId = chat.remoteHostId ?? null;
  const host =
    hostId === null
      ? null
      : (hosts.find((option) => option.hostId === hostId) ?? null);
  // An owner not read yet stays the viewer, as in the reference.
  const mine = useChatState(
    session,
    ({ access }) => access === null || access.ownerUserId === viewerId,
    true,
  );
  const reachable = session !== null && session.servingHostId !== POOL_HOST_ID;
  const kind = titleKind(chat);
  return useMemo(() => {
    const state = host === null ? NONE : stateOf(host, reachable);
    return {
      place:
        host?.sandbox?.summary == null
          ? null
          : {
              taskId,
              chatId: chat.id,
              kind,
              hostId: host.hostId,
              name: host.sandbox.summary.displayName,
            },
      view: resolveChatSandbox(state, {
        reachable,
        ownedByViewer: mine,
        environmentOwned: host?.sandbox?.ownerKind === "team",
        startAsked: false,
      }),
    };
  }, [host, reachable, mine, taskId, chat.id, kind]);
}

function stateOf(host: HostScopeOption, reachable: boolean): ChatSandboxState {
  const facts = host.sandbox;
  if (facts === null || facts.summary === null) return NONE;
  const state = facts.state ?? facts.summary.state;
  const sandbox = { ...facts.summary, state, frozen: facts.frozen };
  const configuration = payerOf(host);
  if (sandbox.frozen) return { kind: "resting", sandbox, configuration };
  switch (state) {
    case "suspended":
    case "stopped":
      return { kind: "resting", sandbox, configuration };
    case "awake":
      return reachable
        ? NONE
        : { kind: "unreachable", sandbox, lastSeenAt: null };
    case "failed":
      return { kind: "failed", sandbox };
    case "released":
      return { kind: "released", sandbox };
    default:
      return { kind: "moving", sandbox, state, configuration };
  }
}

const shown = new Map<string, number>();

/** The chat whose line the person can see now, so nothing says it twice. */
function useShown(key: string) {
  useEffect(() => {
    shown.set(key, (shown.get(key) ?? 0) + 1);
    return () => {
      const left = (shown.get(key) ?? 1) - 1;
      if (left > 0) return void shown.set(key, left);
      shown.delete(key);
      dismissStopped(key);
    };
  }, [key]);
}

export function isLineShown(key: string): boolean {
  return shown.has(key);
}

const styles = StyleSheet.create({
  line: {
    borderRadius: 19,
    marginBottom: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
  },
  step: { flexDirection: "row", alignItems: "center" },
  words: { flex: 1, fontVariant: ["tabular-nums"] },
  actions: { flexDirection: "row" },
});
