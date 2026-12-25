import { type ReactNode, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { SFSymbol } from "expo-symbols";
import type { ChatManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import { formatClockDuration } from "@/lib/format-duration";
import { managedCommandTitle } from "@/lib/managed-commands/managed-command-copy";
import { formatWaitTime } from "@/lib/relative-time";
import { useAppearance } from "../../../appearance";
import {
  AppText,
  Chip,
  haptic,
  IconButton,
  Symbol,
  toast,
} from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { ChatPortForwards } from "../../../tools/ports";
import { ShellOutput } from "../../../tools/terminal";
import { closedFieldKey, mayAct } from "../access";
import { useChatState, useSession } from "../../segments/cards/session";
import { useTranscript } from "../../segments/context";
import { useElapsed } from "../../segments/work/clock";
import {
  deliverHeld,
  KINDS,
  mayStop,
  rowsOf,
  sessionStopText,
  sessionToStop,
  stopRefusal,
  stopShells,
  titleOf,
  type TreeRow,
} from "./background";
import { turnRuns } from "./changes";
import type { Background, WorkPlace } from "./data";

/** What runs, waits or is held behind the chat. */
export function BackgroundList({
  place,
  background,
}: {
  place: WorkPlace;
  background: Background;
}) {
  const { chat, computer, hostId, noun, taskId } = place;
  const { commands, forwards, held, items, tree } = background;
  const navigator = useNavigator();
  const { goTo } = useTranscript();
  const session = useSession();
  const canAct = useChatState(session, mayAct, false);
  // A shell is stopped by its own computer, so a chat that reconnects can
  // still stop one. A reader can't.
  const reads = useChatState(
    session,
    (state) => closedFieldKey(state, hostId, "chat") !== "",
    true,
  );
  const running = useChatState(session, turnRuns, false);
  const stops = useChatState(
    session,
    (state) => state.pendingBackgroundStops,
    null,
  );
  const stoppingAll = useChatState(
    session,
    (state) =>
      state.pendingBackgroundStopAll !== null ||
      state.pendingBackgroundSessionStop !== null,
    false,
  );
  const [busy, setBusy] = useState(false);
  const during = (work: Promise<void>) => {
    setBusy(true);
    void work.finally(() => setBusy(false));
  };

  const heldIds = new Set(held.map(({ commandId }) => commandId));
  const stoppable = commands.filter(mayStop);
  const provider = sessionToStop(items);
  const jobs = items.some(({ kind }) => kind === "cron");
  const others = items.some(({ kind }) => kind !== "cron");
  const stopAll = () => {
    haptic("warning");
    const stopOthers = () => {
      if (!reads && stoppable.length > 0)
        during(stopShells(computer, hostId, taskId, stoppable));
    };
    if (provider !== null && canAct) {
      Alert.alert(
        `Stop the ${provider} session?`,
        sessionStopText(provider, background, running),
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Stop session",
            style: "destructive",
            onPress() {
              if (session?.store.getState().stopBackgroundSession() == null)
                toast({ message: "Couldn’t stop. Try again.", tone: "error" });
              else stopOthers();
            },
          },
        ],
      );
      return;
    }
    if (others && canAct) session?.store.getState().stopAllBackgroundItems();
    stopOthers();
  };
  const openShell = (commandId: string, shellHostId: string | null) =>
    navigator.push({
      title: "Shell output",
      render: () => (
        <ShellOutput
          taskId={taskId}
          chatId={chat.id}
          commandId={commandId}
          hostId={shellHostId}
        />
      ),
    });
  const canStopAll = (others && canAct) || (!reads && stoppable.length > 0);
  return (
    <ScrollView contentContainerStyle={styles.list}>
      {((held.length > 0 && !reads) || canStopAll) && (
        <View style={styles.actions}>
          {held.length > 0 && !reads && session !== null && (
            <Chip
              label={held.length === 1 ? "Deliver" : `Deliver ${held.length}`}
              symbol="tray.and.arrow.down"
              onPress={() => {
                if (!busy) during(deliverHeld(computer, session));
              }}
            />
          )}
          {canStopAll && (
            <Chip
              label={
                jobs && provider === null ? "Stop other items" : "Stop all"
              }
              symbol="stop.fill"
              onPress={() => {
                if (!busy && !stoppingAll) stopAll();
              }}
            />
          )}
        </View>
      )}
      {held.map(({ commandId, description }) => {
        const command = commands.find(({ id }) => id === commandId) ?? null;
        return (
          <Item
            key={`held:${commandId}`}
            symbol="pause.circle"
            title={description}
            detail={`Held until the ${noun} next wakes`}
            depth={0}
            onPress={() => openShell(commandId, command?.hostId ?? null)}
            stop={
              command === null || reads || !mayStop(command)
                ? null
                : {
                    label: "Stop",
                    busy,
                    press: () =>
                      during(stopShells(computer, hostId, taskId, [command])),
                  }
            }
          />
        );
      })}
      {commands
        .filter(({ id }) => !heldIds.has(id))
        .map((command) => (
          <Item
            key={command.id}
            symbol={command.monitoring ? "eye" : "terminal"}
            title={managedCommandTitle(command)}
            detail={<ShellState command={command} />}
            depth={0}
            onPress={
              command.starting === true
                ? null
                : () => openShell(command.id, command.hostId ?? null)
            }
            stop={
              reads || !mayStop(command)
                ? null
                : {
                    label: "Stop",
                    busy,
                    press: () =>
                      during(stopShells(computer, hostId, taskId, [command])),
                  }
            }
          />
        ))}
      {forwards.length > 0 && computer.remote !== null && (
        <ChatPortForwards
          computer={computer}
          remote={computer.remote}
          taskId={taskId}
          forwards={forwards}
          canStop={!reads}
        />
      )}
      {rowsOf(tree, 0).map((row) => (
        <TreeItem
          key={row.node.taskId}
          row={row}
          canStop={canAct}
          stopping={stoppingAll || stops?.[row.node.taskId] !== undefined}
          open={(blockId) => {
            navigator.dismissAll();
            goTo({ kind: "block", blockId });
          }}
          stop={(taskId) => {
            haptic("warning");
            if (session?.store.getState().stopBackgroundItem(taskId) == null)
              toast({ message: "Couldn’t stop. Try again.", tone: "error" });
          }}
        />
      ))}
    </ScrollView>
  );
}

