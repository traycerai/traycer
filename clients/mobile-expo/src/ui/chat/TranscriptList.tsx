import { KeyboardAwareLegendList } from "@legendapp/list/keyboard";
import type { LegendListRef } from "@legendapp/list/react-native";
import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type Ref,
} from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { Thread } from "../../client";
import { useAppearance } from "../appearance";
import { AppText } from "../parts";
import { AuthorsProvider } from "./segments/authors";
import { AnswerPlacements } from "./segments/cards/placements";
import {
  ReactionsProvider,
  useLiveTranscript,
  useTranscript,
  useTranscriptState,
} from "./segments/context";
import { chatMoved } from "./segments/cards/clearance";
import type { ListItem } from "./segments/items";
import { Landing, markLanded } from "./segments/landing";
import { leavePlace, placeOf, type Place } from "./segments/reading-place";
import { CurrentRow, ItemSourceProvider } from "./segments/rows/CurrentRow";
import { placeholderHeight } from "./segments/rows/PlaceholderRow";
import { FoldToggle } from "./segments/rows/Dividers";
import { HistoryNotice } from "./segments/rows/HistoryNotice";
import { Introduction } from "./segments/rows/Introduction";
import { UnseenChip } from "./segments/rows/UnseenChip";
import { WorkingLine } from "./segments/rows/WorkingLine";
import { hideTime } from "./segments/shown-time";
import { useItems } from "./segments/use-items";
import { showWork, workPlaceOf } from "./segments/work/find";
import { useSession } from "./segments/work/session";
import { useScope, type ListControl } from "./TranscriptScope";

export interface TranscriptHandle {
  scrollToLatest(animated: boolean): void;
  /** False when the chat no longer has it. */
  goTo(target: ChatTranscriptJumpTarget): Promise<boolean>;
}

interface Props {
  handle: Ref<TranscriptHandle>;
  /** Room for what floats over the list's top and bottom edges. */
  topInset: number;
  bottomInset: number;
  /** Called only when it changes. */
  onNearEnd: (near: boolean) => void;
  /** Messages that arrived below since the reader left the end. */
  onUnseen: (count: number) => void;
  onScrollBegin: () => void;
}

export function TranscriptList(props: Props) {
  const { thread, people } = useScope();
  const { chat } = useTranscript();
  const [notice, setNotice] = useState(0);
  if (thread === null) return <Waiting />;
  const { topInset } = props;
  return (
    <>
      <LiveList
        key={chat.id}
        {...props}
        topInset={topInset + notice}
        thread={thread}
      />
      <HistoryNotice people={people} top={topInset} onHeight={setNotice} />
    </>
  );
}

const GAP = 8;
/** Within this of the end the reader counts as being there. */
const NEAR = 96;
const AWAY = 132;
const FOLLOW = {
  animated: false,
  on: { dataChange: true, itemLayout: true, layout: true, footerLayout: true },
} as const;
const KEEP = { data: true, size: true } as const;

const keyOf = (item: ListItem) => item.key;
const typeOf = (item: ListItem) => item.kind;
/** How far the end of the messages is below the screen. */
const beyond = (list: LegendListRef | null) => {
  if (list === null) return 0;
  const { contentLength, scroll, scrollLength } = list.getState();
  return contentLength - scroll - scrollLength;
};
const fixedSize = (item: ListItem) =>
  item.kind === "placeholder" ? placeholderHeight(item.entry) : undefined;
const renderItem = ({ item }: { item: ListItem }) => (
  <View style={styles.item}>
    <Landing id={item.key} />
    <CurrentRow place={item} />
  </View>
);

