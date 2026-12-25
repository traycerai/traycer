import { setStringAsync } from "expo-clipboard";
import { useEffect } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useAppearance } from "../../appearance";
import {
  AppText,
  Group,
  haptic,
  IconButton,
  MenuButton,
  Row,
  SwipeRow,
  swipeAccessibility,
  Symbol,
  toast,
  type MenuItem,
} from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator, type Navigator } from "../../shell/navigator";
import { BranchScreen } from "./BranchScreen";
import { FolderPicker } from "./FolderPicker";
import { useLentFolders, type FolderRow, type Folders } from "./folders";
import { useRecents, type Recents } from "./recents";
import { RepositoryScreen } from "./RepositoryScreen";
import { WorktreesScreen } from "./WorktreesScreen";

/**
 * Opens a screen's folders, where each one's location is chosen too. The screen
 * lends them with `useLendFolders`.
 */
export function openFolders(navigator: Navigator, folders: Folders) {
  navigator.present({
    title: "Folder and branch",
    detents: folders.rows.length > 1 ? "full" : "half",
    render: () => <FolderSheet />,
  });
}
function pickFolder(navigator: Navigator, replaces: string | null) {
  navigator.push({
    title: "Add folder",
    render: () => <FolderPicker replaces={replaces} />,
  });
}

/** The folders lent last, to change. Present it from a sheet of any stack. */
export function FolderSheet() {
  const folders = useLentFolders();
  return folders === null ? null : <Body folders={folders} />;
}

function Body({ folders }: { folders: Folders }) {
  const navigator = useNavigator();
  const { rows, refresh, locked, readOnly, discard } = folders;
  const fixed = locked !== null || readOnly;
  const recents = useRecents(
    folders.remote,
    rows.map((row) => row.path),
    folders.add,
  );
  // Opening it is the moment to read the disk again: another app may have
  // switched the branch since.
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useBar({
    title: "Folder and branch",
    right: fixed
      ? []
      : [
          {
            label: "Add folder",
            symbol: "plus",
            onPress: () => pickFolder(navigator, null),
          },
        ],
  });
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.body}
      refreshControl={
        <RefreshControl
          refreshing={false}
          onRefresh={() => {
            haptic("tap");
            void refresh();
          }}
        />
      }
    >
      {rows.map((row) => (
        <Folder
          key={row.path}
          row={row}
          folders={folders}
          alone={rows.length === 1}
          toRecent={recents.supported}
        />
      ))}
      {discard !== null && !readOnly && (
        <Group>
          <Row
            title="Discard changes"
            symbol="arrow.uturn.backward"
            onPress={discard}
          />
        </Group>
      )}
      {!fixed && (
        <Group>
          <Row
            title="Add folder"
            symbol="folder.badge.plus"
            onPress={() => pickFolder(navigator, null)}
          />
        </Group>
      )}
      {!fixed && recents.entries.length > 0 && <Recent recents={recents} />}
      {locked !== null && (
        <AppText kind="footnote" tone="muted" style={styles.checked}>
          {locked}
        </AppText>
      )}
      {rows.length > 0 && <Checked folders={folders} />}
    </ScrollView>
  );
}

function Checked({ folders }: { folders: Folders }) {
  const { refreshing, failed, checkedAt } = folders;
  return (
    <AppText kind="footnote" tone="muted" style={styles.checked}>
      {refreshing
        ? "Checking…"
        : failed
          ? "Couldn't check these folders. Pull down to try again."
          : checkedAt === null
            ? ""
            : `Checked at ${new Date(checkedAt).toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit",
              })}`}
    </AppText>
  );
}

