import {
  Children,
  Fragment as ReactFragment,
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import type { SFSymbol } from "expo-symbols";
import { CollectContext } from "./collect";
import {
  InTextContext,
  RowContext,
  TextStyleContext,
  usePalette,
} from "./context";
import type { Track } from "./style";

const INLINE = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "br",
  "code",
  "em",
  "i",
  "kbd",
  "mark",
  "q",
  "s",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "time",
  "u",
  "var",
  "wbr",
]);

/** The tag a page wrote, for an element this runtime drew from one. */
export function tagOf(node: ReactNode): string | null {
  if (!isValidElement(node)) return null;
  const { type } = node;
  if (typeof type === "string") return type;
  return typeof type === "function" &&
    "tag" in type &&
    typeof type.tag === "string"
    ? type.tag
    : null;
}

function propsOf(node: ReactElement): {
  readonly children?: ReactNode;
  readonly className?: unknown;
} {
  return typeof node.props === "object" && node.props !== null
    ? node.props
    : {};
}

const isFragment = (node: ReactElement): boolean =>
  node.type === ReactFragment ||
  (typeof node.type === "function" && "fragment" in node.type);

/**
 * Children in order, with nested lists and fragments opened. Every element
 * keeps a key from its place, so one that comes or goes never moves the state
 * of the ones after it.
 */
export function flatten(children: ReactNode): readonly ReactNode[] {
  if (typeof children !== "object" || children === null)
    return opened(children);
  const held = flat.get(children);
  if (held !== undefined) return held;
  const items = opened(children);
  flat.set(children, items);
  flat.set(items, items);
  return items;
}

/** One element asks for its children in order several times as it is drawn. */
const flat = new WeakMap<object, readonly ReactNode[]>();

function opened(children: ReactNode): readonly ReactNode[] {
  return Children.toArray(children).flatMap((child) => {
    if (typeof child === "string" && child.length === 0) return [];
    if (!isValidElement(child) || !isFragment(child)) return [child];
    return flatten(propsOf(child).children).map((inner) =>
      isValidElement(inner)
        ? cloneElement(inner, { key: `${child.key}/${inner.key}` })
        : inner,
    );
  });
}

/** Whether `node` flows inside a line of text. */
function flows(node: ReactNode): boolean {
  if (typeof node === "string" || typeof node === "number") return true;
  if (typeof node === "bigint") return true;
  const tag = tagOf(node);
  if (tag === null || !INLINE.has(tag) || !isValidElement(node)) return false;
  const { className } = propsOf(node);
  return !(
    typeof className === "string" &&
    /(?:^|\s)(?:block|flex|inline-flex|grid|absolute|sr-only)(?:\s|$)/.test(
      className,
    )
  );
}

/** In a line of text a component draws as part of it, as a link does. */
export const joins = (node: ReactNode): boolean =>
  flows(node) || (isValidElement(node) && tagOf(node) === null);

const isWords = (node: ReactNode): boolean =>
  typeof node === "string" || typeof node === "number";

/** Whether these children are one run of text and nothing else. */
export function isRun(children: readonly ReactNode[]): boolean {
  return children.length > 0 && children.every(flows);
}

export function hasWords(children: readonly ReactNode[]): boolean {
  return children.some(isWords);
}

/** The lines `node` shows, as far as they can be read without drawing it. */
export function linesOf(node: ReactNode): string[] {
  const lines: string[] = [];
  let line = "";
  const close = () => {
    const words = line.replace(/\s+/g, " ").trim();
    line = "";
    if (words.length > 0) lines.push(words);
  };
  for (const child of flatten(node)) {
    if (flows(child)) {
      line += isWords(child) ? String(child) : wordsOf(child);
      continue;
    }
    close();
    if (isValidElement(child)) lines.push(...linesOf(propsOf(child).children));
  }
  close();
  return lines;
}