function LiveList({
  thread,
  handle,
  topInset,
  bottomInset,
  onNearEnd,
  onUnseen,
  onScrollBegin,
}: Props & { thread: Thread }) {
  const { computer, taskId, chat } = useTranscript();
  const { focused } = useTranscriptState();
  const { people, list: control, items: drawn } = useScope();
  const live = useLiveTranscript();
  const safe = useSafeAreaInsets();
  const list = useRef<LegendListRef>(null);
  const laid = useItems({ thread, computer, taskId, chat, focused, people });
  const { items, places, layout, reactions, placements } = laid;
  const { records, doing, cut, toggleFold, unfoldFor } = laid;
  const { earlier } = records;
  const loaded = useSession((state) => state.snapshotLoaded) ?? false;

  const place = `${taskId}\n${chat.id}\n${focused}`;
  const [left] = useState(() => placeOf(place));
  const [start] = useState(() => {
    const index = left === null ? -1 : indexOf(items, left);
    return left === null || index < 0 ? null : { index, viewOffset: left.y };
  });
  const [following, setFollowing] = useState(left === null);
  const near = useRef(left === null);
  const dragging = useRef(false);
  const latest = useRef({ items, reactions, place, following });
  useLayoutEffect(() => {
    latest.current = { items, reactions, place, following };
  });

  useLayoutEffect(() => drawn.set(items), [drawn, items]);

  // Room for the message field, changed without laying the list out again.
  const inset = useSharedValue(bottomInset);
  useEffect(() => {
    inset.set(bottomInset);
    list.current?.reportContentInset({ bottom: bottomInset });
  }, [bottomInset, inset]);

  const lastSeen = useRef<string | null>(null);
  const settle = useCallback(
    (next: boolean) => {
      if (near.current === next) return;
      near.current = next;
      lastSeen.current = next
        ? null
        : (latest.current.items.at(-1)?.key ?? null);
      onNearEnd(next);
      if (next) onUnseen(0);
    },
    [onNearEnd, onUnseen],
  );
  useEffect(() => {
    if (lastSeen.current === null) return;
    const from = places.findLastIndex(({ key }) => key === lastSeen.current);
    onUnseen(
      places
        .slice(from + 1)
        .filter(
          (item) =>
            item.kind === "reply" ||
            item.kind === "person" ||
            (item.kind === "prose" && item.first),
        ).length,
    );
  }, [onUnseen, places]);

  // Where the reader is: the first message below the header, and how far down
  // the screen it stands.
  const head = useRef(0);
  const top = useRef<{ readonly item: ListItem; readonly y: number } | null>(
    null,
  );
  const mark = useCallback(() => {
    const state = list.current?.getState();
    if (state === undefined) return;
    const above = topInset + GAP + head.current - state.scroll;
    for (let index = state.start; index <= state.end; index++) {
      const item = latest.current.items.at(index);
      const y = (state.positionAtIndex(index) ?? 0) + above;
      if (item === undefined) return;
      if (!staysPut(item) || y + state.sizeAtIndex(index) <= topInset) continue;
      top.current = { item, y };
      return;
    }
  }, [topInset]);

  // Where the New line stands from the screen, until the reader has seen it.
  const fresh = useMemo(
    () => places.findLast((item) => item.kind === "new"),
    [places],
  );
  const freshRow = fresh?.rowId ?? null;
  const [freshSide, setFreshSide] = useState<"above" | "below" | null>(null);
  const reached = useRef<string | null>(null);
  const locate = useCallback(() => {
    const state = list.current?.getState();
    if (state === undefined) return;
    if (freshRow === null || reached.current === freshRow) {
      setFreshSide(null);
      return;
    }
    const index = latest.current.items.findLastIndex(
      ({ kind }) => kind === "new",
    );
    const y = (state.positionAtIndex(index) ?? 0) + head.current + GAP;
    const above = y < state.scroll;
    const below = y > state.scroll + state.scrollLength - topInset;
    if (!above && !below) reached.current = freshRow;
    setFreshSide(above ? "above" : below ? "below" : null);
  }, [freshRow, topInset]);

  // The store loads the bodies of the rows on screen, by their ordinals.
  const reported = useRef("");
  const report = useCallback(() => {
    const state = list.current?.getState();
    if (state === undefined || earlier === "loading") return;
    const range = ordinals(latest.current.items, state.start, state.end + 1);
    const key = JSON.stringify(range);
    if (key === reported.current) return;
    reported.current = key;
    thread.session.store.getState().reportVisibleTranscriptRange(range);
  }, [earlier, thread]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reportSoon = useCallback(() => {
    timer.current ??= setTimeout(() => {
      timer.current = null;
      mark();
      locate();
      report();
      chatMoved(chat.id);
    }, 80);
  }, [chat.id, locate, mark, report]);
  useEffect(reportSoon, [places, reportSoon]);
  useEffect(() => {
    // Reading an earlier page reports a range of its own.
    if (earlier === "loading") reported.current = "";
  }, [earlier]);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      thread.session.store.getState().reportVisibleTranscriptRange(null);
    },
    [thread],
  );

  // An older computer sends no index, only one page before the last.
  const pages = useRef(0);
  const loadEarlier = useCallback(() => {
    if (earlier !== "available" || pages.current >= 4) return;
    pages.current++;
    thread.loadEarlier?.();
  }, [earlier, thread]);
  useEffect(() => {
    // A page of nothing but work draws no bubble in Focused: read on.
    if (earlier !== "available") return;
    const state = list.current?.getState();
    if (places.length === 0 || (state?.isNearStart && !near.current))
      loadEarlier();
  }, [earlier, loadEarlier, places]);

  const retry = useCallback(() => {
    pages.current = 0;
    thread.loadEarlier?.();
  }, [thread]);

  const wanted = useRef<Wanted | null>(start === null ? left : null);
  const landing = useRef(Promise.resolve());
  const lookup = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** What was asked for that this view turned out not to draw. */
  const undrawn = useRef<Wanted | null>(null);
  const seek = useCallback(() => {
    const want = wanted.current;
    const state = list.current?.getState();
    if (want === null || state === undefined) return;
    const rows = latest.current.items;
    const exact = indexOf(rows, want);
    const index =
      exact < 0 && want === undrawn.current
        ? nearestTo(rows, want.rowId, live.get().messages)
        : exact;
    if (index < 0) {
      if (unfoldFor(want.rowId)) return;
      if (want.y === null || !loaded || rows.length === 0) return;
      // The place kept from last time is no longer in the chat.
      wanted.current = null;
      setFollowing(true);
      settle(true);
      void list.current?.scrollToEnd({ animated: false });
      return;
    }
    wanted.current = null;
    setFollowing(false);
    const inside = want.y === null ? insideOf(rows[index], want.blockId) : null;
    if (inside !== null) showWork(chat.id, inside);
    landing.current =
      list.current?.scrollToIndex({
        index,
        animated: want.y === null && Math.abs(index - state.start) < 30,
        viewPosition: want.y === null ? 0.3 : 0,
        viewOffset: want.y ?? 0,
      }) ?? landing.current;
    if (want.y === null) {
      settle(index >= rows.length - 2);
      if (inside === null) markLanded(rows[index].key);
    }
  }, [chat.id, loaded, settle, live, unfoldFor]);
  useEffect(seek, [items, seek]);

  const goTo = useCallback(
    async (target: ChatTranscriptJumpTarget) => {
      const rowId = await thread.locate(target);
      if (rowId === null) return false;
      wanted.current = {
        key: null,
        rowId,
        blockId: target.kind === "block" ? target.blockId : null,
        y: null,
      };
      seek();
      // This view may not draw it, and the row it is read into comes a frame
      // later: then the closest message has to do.
      const asked = wanted.current;
      if (asked !== null) {
        if (lookup.current !== null) clearTimeout(lookup.current);
        lookup.current = setTimeout(() => {
          lookup.current = null;
          undrawn.current = asked;
          seek();
        }, 400);
      }
      return true;
    },
    [seek, thread],
  );
  useEffect(
    () => () => {
      if (lookup.current !== null) clearTimeout(lookup.current);
    },
    [],
  );
  const arriving = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (arriving.current !== null) clearTimeout(arriving.current);
    },
    [],
  );
  const scrollToLatest = useCallback(
    (animated: boolean) => {
      wanted.current = null;
      setFollowing(true);
      settle(true);
      const screens =
        beyond(list.current) / (list.current?.getState().scrollLength ?? 1);
      void list.current?.scrollToEnd({ animated: animated && screens < 3 });
      // Rows measured on the way can stop an animated scroll early.
      if (arriving.current !== null) clearTimeout(arriving.current);
      arriving.current = setTimeout(() => {
        arriving.current = null;
        if (near.current && !dragging.current && beyond(list.current) > 1)
          void list.current?.scrollToEnd({ animated: false });
      }, 450);
    },
    [settle],
  );
  useImperativeHandle(handle, () => ({ scrollToLatest, goTo }), [
    goTo,
    scrollToLatest,
  ]);

  // Changing the view keeps the reader at the message they were on.
  const shownFocused = useRef(focused);
  useLayoutEffect(() => {
    if (shownFocused.current === focused) return;
    shownFocused.current = focused;
    if (near.current || top.current === null) return;
    wanted.current = placeAt(top.current.item, top.current.y);
    seek();
  }, [focused, seek]);

  const revealPart = useCallback(
    async (part: ComponentRef<typeof View>) => {
      await landing.current;
      if (dragging.current) return;
      list.current
        ?.getNativeScrollRef()
        .measureInWindow((_x: number, listTop: number) =>
          part.measureInWindow((_left, partTop, _width, height) => {
            const state = list.current?.getState();
            if (state === undefined || height === 0) return;
            const above = partTop - listTop - topInset - GAP;
            const below =
              partTop -
              listTop +
              height +
              GAP -
              state.scrollLength +
              bottomInset;
            const by = above < 0 ? above : Math.min(Math.max(0, below), above);
            if (Math.abs(by) < 1) return;
            setFollowing(false);
            void list.current?.scrollToOffset({
              offset: state.scroll + by,
              animated: true,
            });
          }),
        );
    },
    [bottomInset, topInset],
  );

  const pausing = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const hold: ListControl = {
      goTo,
      scrollToRow: (rowId) => {
        wanted.current = { key: null, rowId, blockId: null, y: null };
        seek();
      },
      showItem: (key) => {
        const item = latest.current.items.find((entry) => entry.key === key);
        if (item === undefined) return;
        const { rowId } = item;
        wanted.current = { key, rowId, blockId: null, y: null };
        seek();
      },
      // At the end the list would follow the row's new bottom edge down.
      holdPlace: () => {
        if (!latest.current.following) return;
        setFollowing(false);
        if (pausing.current !== null) clearTimeout(pausing.current);
        pausing.current = setTimeout(() => {
          pausing.current = null;
          setFollowing(beyond(list.current) <= NEAR);
        }, 450);
      },
      revealPart: (part) => void revealPart(part),
      reactions: () => latest.current.reactions,
    };
    control.current = hold;
    return () => {
      if (control.current === hold) control.current = null;
      if (pausing.current !== null) clearTimeout(pausing.current);
    };
  }, [control, goTo, revealPart, seek]);

  const onFold = useCallback(() => {
    control.current?.holdPlace();
    toggleFold();
  }, [control, toggleFold]);

  // The place is kept for the next time this chat opens on this phone. A
  // layout effect, because the list is gone by the time an effect is undone.
  useLayoutEffect(() => {
    return () => {
      mark();
      leavePlace(
        latest.current.place,
        near.current || top.current === null
          ? null
          : placeAt(top.current.item, top.current.y),
      );
    };
  }, [mark]);

  const distance = useRef(0);
  const onScroll = useCallback(() => {
    distance.current = beyond(list.current);
    if (dragging.current) {
      if (distance.current <= NEAR) settle(true);
      else if (distance.current >= AWAY) settle(false);
    }
    reportSoon();
  }, [reportSoon, settle]);
  const beginDrag = useCallback(() => {
    dragging.current = true;
    pages.current = 0;
    wanted.current = null;
    setFollowing(false);
    hideTime();
    onScrollBegin();
  }, [onScrollBegin]);
  const finishDrag = useCallback(() => {
    // A resize also ends a scroll. Only the reader's own can stop following.
    if (!dragging.current) return;
    dragging.current = false;
    const there = distance.current <= NEAR;
    settle(there);
    setFollowing(there);
    report();
  }, [report, settle]);
  const endDrag = useCallback(
    ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (Math.abs(nativeEvent.velocity?.y ?? 0) < 0.05) finishDrag();
    },
    [finishDrag],
  );

  const content = useMemo(
    () => [styles.content, { paddingTop: topInset + GAP }],
    [topInset],
  );
  const leaveEnd = useCallback(() => {
    setFollowing(false);
    settle(false);
  }, [settle]);
  // Held, so an update that only changes a row on screen passes the list by.
  const messages = useMemo(
    () => (
      <KeyboardAwareLegendList<ListItem>
        ref={list}
        data={places}
        keyExtractor={keyOf}
        getItemType={typeOf}
        getFixedItemSize={fixedSize}
        renderItem={renderItem}
        estimatedItemSize={88}
        drawDistance={500}
        recycleItems={false}
        initialScrollAtEnd={start === null}
        initialScrollIndex={start ?? undefined}
        alignItemsAtEnd={focused}
        maintainScrollAtEnd={following ? FOLLOW : false}
        maintainVisibleContentPosition={KEEP}
        contentInsetEndAdjustment={inset}
        keyboardLiftBehavior="whenAtEnd"
        keyboardOffset={safe.bottom}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        contentContainerStyle={content}
        scrollIndicatorInsets={{ top: topInset }}
        ListHeaderComponent={
          <View
            onLayout={({ nativeEvent }) => {
              head.current = nativeEvent.layout.height;
            }}
          >
            <Head
              earlier={earlier}
              intro={loaded && earlier === null && places.length > 0}
              onRetry={retry}
            />
          </View>
        }
        ListEmptyComponent={
          loaded && earlier === null ? <Introduction empty /> : <Waiting />
        }
        ListFooterComponent={<WorkingLine doing={doing} />}
        onStartReached={loadEarlier}
        onScroll={onScroll}
        onScrollBeginDrag={beginDrag}
        onScrollEndDrag={endDrag}
        onMomentumScrollEnd={finishDrag}
        onScrollToTop={leaveEnd}
      />
    ),
    [
      beginDrag,
      content,
      doing,
      earlier,
      endDrag,
      finishDrag,
      focused,
      following,
      inset,
      loadEarlier,
      loaded,
      onScroll,
      places,
      retry,
      safe.bottom,
      start,
      topInset,
    ],
  );
  return (
    <ItemSourceProvider value={layout}>
      <ReactionsProvider value={reactions}>
        <AnswerPlacements.Provider value={placements}>
          <FoldToggle.Provider value={onFold}>
            <AuthorsProvider items={places} cut={cut}>
              {messages}
              {fresh !== undefined && freshSide !== null && (
                <UnseenChip
                  count={fresh.count}
                  more={fresh.more}
                  side={freshSide}
                  top={topInset + GAP}
                  onPress={() => control.current?.showItem(fresh.key)}
                />
              )}
            </AuthorsProvider>
          </FoldToggle.Provider>
        </AnswerPlacements.Provider>
      </ReactionsProvider>
    </ItemSourceProvider>
  );
}

