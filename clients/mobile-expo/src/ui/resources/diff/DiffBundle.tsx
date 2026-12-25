import { getBasename } from "@/lib/path/cross-platform-path";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { common, useAppearance } from "../../appearance";
import {
  AppText,
  Chip,
  ContextMenu,
  SkeletonRows,
  Symbol,
  toast,
} from "../../parts";
import type { MenuItem } from "../../shell/bar";
import { gutterWidth, LineList, Pinned, type LineTap } from "../files/CodeView";
import { FileIcon } from "../files/FileIcon";
import { FindBar, useFindIn, type Find } from "../files/FindBar";
import { errorText } from "../files/load";
import { useCodeSize, useDiffPreferences } from "../files/preferences";
import {
  BundleDiffs,
  type BundleColours,
  type BundleEntry,
  type BundleSnapshot,
  type DiffSource,
} from "./bundle-diffs";
import { coverageNote, type Unsearched } from "./coverage";
import { DiffRow, rowText } from "./DiffRows";
import type { DiffLine, HunkLine } from "./lines";
import { Truncated } from "./Truncated";

const FILES_BEFORE = 2;
const FILES_AFTER = 8;

/** `large` and `binary` files show something else than their lines. */
export type DiffKind = "text" | "large" | "binary";

type Item<F> = { readonly file: F } & (
  | { readonly kind: "file" }
  | { readonly kind: "body" }
  | { readonly kind: "line"; readonly row: DiffLine; readonly index: number }
);

interface FileItems<F> {
  readonly head: Item<F>;
  readonly body: Item<F>;
  readonly rows: readonly DiffLine[];
  readonly lines: readonly Item<F>[];
}

/**
 * Lays files out as rows. Each file's rows are kept, so an answer for one file
 * leaves those of every other as they were.
 */
class Layout<F extends object> {
  private readonly held = new WeakMap<F, FileItems<F>>();

  private of(file: F, rows: readonly DiffLine[]): FileItems<F> {
    const held = this.held.get(file);
    if (held?.rows === rows) return held;
    const made: FileItems<F> = {
      head: held?.head ?? { kind: "file", file },
      body: held?.body ?? { kind: "body", file },
      rows,
      lines: rows.map((row, index) => ({ kind: "line", file, row, index })),
    };
    this.held.set(file, made);
    return made;
  }

  items(
    files: readonly F[],
    { keyOf }: DiffSource<F>,
    kindOf: (file: F) => DiffKind,
    entries: BundleSnapshot,
    collapsed: ReadonlySet<string>,
  ): readonly Item<F>[] {
    const items: Item<F>[] = [];
    for (const file of files) {
      const key = keyOf(file);
      const entry = kindOf(file) === "text" ? entries.get(key) : undefined;
      const { head, body, lines } = this.of(file, entry?.rows ?? NO_ROWS);
      items.push(head);
      if (collapsed.has(key)) continue;
      if (lines.length === 0 || entry?.diff?.truncatedAfter != null)
        items.push(body);
      for (const line of lines) items.push(line);
    }
    return items;
  }
}

const NO_ROWS: readonly DiffLine[] = [];
const NONE: ReadonlySet<string> = new Set();

/** What a line of one file does when it is tapped. */
interface Actions {
  readonly onLine: LineTap | null;
  readonly openGap: (gap: HunkLine) => void;
}

function unsearched(
  kind: DiffKind,
  entry: BundleEntry | undefined,
  collapsed: boolean,
): Unsearched | null {
  const diff = entry?.diff ?? null;
  if (kind === "binary" || diff?.isBinary) return "binary";
  if (kind === "text" && diff !== null)
    return diff.truncatedAfter === null ? null : "truncated";
  if (entry?.error != null) return "failed";
  if (collapsed) return "collapsed";
  return kind === "large" ? "large" : "unloaded";
}

