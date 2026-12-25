import type { WorkspaceBrowseFolderEntryV11 } from "@traycer/protocol/host/workspace/unary-schemas";
import {
  commonBasePath,
  tildeCollapse,
} from "@traycer/protocol/host/agent/gui/path-display";
import { memo, useCallback, useDeferredValue, useMemo, useState } from "react";
import { FlatList, StyleSheet, TextInput, View } from "react-native";
import type { FuzzyRange } from "@/lib/fuzzy-folder-match";
import { useRemoteFolderPickerStore } from "@/stores/workspace/remote-folder-picker-store";
import { useAppearance } from "../../appearance";
import {
  AppText,
  EmptyState,
  IconButton,
  Row,
  SkeletonRows,
  Symbol,
  toast,
} from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator, useStage } from "../../shell/navigator";
import { folderListings, useHostRead } from "../read";
import {
  matchFolders,
  parseBrowseInput,
  readAddState,
  shownInput,
  upPath,
  withTrailingSeparator,
} from "./browse-path";
import { useLentFolders, type Folders } from "./folders";
import {
  foldersServe,
  prepareFolder,
  useHomeFolder,
  useRecents,
} from "./recents";

type Entry = WorkspaceBrowseFolderEntryV11;
type Line =
  | { readonly kind: "recent"; readonly path: string }
  | { readonly kind: "title"; readonly title: string }
  | {
      readonly kind: "folder";
      readonly entry: Entry;
      readonly ranges: readonly FuzzyRange[];
    };
const RECENT_SHOWN = 5;

/** Browses the chosen computer for a folder. `replaces` takes a missing one's place. */
export function FolderPicker({ replaces }: { replaces: string | null }) {
  const folders = useLentFolders();
  return folders === null ? null : (
    <Browser folders={folders} replaces={replaces} />
  );
}