interface Wanted {
  readonly key: string | null;
  readonly rowId: string;
  readonly blockId: string | null;
  /** Where on screen to put it without a sign, `null` to land on it. */
  readonly y: number | null;
}

/** The first item at or after a message that this view does not draw. */
function nearestTo(
  items: ReadonlyArray<ListItem>,
  rowId: string,
  messages: ReadonlyArray<ChatMessage>,
): number {
  const place = messages.findIndex(({ id }) => id === rowId);
  if (place < 0) return -1;
  const from = new Set(messages.slice(place).map(({ id }) => id));
  const index = items.findIndex(
    (item) => staysPut(item) && from.has(item.rowId),
  );
  return index < 0 ? items.length - 1 : index;
}

/** Whether an item is one of the chat's own, not a mark between them. */
function staysPut({ kind }: ListItem): boolean {
  return kind !== "time" && kind !== "new" && kind !== "setup";
}

function placeAt(item: ListItem, y: number): Place {
  return {
    key: item.key,
    rowId: item.rowId,
    blockId: "segment" in item ? item.segment.id : null,
    y,
  };
}

/** The item itself, else what shows the same step, else its message. */
function indexOf(
  items: ReadonlyArray<ListItem>,
  { key, rowId, blockId }: Pick<Wanted, "key" | "rowId" | "blockId">,
): number {
  const same = items.findIndex((item) => item.key === key);
  if (same >= 0) return same;
  const step = items.findIndex(
    (item) => "segment" in item && item.segment.id === blockId,
  );
  if (step >= 0) return step;
  const work = items.findIndex(
    (item) => item.rowId === rowId && insideOf(item, blockId) !== null,
  );
  return work >= 0
    ? work
    : items.findIndex((item) => item.rowId === rowId && staysPut(item));
}