interface Bundle<F extends object> {
  readonly files: readonly F[];
  readonly source: DiffSource<F>;
  readonly kindOf: (file: F) => DiffKind;
  readonly diffs: BundleDiffs<F>;
  readonly entries: BundleSnapshot;
  readonly colours: BundleColours;
  /** The rows on screen: those of a collapsed file are left out. */
  readonly items: readonly Item<F>[];
  readonly find: Find;
  /** Each row's line for `find`, with no file collapsed. Empty while closed. */
  readonly places: ReadonlyMap<Item<F>, number>;
  /** The row `find` is at. */
  readonly found: Item<F> | null;
  readonly findNote: string | null;
  readonly collapsed: ReadonlySet<string>;
  readonly toggle: (file: F) => void;
  /** Find, and collapsing every file at once. */
  readonly menu: readonly MenuItem[];
  /** Reads every diff again as it comes into view. */
  readonly restart: () => void;
}

/**
 * Many files' diffs one after another. `source` and `kindOf` stay the same
 * objects until something in them changes.
 */
export function useDiffBundle<F extends object>({
  files,
  source,
  kindOf,
}: {
  files: readonly F[];
  source: DiffSource<F>;
  kindOf: (file: F) => DiffKind;
}): Bundle<F> {
  const [diffs, setDiffs] = useState(() => new BundleDiffs<F>());
  const entries = useSyncExternalStore(diffs.subscribe, diffs.snapshot);
  const colours = useSyncExternalStore(diffs.subscribe, diffs.colours);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(NONE);
  const [layout] = useState(() => new Layout<F>());
  const { keyOf, pathOf } = source;
  const items = useMemo(
    () => layout.items(files, source, kindOf, entries, collapsed),
    [layout, files, source, kindOf, entries, collapsed],
  );
  const every = useCallback(
    () => layout.items(files, source, kindOf, entries, NONE),
    [layout, files, source, kindOf, entries],
  );
  const find = useFindIn(
    useCallback(
      () =>
        every().map((item) =>
          item.kind === "file"
            ? pathOf(item.file)
            : item.kind === "line"
              ? rowText(item.row)
              : "",
        ),
      [every, pathOf],
    ),
  );
  const searched = useMemo(
    () => (find.open ? every() : []),
    [find.open, every],
  );
  const places = useMemo(
    () => new Map(searched.map((item, place) => [item, place])),
    [searched],
  );
  const { current } = find;
  const found = current === null ? null : (searched.at(current.line) ?? null);
  const inside =
    found === null || found.kind === "file" ? null : keyOf(found.file);
  // A match in a collapsed file opens the file.
  useEffect(() => {
    if (inside === null) return;
    setCollapsed((held) =>
      held.has(inside)
        ? new Set([...held].filter((key) => key !== inside))
        : held,
    );
  }, [inside, find.position, find.query]);
  const findNote = find.open
    ? coverageNote(
        files.flatMap((file) => {
          const key = keyOf(file);
          return (
            unsearched(kindOf(file), entries.get(key), collapsed.has(key)) ?? []
          );
        }),
      )
    : null;
  useEffect(() => () => diffs.close(), [diffs]);
  const toggle = useCallback(
    (file: F) =>
      setCollapsed((held) => {
        const next = new Set(held);
        if (!next.delete(keyOf(file))) next.add(keyOf(file));
        return next;
      }),
    [keyOf],
  );
  const allCollapsed =
    files.length > 0 && files.every((file) => collapsed.has(keyOf(file)));
  return {
    files,
    source,
    kindOf,
    diffs,
    entries,
    colours,
    items,
    find,
    places,
    found,
    findNote,
    collapsed,
    toggle,
    menu: [
      {
        title: "Find in Loaded Files",
        symbol: "magnifyingglass",
        disabled: files.length === 0,
        onPress: find.start,
      },
      {
        title: allCollapsed ? "Expand All" : "Collapse All",
        symbol: allCollapsed
          ? "rectangle.expand.vertical"
          : "rectangle.compress.vertical",
        disabled: files.length === 0,
        onPress: () =>
          setCollapsed(new Set(allCollapsed ? [] : files.map(keyOf))),
      },
    ],
    restart: () => setDiffs(new BundleDiffs<F>()),
  };
}