function TreeItem({
  row: { depth, node },
  canStop,
  stopping,
  open,
  stop,
}: {
  row: TreeRow;
  canStop: boolean;
  stopping: boolean;
  open: (blockId: string) => void;
  stop: (taskId: string) => void;
}) {
  const { item, kind } = node;
  const { label, stop: stopLabel, symbol } = KINDS[kind];
  if (item === null)
    return (
      <Item
        symbol={symbol}
        title={node.title}
        detail={label}
        depth={depth}
        onPress={null}
        stop={null}
      />
    );
  if (item.kind === "cron")
    return (
      <Item
        symbol={symbol}
        title={titleOf(item)}
        detail={
          item.scheduledFor === null
            ? item.prompt
            : `Next run ${formatWaitTime(item.scheduledFor, Date.now())} · ${item.prompt}`
        }
        depth={depth}
        onPress={null}
        stop={null}
      />
    );
  const refusal = stopRefusal(item);
  return (
    <Item
      symbol={symbol}
      title={titleOf(item)}
      detail={label}
      depth={depth}
      onPress={() => open(item.blockId)}
      stop={
        canStop
          ? {
              label: stopLabel,
              busy: stopping,
              press: () =>
                refusal === null
                  ? stop(item.taskId)
                  : toast({ message: refusal }),
            }
          : null
      }
    />
  );
}

function ShellState({ command }: { command: ChatManagedCommand }) {
  if (command.stopPending === true) return "Stopping…";
  if (command.starting === true) return "Starting…";
  if (command.statusUnknown === true) return "Status unavailable";
  return command.status.state === "running" ? (
    <Elapsed from={command.status.startedAtMs} />
  ) : null;
}

function Elapsed({ from }: { from: number }) {
  return `Running for ${formatClockDuration(useElapsed(from, 0, null))}`;
}

function Item({
  symbol,
  title,
  detail,
  depth,
  onPress,
  stop,
}: {
  symbol: SFSymbol;
  title: string;
  detail: ReactNode;
  depth: number;
  onPress: (() => void) | null;
  stop: {
    readonly label: string;
    readonly busy: boolean;
    readonly press: () => void;
  } | null;
}) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.item, { paddingLeft: 16 + depth * 18 }]}>
      <Pressable
        accessibilityRole={onPress === null ? undefined : "button"}
        disabled={onPress === null}
        onPress={onPress ?? undefined}
        style={({ pressed }) => [styles.open, pressed && styles.pressed]}
      >
        <Symbol name={symbol} size={18} color={colors.muted} />
        <View style={styles.words}>
          <AppText kind="subhead" weight="500" numberOfLines={2}>
            {title}
          </AppText>
          <AppText kind="caption" tone="muted" numberOfLines={3}>
            {detail}
          </AppText>
        </View>
      </Pressable>
      {stop !== null && (
        <IconButton
          symbol="stop.fill"
          size={15}
          tone="muted"
          label={`${stop.label}, ${title}`}
          disabled={stop.busy}
          onPress={stop.press}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { paddingBottom: 40, gap: 2 },
  actions: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  item: {
    minHeight: 52,
    paddingRight: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  open: { flex: 1, flexDirection: "row", alignItems: "center", gap: 11 },
  pressed: { opacity: 0.55 },
  words: { flex: 1 },
});