/** Where a run of steps holds a block, or null when it does not. */
function insideOf(item: ListItem, blockId: string | null) {
  return item.kind === "work" && blockId !== null
    ? workPlaceOf(item.item, blockId)
    : null;
}

/** The transcript rows between two places in the list, as the store counts. */
function ordinals(
  items: ReadonlyArray<ListItem>,
  from: number,
  to: number,
): { readonly fromOrdinal: number; readonly toOrdinal: number } | null {
  let first: number | null = null;
  let last: number | null = null;
  for (const { ordinal } of items.slice(Math.max(0, from), to)) {
    if (ordinal === null) continue;
    first = first === null ? ordinal : Math.min(first, ordinal);
    last = last === null ? ordinal : Math.max(last, ordinal);
  }
  return first === null || last === null
    ? null
    : { fromOrdinal: first, toOrdinal: last + 1 };
}

const Head = memo(function Head({
  earlier,
  intro,
  onRetry,
}: {
  earlier: "available" | "loading" | "failed" | null;
  intro: boolean;
  onRetry: () => void;
}) {
  const { colors } = useAppearance();
  if (earlier === "failed")
    return (
      <Pressable
        accessibilityRole="button"
        onPress={onRetry}
        style={styles.head}
      >
        <AppText kind="subhead" tone="muted">
          Couldn’t load earlier messages. Try again
        </AppText>
      </Pressable>
    );
  if (earlier !== null)
    return (
      <View style={styles.head}>
        <ActivityIndicator
          color={colors.muted}
          accessibilityLabel="Loading earlier messages"
        />
      </View>
    );
  return intro ? <Introduction empty={false} /> : null;
});

function Waiting() {
  const { colors } = useAppearance();
  return (
    <View style={styles.waiting}>
      <ActivityIndicator
        color={colors.muted}
        accessibilityLabel="Loading messages"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 14, paddingBottom: 8 },
  item: { width: "100%" },
  head: { minHeight: 48, alignItems: "center", justifyContent: "center" },
  waiting: {
    flex: 1,
    minHeight: 220,
    alignItems: "center",
    justifyContent: "center",
  },
});