export function DiffBundle<F extends object>({
  bundle,
  header,
  head,
  body,
  tapOf,
  onRefresh,
}: {
  bundle: Bundle<F>;
  header: ReactElement | null;
  /** The bar above a file's lines. It stays on top while they scroll. */
  head: (file: F, collapsed: boolean, found: boolean) => ReactElement;
  /**
   * What stands for a file whose lines aren't shown. Null uses the reading,
   * failed, truncated and empty states.
   */
  body: (file: F, entry: BundleEntry | undefined) => ReactNode | null;
  /** What a tap on one of the file's lines does. Fixed for the list's life. */
  tapOf: (file: F) => LineTap | null;
  onRefresh: () => void;
}) {
  const {
    collapsed,
    colours,
    diffs,
    entries,
    files,
    find,
    found,
    items,
    kindOf,
    places,
    source,
  } = bundle;
  const { keyOf } = source;
  const [{ lineNumbers, wordWrap }] = useDiffPreferences();
  const { width } = useWindowDimensions();
  const size = useCodeSize();
  const [range, setRange] = useState({ first: 0, last: 0 });
  // The list counts its header as the first row.
  const above = header ? 1 : 0;
  const heads = useMemo(() => {
    const at: number[] = [];
    items.forEach((item, index) => {
      if (item.kind === "file") at.push(index + above);
    });
    return at;
  }, [items, above]);
  const { columns, last } = useMemo(
    () =>
      files.reduce(
        (most, file) => {
          const entry = entries.get(keyOf(file));
          return {
            columns: Math.max(most.columns, entry?.longest ?? 0),
            last: Math.max(most.last, entry?.last ?? 0),
          };
        },
        { columns: 0, last: 99 },
      ),
    [files, keyOf, entries],
  );
  const { current } = find;
  const row = useMemo(
    () => (found === null ? -1 : items.indexOf(found)),
    [found, items],
  );
  const column = found?.kind === "line" ? (current?.start ?? 0) : 0;
  const focus = useMemo(
    () => (row === -1 ? null : { row, column }),
    [row, column],
  );
  const gutter = gutterWidth(last, size);

  const latest = useRef<{
    items: readonly Item<F>[];
    files: readonly F[];
  }>({ items, files });
  useEffect(() => {
    latest.current = { items, files };
  }, [items, files]);
  const shown = useCallback((from: number, to: number) => {
    const place = (index: number) => {
      const item = latest.current.items.at(index);
      return item ? Math.max(0, latest.current.files.indexOf(item.file)) : 0;
    };
    const next = { first: place(from), last: place(to) };
    setRange((held) =>
      held.first === next.first && held.last === next.last ? held : next,
    );
  }, []);
  useEffect(() => {
    diffs.want(
      files
        .slice(
          Math.max(0, range.first - FILES_BEFORE),
          range.last + FILES_AFTER,
        )
        .filter(
          (file) => kindOf(file) === "text" && !collapsed.has(keyOf(file)),
        ),
      source,
    );
  }, [diffs, files, kindOf, keyOf, source, range, collapsed, entries]);

  // One pair of actions per file, so a row draws again only when it changes.
  const actionsOf = useMemo(() => {
    const held = new WeakMap<F, Actions>();
    return (file: F): Actions => {
      const known = held.get(file);
      if (known !== undefined) return known;
      const made: Actions = {
        onLine: tapOf(file),
        openGap: (gap) =>
          void diffs.openGap(file, source, gap).catch((problem: unknown) =>
            toast({
              message: errorText(
                problem,
                "Couldn’t load the rest of this file.",
              ),
              tone: "error",
            }),
          ),
      };
      held.set(file, made);
      return made;
    };
  }, [diffs, source, tapOf]);

  return (
    <View style={common.fill}>
      <LineList
        data={items}
        keyOf={(item) =>
          item.kind === "line"
            ? `${keyOf(item.file)}:${item.index}`
            : `${item.kind}:${keyOf(item.file)}`
        }
        columns={columns}
        gutter={gutter}
        wrap={wordWrap}
        header={header}
        empty={null}
        sticky={heads}
        uniform={false}
        focus={focus}
        onRefresh={onRefresh}
        onShown={shown}
        extraData={[
          entries,
          colours,
          collapsed,
          size,
          find.byLine,
          current,
          body,
          actionsOf,
        ]}
        renderItem={({ item }) => {
          const key = keyOf(item.file);
          if (item.kind === "file")
            return head(item.file, collapsed.has(key), item === found);
          const entry = entries.get(key);
          if (item.kind === "body")
            return (
              <Pinned style={{ width }}>
                {body(item.file, entry) ?? (
                  <Pending
                    entry={entry}
                    onRead={(full) => diffs.readOne(item.file, source, full)}
                  />
                )}
              </Pinned>
            );
          const { onLine, openGap } = actionsOf(item.file);
          const place = places.get(item);
          return (
            <DiffRow
              row={item.row}
              spans={colours.get(key)?.[item.index]}
              gutter={gutter}
              size={size}
              wrap={wordWrap}
              numbers={lineNumbers}
              matches={place === undefined ? undefined : find.byLine.get(place)}
              current={item === found ? current : null}
              onOpenGap={
                source.readNewSide && entry?.diff?.truncatedAfter === null
                  ? openGap
                  : null
              }
              onLine={onLine}
            />
          );
        }}
      />
      <FindBar
        find={find}
        label="Find in loaded files"
        note={bundle.findNote}
      />
    </View>
  );
}