function Browser({
  folders,
  replaces,
}: {
  folders: Folders;
  replaces: string | null;
}) {
  const { colors } = useAppearance();
  const navigator = useNavigator();
  const { computer } = useStage();
  const { remote } = folders;
  const home = useHomeFolder(remote);
  // Null until the person changes it: the field then shows where they are.
  const [input, setInput] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const showHidden = useRemoteFolderPickerStore(
    (state) => state.showHiddenFolders,
  );
  const setShowHidden = useRemoteFolderPickerStore(
    (state) => state.setShowHiddenFolders,
  );

  const parsed = parseBrowseInput(input, home);
  const read = useHostRead(
    folderListings,
    remote,
    parsed.valid ? { directoryPath: parsed.directoryPath } : null,
  );
  const listing = read.data;
  const filter = useDeferredValue(parsed.filter);
  const matches = useMemo(
    () => matchFolders(listing, filter, showHidden),
    [listing, filter, showHidden],
  );
  const { target, creates } = readAddState({
    input,
    parsed,
    listing,
    home,
    canCreate: foldersServe(remote, 3),
  });
  const up = upPath(listing, parsed);

  const attached = useMemo(
    () => folders.rows.map((row) => row.path),
    [folders.rows],
  );
  const recents = useRecents(remote, attached, folders.add);
  const lines = useMemo<readonly Line[]>(() => {
    const list = matches.map<Line>((match) => ({
      kind: "folder",
      entry: match.item,
      ranges: match.ranges,
    }));
    if (input !== null || recents.entries.length === 0) return list;
    return [
      { kind: "title", title: "Recent" },
      ...recents.entries
        .slice(0, RECENT_SHOWN)
        .map<Line>((entry) => ({ kind: "recent", path: entry.path })),
      { kind: "title", title: "Folders" },
      ...list,
    ];
  }, [matches, recents.entries, input]);

  const add = async () => {
    if (remote === null || target === null) return;
    setAdding(true);
    try {
      const prepared = await prepareFolder(remote, {
        kind: creates ? "create" : "existing",
        path: target,
      });
      if (prepared.length === 0) throw new Error("This folder can't be used.");
      if (replaces === null) folders.add(prepared);
      else folders.replace(replaces, prepared);
      navigator.back();
    } catch (error) {
      toast({
        message:
          error instanceof Error && error.message
            ? `Couldn't add folders. ${error.message}`
            : "Couldn't add folders.",
        tone: "error",
      });
      setAdding(false);
    }
  };
  useBar({
    title: "Add folder",
    right: [
      {
        label: "Folder picker settings",
        symbol: "ellipsis",
        menu: [
          {
            title: "Show hidden folders",
            selected: showHidden,
            onPress: () => setShowHidden(!showHidden),
          },
        ],
      },
      {
        label: creates ? "Create & Add" : "Add",
        prominent: true,
        disabled: remote === null || target === null || adding,
        onPress: () => void add(),
      },
    ],
  });

  const enter = useCallback(
    (path: string) => setInput(withTrailingSeparator(path)),
    [],
  );
  const base = useMemo(
    () => commonBasePath(recents.entries.map((entry) => entry.path)),
    [recents.entries],
  );
  const renderItem = useCallback(
    ({ item }: { item: Line }) => {
      switch (item.kind) {
        case "title":
          return (
            <AppText
              kind="footnote"
              tone="muted"
              accessibilityRole="header"
              style={styles.title}
            >
              {item.title}
            </AppText>
          );
        case "recent":
          return (
            <Row
              title={
                base !== null && item.path.startsWith(base)
                  ? item.path.slice(base.length).replace(/^[\\/]/, "")
                  : tildeCollapse(item.path, home)
              }
              symbol="clock"
              onPress={() => setInput(item.path)}
            />
          );
        case "folder":
          return (
            <FolderLine
              entry={item.entry}
              ranges={item.ranges}
              onEnter={enter}
            />
          );
      }
    },
    [base, home, enter],
  );

  if (remote === null)
    return computer.addSample === undefined ? (
      <EmptyState
        symbol="wifi.slash"
        title={`${folders.computerName} isn't connected`}
        detail="Its folders show here once it is."
      />
    ) : (
      <EmptyState
        symbol="folder"
        title="No folders in the sample"
        detail="Sign in to choose folders on your computers."
      />
    );
  return (
    <View style={styles.fill}>
      <View style={styles.bar}>
        <IconButton
          symbol="arrow.up"
          label="Up one folder"
          disabled={up === null}
          onPress={() => {
            if (up !== null) enter(up);
          }}
        />
        <TextInput
          accessibilityLabel="Path"
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          clearButtonMode="while-editing"
          keyboardType="url"
          placeholder={`/path/on/${folders.computerName}`}
          placeholderTextColor={colors.muted}
          returnKeyType="done"
          value={shownInput(input, listing, home)}
          onChangeText={setInput}
          style={[
            styles.path,
            { color: colors.text, backgroundColor: colors.fill },
          ]}
        />
      </View>
      <FlatList
        data={lines}
        keyExtractor={(item) =>
          item.kind === "title"
            ? `t:${item.title}`
            : item.kind === "recent"
              ? `r:${item.path}`
              : `f:${item.entry.path}`
        }
        renderItem={renderItem}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        initialNumToRender={16}
        ListEmptyComponent={
          <Nothing
            valid={parsed.valid}
            loading={listing === null && read.error === null}
            error={read.error}
            filtered={parsed.filter !== ""}
            onRetry={() => void read.refresh()}
          />
        }
      />
    </View>
  );
}

function Nothing({
  valid,
  loading,
  error,
  filtered,
  onRetry,
}: {
  valid: boolean;
  loading: boolean;
  error: Error | null;
  filtered: boolean;
  onRetry: () => void;
}) {
  if (!valid)
    return (
      <EmptyState
        symbol="character.cursor.ibeam"
        title="Type an absolute path (or ~/...)."
      />
    );
  if (loading) return <SkeletonRows count={8} />;
  if (error !== null)
    return (
      <EmptyState
        symbol="exclamationmark.triangle"
        title="Couldn't load this folder."
        detail={error.message}
        action={{ label: "Retry", onPress: onRetry }}
      />
    );
  return (
    <EmptyState
      symbol="folder"
      title={filtered ? "Nothing here matches." : "No subfolders."}
    />
  );
}

const FolderLine = memo(function FolderLine({
  entry,
  ranges,
  onEnter,
}: {
  entry: Entry;
  ranges: readonly FuzzyRange[];
  onEnter: (path: string) => void;
}) {
  const { colors } = useAppearance();
  if (ranges.length === 0)
    return (
      <Row
        title={entry.name}
        symbol="folder"
        trailing="chevron"
        onPress={() => onEnter(entry.path)}
      />
    );
  return (
    <Row
      title={entry.name}
      leading={
        <Symbol name="folder.fill" size={19} color={colors.accent} withText />
      }
      trailing="chevron"
      onPress={() => onEnter(entry.path)}
    />
  );
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    paddingRight: 16,
    paddingLeft: 6,
    paddingVertical: 8,
  },
  path: {
    flex: 1,
    minHeight: 40,
    borderRadius: 20,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    fontSize: 16,
  },
  title: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 4 },
});