/** The words `node` shows, as far as they can be read without drawing it. */
export function wordsOf(node: ReactNode): string {
  return flatten(node)
    .map((child) => {
      if (isWords(child)) return String(child);
      if (!isValidElement(child)) return "";
      const { children, className } = propsOf(child);
      if (typeof className === "string" && /\bsr-only\b/.test(className))
        return "";
      return wordsOf(children);
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function find<T>(
  nodes: readonly ReactNode[],
  read: (type: unknown) => T | undefined,
): T | undefined {
  for (const node of nodes) {
    if (!isValidElement(node)) continue;
    const found =
      read(node.type) ?? find(flatten(propsOf(node).children), read);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The first icon among these children, as the system symbol it draws. */
export function symbolIn(nodes: readonly ReactNode[]): SFSymbol | undefined {
  return find(nodes, (type) =>
    typeof type === "function" && "symbol" in type
      ? iconSymbols.get(type)
      : undefined,
  );
}

/** The symbol of each icon component, set as `icons.tsx` makes it. */
export const iconSymbols = new WeakMap<object, SFSymbol>();
/** Components that draw a spinner. */
export const spinners = new WeakSet<object>();

const spins = (type: unknown): true | undefined =>
  typeof type === "function" &&
  spinners.has(
    "native" in type && typeof type.native === "function" ? type.native : type,
  )
    ? true
    : undefined;

export const isSpinner = (node: ReactNode): boolean =>
  isValidElement(node) && spins(node.type) === true;
export const hasSpinner = (nodes: readonly ReactNode[]): boolean =>
  find(nodes, spins) === true;

export const BASE_TEXT: TextStyle = { fontSize: 15, lineHeight: 20 };

/** A run of text in the style the elements above it asked for. */
export function Run({
  children,
  style,
  lines,
}: {
  children: ReactNode;
  style: TextStyle;
  lines: number | undefined;
}) {
  const inherited = useContext(TextStyleContext);
  const inText = useContext(InTextContext);
  const { colors } = usePalette();
  const collecting = useContext(CollectContext) !== null;
  if (collecting) return <Gathered items={flatten(children)} />;
  if (inText) return <Text style={style}>{children}</Text>;
  return (
    <InTextContext.Provider value>
      <Text
        numberOfLines={lines}
        style={[BASE_TEXT, { color: colors.text }, inherited, style, shrink]}
      >
        {children}
      </Text>
    </InTextContext.Provider>
  );
}
const shrink = { flexShrink: 1 } as const;
const none: TextStyle = {};

/**
 * Children for a native box. Native views hold text only inside a text view,
 * so each stretch of words becomes one; in a row every child stays its own
 * item, as in a flex box.
 */
export function Content({
  children,
  row,
  textual,
  lines,
  divided,
}: {
  children: ReactNode;
  row: boolean;
  /** The box is a line of text its page broke with a block of its own. */
  textual: boolean;
  lines: number | undefined;
  divided: boolean;
}) {
  const inText = useContext(InTextContext);
  const collector = useContext(CollectContext);
  const inRow = useContext(RowContext);
  if (inText) return <>{children}</>;
  const items = flatten(children);
  if (collector !== null) return <Gathered items={items} />;
  const drawn: { readonly key: string; readonly node: ReactNode }[] = [];
  let run: ReactNode[] = [];
  let before = "start";
  const close = () => {
    const held = run;
    run = [];
    if (held.every((node) => typeof node === "string" && !node.trim())) return;
    const key = `words-${before}`;
    before = key;
    drawn.push({
      key,
      node: (
        <Run style={none} lines={lines}>
          {held}
        </Run>
      ),
    });
  };
  for (const item of items) {
    if (row ? isWords(item) : textual ? joins(item) : flows(item)) {
      run.push(item);
      continue;
    }
    close();
    before =
      isValidElement(item) && item.key !== null ? item.key : `${before}+`;
    drawn.push({ key: before, node: item });
  }
  close();
  const body = drawn.map(({ key, node }, index) => (
    <ReactFragment key={key}>
      {divided && index > 0 && <Hairline />}
      {node}
    </ReactFragment>
  ));
  return row === inRow ? (
    <>{body}</>
  ) : (
    <RowContext.Provider value={row}>{body}</RowContext.Provider>
  );
}

/** How many columns `node` takes, by its own classes. */
function spanOf(node: ReactNode, columns: number): number {
  const className = isValidElement(node) ? propsOf(node).className : undefined;
  if (typeof className !== "string") return 1;
  const span = /(?:^|\s)col-span-(full|\d+)(?:\s|$)/.exec(className)?.[1];
  return span === undefined
    ? 1
    : span === "full"
      ? columns
      : Math.min(columns, Number(span));
}

interface Columns {
  readonly tracks: readonly Track[];
  readonly columnGap: ViewStyle["columnGap"];
  /** A child laid out in these columns takes a whole row. */
  readonly stack: () => void;
}

const ColumnsContext = createContext<Columns | null>(null);

/** Gives each child of the grid above a row of its own. */
export function useWholeRows(): void {
  const above = useContext(ColumnsContext);
  useLayoutEffect(() => above?.stack(), [above]);
}

/** One row of the grid above it, in that grid's columns. */
export function Subgrid(props: {
  children: ReactNode;
  box: ViewStyle;
  lines: number | undefined;
  divided: boolean;
}) {
  const above = useContext(ColumnsContext);
  useWholeRows();
  return (
    <Grid
      {...props}
      tracks={above?.tracks ?? ONE}
      box={{ ...props.box, columnGap: props.box.columnGap ?? above?.columnGap }}
    />
  );
}

const ONE: readonly Track[] = [{ grow: 1, width: undefined }];

/** The column `node` starts at, by its own classes, from 0. */
function startOf(node: ReactNode): number | null {
  const className = isValidElement(node) ? propsOf(node).className : undefined;
  if (typeof className !== "string") return null;
  const start = /(?:^|\s)col-start-(\d+)(?:\s|$)/.exec(className)?.[1];
  return start === undefined ? null : Number(start) - 1;
}

/** Children in the columns of a grid, a row at a time. */
export function Grid({
  children,
  tracks,
  box,
  lines,
  divided,
}: {
  children: ReactNode;
  tracks: readonly Track[];
  box: ViewStyle;
  lines: number | undefined;
  divided: boolean;
}) {
  const collecting = useContext(CollectContext) !== null;
  const [stacked, setStacked] = useState(false);
  const stack = useCallback(() => setStacked(true), []);
  const columnGap = box.columnGap ?? box.gap;
  const columns = useMemo(
    () => ({ tracks, columnGap, stack }),
    [tracks, columnGap, stack],
  );
  const items = flatten(children);
  if (collecting) return <Gathered items={items} />;
  const rows: {
    readonly node: ReactNode;
    readonly at: number;
    readonly span: number;
  }[][] = [];
  let next = tracks.length;
  for (const node of items) {
    const start = stacked ? 0 : startOf(node);
    const span = stacked
      ? tracks.length
      : Math.min(spanOf(node, tracks.length), tracks.length - (start ?? 0));
    const at = start ?? next;
    if (at < next || at + span > tracks.length || rows.length === 0) {
      rows.push([]);
      next = 0;
    }
    rows[rows.length - 1]?.push({ node, at: start ?? next, span });
    next = (start ?? next) + span;
  }
  return (
    <ColumnsContext.Provider value={columns}>
      {rows.map((cells) => {
        const last = cells[cells.length - 1];
        const key =
          isValidElement(cells[0]?.node) && cells[0].node.key !== null
            ? cells[0].node.key
            : `row-${rows.indexOf(cells)}`;
        const open =
          last === undefined ? [] : tracks.slice(last.at + last.span);
        return (
          <ReactFragment key={key}>
            {divided && cells !== rows[0] && <Hairline />}
            <View
              style={{
                flexDirection: "row",
                alignSelf: "stretch",
                columnGap,
                alignItems: box.alignItems,
              }}
            >
              {cells.map(({ node, at, span }, index) => {
                const before = cells[index - 1];
                const skipped = tracks.slice(
                  before === undefined ? 0 : before.at + before.span,
                  at,
                );
                return (
                  <ReactFragment key={at}>
                    {skipped.length > 0 && <View style={cellStyle(skipped)} />}
                    <View style={cellStyle(tracks.slice(at, at + span))}>
                      <Content
                        row={false}
                        textual={false}
                        lines={lines}
                        divided={false}
                      >
                        {node}
                      </Content>
                    </View>
                  </ReactFragment>
                );
              })}
              {open.some(({ grow }) => grow > 0) && (
                <View style={cellStyle(open)} />
              )}
            </View>
          </ReactFragment>
        );
      })}
    </ColumnsContext.Provider>
  );
}

function cellStyle(tracks: readonly Track[]): ViewStyle {
  const grow = tracks.reduce((sum, track) => sum + track.grow, 0);
  if (grow > 0) return { flexGrow: grow, flexShrink: 1, flexBasis: 0 };
  const width = tracks.length === 1 ? tracks[0]?.width : undefined;
  return width === undefined ? { flexShrink: 1 } : { width };
}

/** While a menu is read, only its items count; loose words make it a sheet. */
export function Gathered({ items }: { items: readonly ReactNode[] }) {
  const collector = useContext(CollectContext);
  const loose = hasWords(items);
  useEffect(() => {
    return loose ? collector?.enrich() : undefined;
  }, [collector, loose]);
  return <>{items.filter((item) => !isWords(item))}</>;
}

export function Hairline() {
  const { colors } = usePalette();
  return (
    <View
      style={{
        height: StyleSheet.hairlineWidth,
        alignSelf: "stretch",
        backgroundColor: colors.border,
      }}
    />
  );
}