function Pending({
  entry,
  onRead,
}: {
  entry: BundleEntry | undefined;
  onRead: (full: boolean) => void;
}) {
  if (entry?.error != null)
    return (
      <Note
        text={entry.error}
        tone="error"
        action={{ label: "Retry", onPress: () => onRead(false) }}
      />
    );
  if (entry?.diff?.truncatedAfter != null)
    return (
      <Truncated
        bytes={entry.diff.truncatedAfter}
        onLoadFull={() => onRead(true)}
      />
    );
  if (entry?.diff)
    return (
      <Note
        text={
          entry.diff.isBinary
            ? "Binary file. No text diff to show."
            : "No content changes."
        }
        tone="muted"
        action={null}
      />
    );
  return <SkeletonRows count={3} />;
}

/** A line of words where a file's diff would be. */
export function Note({
  text,
  tone,
  action,
}: {
  text: string;
  tone: "muted" | "error";
  action: { label: string; onPress: () => void } | null;
}) {
  return (
    <View style={styles.note}>
      <AppText kind="subhead" tone={tone} style={common.fill}>
        {text}
      </AppText>
      {action && <Chip label={action.label} onPress={action.onPress} />}
    </View>
  );
}

export function FileHead({
  path,
  detail,
  label,
  collapsed,
  found,
  menu,
  trailing,
  onToggle,
}: {
  path: string;
  /** Under the name: the folder, or what it was renamed from. */
  detail: string;
  label: string;
  collapsed: boolean;
  /** The find is at this file's name. */
  found: boolean;
  menu: readonly MenuItem[];
  trailing: ReactNode;
  onToggle: () => void;
}) {
  const { colors } = useAppearance();
  const { width } = useWindowDimensions();
  return (
    <View style={{ backgroundColor: colors.card }}>
      <Pinned style={{ width }}>
        <ContextMenu items={menu}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ expanded: !collapsed }}
            onPress={onToggle}
            style={({ pressed }) => [
              styles.head,
              { borderColor: colors.border },
              (pressed || found) && { backgroundColor: colors.selected },
            ]}
          >
            <Symbol
              name={collapsed ? "chevron.right" : "chevron.down"}
              size={11}
              weight="semibold"
              color={colors.muted}
            />
            <FileIcon path={path} size={18} />
            <View style={common.fill}>
              <AppText kind="subhead" weight="600" numberOfLines={1}>
                {getBasename(path)}
              </AppText>
              {detail !== "" && (
                <AppText
                  kind="caption"
                  tone="muted"
                  numberOfLines={1}
                  ellipsizeMode="head"
                >
                  {detail}
                </AppText>
              )}
            </View>
            {trailing}
          </Pressable>
        </ContextMenu>
      </Pinned>
    </View>
  );
}

const styles = StyleSheet.create({
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 48,
    paddingHorizontal: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  note: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 52,
    paddingHorizontal: 16,
  },
});