function Folder({
  row,
  folders,
  alone,
  toRecent,
}: {
  row: FolderRow;
  folders: Folders;
  alone: boolean;
  toRecent: boolean;
}) {
  const navigator = useNavigator();
  const { colors } = useAppearance();
  const { path, state, intent } = row;
  const { locked, readOnly, repositoryLocked, makePrimary } = folders;
  const fixed = locked !== null || readOnly;
  const runs =
    intent?.kind === "import"
      ? intent.worktreePath
      : row.location === "worktree"
        ? null
        : path;
  const menu: MenuItem[] = [];
  if (
    makePrimary !== null &&
    !readOnly &&
    !alone &&
    !row.primary &&
    state === "ready"
  )
    menu.push({
      title: "Set as primary",
      symbol: "pin",
      onPress: () => makePrimary(path),
    });
  if (runs !== null)
    menu.push({
      title: "Copy folder path",
      symbol: "doc.on.doc",
      onPress: () =>
        void setStringAsync(runs).then(
          () => toast({ message: "Copied", tone: "success" }),
          () => toast({ message: "Could not copy text", tone: "error" }),
        ),
    });
  if (state === "ready" && !readOnly)
    menu.push({
      title: "Repository settings",
      subtitle: repositoryLocked ?? undefined,
      disabled: repositoryLocked !== null,
      symbol: "gearshape",
      onPress: () =>
        navigator.push({
          title: "Repository settings",
          render: () => <RepositoryScreen path={path} />,
        }),
    });
  if (!fixed)
    menu.push(
      toRecent && state === "ready"
        ? {
            title: "Move to Recent",
            symbol: "minus.circle",
            onPress: () => folders.remove(path),
          }
        : {
            title: "Remove",
            symbol: "trash",
            destructive: true,
            onPress: () => folders.remove(path),
          },
    );
  return (
    <Group
      footer={
        row.location === "worktree" && row.prefixWarning !== null
          ? row.prefixWarning
          : undefined
      }
    >
      <Row
        title={row.name}
        subtitle={path}
        leading={
          <Symbol
            name={row.primary && !alone ? "pin.fill" : "folder.fill"}
            size={19}
            color={row.primary && !alone ? colors.accent : colors.muted}
            withText
          />
        }
        trailing={
          menu.length > 0 && (
            <MenuButton items={row.removing ? [] : menu}>
              <IconButton
                symbol="ellipsis"
                label={`Actions for ${row.name}`}
                disabled={row.removing}
                onPress={null}
              />
            </MenuButton>
          )
        }
      />
      {row.notice !== null && <Row title={row.notice} tone="notice" />}
      {state === "loading" ? (
        <Row title="Loading folder…" tone="muted" />
      ) : state === "unread" ? (
        <Row
          title="Couldn't check this folder."
          tone="notice"
          value="Try again"
          onPress={() => void folders.refresh()}
        />
      ) : state === "absent" ? (
        <Row title={`Not available on ${folders.computerName}`} tone="notice" />
      ) : (
        <Location row={row} folders={folders} />
      )}
      {state === "absent" && !fixed && (
        <Row
          title="Locate on this computer…"
          symbol="magnifyingglass"
          onPress={() => pickFolder(navigator, path)}
        />
      )}
      {state === "ready" && row.git && <Branch row={row} readOnly={readOnly} />}
    </Group>
  );
}

const locationNames = {
  local: "Local",
  worktree: "New worktree",
  import: "Existing worktree",
} as const;

function Location({ row, folders }: { row: FolderRow; folders: Folders }) {
  const navigator = useNavigator();
  if (!row.git)
    return (
      <Row
        title="Location"
        value="Local"
        subtitle="Worktrees require a Git repository. This folder can only run Local."
      />
    );
  if (folders.readOnly)
    return <Row title="Location" value={locationNames[row.location]} />;
  const existing = row.summary?.worktrees.some((entry) => !entry.isMain);
  return (
    <MenuButton
      items={[
        {
          title: "Local",
          symbol: "laptopcomputer",
          selected: row.location === "local",
          onPress: () => folders.setLocation(row.path, "local"),
        },
        {
          title: "New worktree",
          symbol: "arrow.triangle.branch",
          selected: row.location === "worktree",
          onPress: () => folders.setLocation(row.path, "worktree"),
        },
        existing
          ? {
              title: "Existing worktree…",
              symbol: "folder",
              selected: row.location === "import",
              onPress: () =>
                navigator.push({
                  title: "Existing worktree",
                  render: () => <WorktreesScreen path={row.path} />,
                }),
            }
          : {
              title: "No existing worktrees",
              symbol: "folder",
              disabled: true,
            },
      ]}
    >
      <Row
        title="Location"
        value={locationNames[row.location]}
        trailing={<MenuMark />}
      />
    </MenuButton>
  );
}
function MenuMark() {
  const { colors } = useAppearance();
  return (
    <Symbol name="chevron.up.chevron.down" size={13} color={colors.muted} />
  );
}

function Branch({ row, readOnly }: { row: FolderRow; readOnly: boolean }) {
  const navigator = useNavigator();
  if (row.location === "worktree" && !readOnly)
    return (
      <Row
        title="Branch"
        subtitle={row.source === null ? undefined : `From ${row.source}`}
        value={row.branch}
        trailing="chevron"
        onPress={() =>
          navigator.push({
            title: "Branch",
            render: () => <BranchScreen path={row.path} />,
          })
        }
      />
    );
  return (
    <Row
      title="Branch"
      subtitle={
        row.location === "import"
          ? `From ${row.source ?? "Unknown source"}`
          : row.location === "worktree" && row.source !== null
            ? `From ${row.source}`
            : undefined
      }
      value={row.branch}
    />
  );
}

function Recent({ recents }: { recents: Recents }) {
  return (
    <View>
      <Group title={`Recent (${recents.entries.length})`}>
        {recents.entries.map((entry) => {
          const failed = recents.failed.has(entry.path);
          const forget = [
            {
              title: "Forget",
              symbol: "trash" as const,
              destructive: true,
              onPress: () => void recents.forget(entry.path),
            },
          ];
          return (
            <SwipeRow key={entry.path} trailing={forget}>
              <View {...swipeAccessibility(forget)}>
                <Row
                  title={entry.path}
                  subtitle={
                    failed ? "Unavailable. Tap to try again." : undefined
                  }
                  tone={failed ? "notice" : undefined}
                  symbol="clock"
                  value={recents.adding === entry.path ? "Adding…" : undefined}
                  disabled={
                    recents.adding !== null && recents.adding !== entry.path
                  }
                  onPress={() => void recents.add(entry.path)}
                />
              </View>
            </SwipeRow>
          );
        })}
      </Group>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { paddingBottom: 32 },
  checked: { paddingHorizontal: 32, paddingVertical: 8 },
});
