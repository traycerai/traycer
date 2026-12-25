import { displayTitle } from "@/lib/display-title";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import type { PrOwnerRef } from "@traycer/protocol/host/pr-schemas";
import { useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import type { Readable } from "../../../live/directory/plane";
import { openTask, type TaskLive } from "../../../live/directory/task";
import { Chip, MenuButton } from "../../parts";
import { useNavigator, useStage, type TaskRef } from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";

const NO_TASK: Readable<TaskLive | null> = {
  get: () => null,
  subscribe: () => () => undefined,
};

/**
 * One part of the open task, drawn again only when that part changes, and not
 * while the screen is covered. Null in the sample workspace. `select` must
 * return the same object until then.
 */
export function useTaskLive<T>(
  task: TaskRef,
  select: (live: TaskLive) => T,
): T | null {
  const { computer } = useStage();
  const active = useScreenActive();
  const source: Readable<TaskLive | null> =
    computer.remote === null ? NO_TASK : openTask(computer, task.id);
  const { subscribe } = active ? source : NO_TASK;
  return useSyncExternalStore(subscribe, () => {
    const live = source.get();
    return live === null ? null : select(live);
  });
}
export const censusOf = (live: TaskLive) => live.census;

const SHOWN = 3;

/** The chats a pull request came from. Chats that are gone are left out. */
export function Owners({
  owners,
  census,
  task,
}: {
  owners: readonly PrOwnerRef[];
  census: TaskLive["census"] | null;
  task: TaskRef;
}) {
  const navigator = useNavigator();
  if (census === null) return null;
  const present = owners.flatMap(({ ownerId }) => {
    const chat = Object.hasOwn(census.chats.byId, ownerId)
      ? census.chats.byId[ownerId]
      : null;
    return chat === null
      ? []
      : [
          {
            id: ownerId,
            title: displayTitle(chat.title, chatTitleKindIn(census, ownerId)),
          },
        ];
  });
  if (present.length === 0) return null;
  const shown = present.length > SHOWN + 1 ? present.slice(0, SHOWN) : present;
  const open = (chatId: string) => navigator.openChatId(task, chatId, null);
  return (
    <View style={styles.owners}>
      {shown.map((owner) => (
        <Chip
          key={owner.id}
          label={owner.title}
          symbol="bubble.left"
          tone="muted"
          onPress={() => open(owner.id)}
        />
      ))}
      {shown.length < present.length && (
        <MenuButton
          title="Agents this PR came from"
          items={present.map((owner) => ({
            title: owner.title,
            symbol: "bubble.left",
            onPress: () => open(owner.id),
          }))}
        >
          <Chip label={`+${present.length - shown.length}`} tone="muted" />
        </MenuButton>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  owners: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
});
