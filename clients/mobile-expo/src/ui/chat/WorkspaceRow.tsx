import { memo, useMemo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { QueueEditSession } from "@/components/epic-canvas/renderers/use-queue-edit-workspace";
import type { Chat, ChatSession, ComputerClient, Task } from "../../client";
import { useAppearance } from "../appearance";
import { AppText, Symbol } from "../parts";
import { useNavigator } from "../shell/navigator";
import { usePlaces } from "../task/live";
import { ChangeComputer } from "../task/place/ChangeComputer";
import { Surface } from "./Chrome";
import { titleKind } from "./composer/access";
import { openChatFolders } from "./folders/ChatFolderSheet";
import {
  type FolderPlace,
  useBoundRows,
  useFolderState,
} from "./folders/state";

const NOBODY: ReadonlySet<string> = new Set();

/** The computer a chat runs on and its folder and branch, each one to change. */
export const WorkspaceRow = memo(function WorkspaceRow({
  computer,
  hostId,
  task,
  chat,
  session,
  edit,
}: {
  computer: ComputerClient;
  hostId: string;
  task: Task;
  chat: Chat;
  /** Null while the chat connects. */
  session: ChatSession | null;
  /** The queued message being edited, whose folders the row then shows. */
  edit: QueueEditSession | null;
}) {
  const navigator = useNavigator();
  const { colors } = useAppearance();
  const name = usePlaces(computer).get(hostId)?.name ?? computer.name;
  const place = useMemo<FolderPlace | null>(
    () => (session === null ? null : { computer, hostId, chat, session, edit }),
    [computer, hostId, chat, session, edit],
  );
  return (
    <Surface style={styles.row} interactive>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Computer, ${name}`}
        accessibilityHint="Changes the computer"
        disabled={place === null || computer.remote === null}
        onPress={() =>
          navigator.present({
            title: "Change computer",
            detents: "half",
            render: () => (
              <ChangeComputer
                source={{ computer, task, chat, hostId, kind: titleKind(chat) }}
              />
            ),
          })
        }
        style={[styles.part, styles.computer]}
      >
        <Symbol name="desktopcomputer" size={14} color={colors.muted} />
        <AppText kind="footnote" weight="500" numberOfLines={1}>
          {name}
        </AppText>
      </Pressable>
      <View style={[styles.divider, { backgroundColor: colors.border }]} />
      {place === null ? (
        <View style={[styles.part, styles.folder]}>
          <AppText kind="footnote" tone="muted">
            Linking folder…
          </AppText>
        </View>
      ) : (
        <FolderPart place={place} computerName={name} />
      )}
    </Surface>
  );
});

function FolderPart({
  place,
  computerName,
}: {
  place: FolderPlace;
  computerName: string;
}) {
  const navigator = useNavigator();
  const { colors } = useAppearance();
  const state = useFolderState(place);
  const { rows, primary } = useBoundRows(place.computer.remote, state, NOBODY);
  const wrong = rows.find(
    (row) => row.notice !== null || row.state === "absent",
  );
  const more = rows.length - 1;
  const words =
    primary === null
      ? state.known
        ? "No folder attached"
        : "Linking folder…"
      : `${primary.name}, ${primary.branch}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        `Folder, ${words}`,
        more > 0 && `and ${more} more`,
        wrong?.notice,
        state.staged !== null && "Changes with your next message",
      ]
        .filter(Boolean)
        .join(", ")}
      disabled={!state.known}
      onPress={() => openChatFolders(navigator, place, computerName)}
      style={[styles.part, styles.folder]}
    >
      <Symbol
        name={
          wrong !== undefined
            ? "exclamationmark.triangle.fill"
            : primary?.location === "local" || primary === null
              ? "folder"
              : "arrow.triangle.branch"
        }
        size={14}
        color={wrong === undefined ? colors.muted : colors.danger}
      />
      {primary === null ? (
        <AppText kind="footnote" tone="muted" numberOfLines={1}>
          {words}
        </AppText>
      ) : (
        <>
          <AppText
            kind="footnote"
            weight="500"
            numberOfLines={1}
            style={styles.name}
          >
            {primary.name}
          </AppText>
          <AppText
            kind="footnote"
            tone="muted"
            numberOfLines={1}
            ellipsizeMode="middle"
            style={styles.branch}
          >
            {primary.branch}
          </AppText>
          {more > 0 && (
            <AppText kind="footnote" tone="muted">
              +{more}
            </AppText>
          )}
        </>
      )}
      {state.staged !== null && (
        <View style={[styles.dot, { backgroundColor: colors.accent }]} />
      )}
      <Symbol name="chevron.down" size={9} color={colors.muted} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 18,
    marginBottom: 7,
  },
  part: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  computer: { paddingLeft: 13, paddingRight: 10, maxWidth: "42%" },
  folder: { flexShrink: 1, paddingLeft: 10, paddingRight: 13 },
  divider: { width: StyleSheet.hairlineWidth, height: 16 },
  name: { flexShrink: 1 },
  branch: { flexShrink: 2 },
  dot: { width: 6, height: 6, borderRadius: 3 },
});
