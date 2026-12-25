import {
  useImperativeHandle,
  useRef,
  useState,
  type Key,
  type ReactNode,
  type Ref,
} from "react";
import {
  ScrollView,
  View,
  useWindowDimensions,
  type ScrollViewInstance,
} from "react-native";

const PAGE = 30;

type Place = number | { readonly index: number | "LAST" };

const indexOf = (place: Place | undefined, count: number): number => {
  const index = typeof place === "object" ? place.index : (place ?? 0);
  return index === "LAST" ? Math.max(0, count - 1) : index;
};

export interface VirtuosoHandle {
  scrollToIndex(place: Place): void;
  scrollIntoView(place: { readonly index: number }): void;
}

/** A long list that draws its rows a screen at a time, as it is scrolled. */
export function Virtuoso({
  ref,
  totalCount,
  itemContent,
  computeItemKey,
  initialTopMostItemIndex,
  "aria-label": label,
}: {
  readonly ref?: Ref<VirtuosoHandle>;
  readonly totalCount: number;
  readonly itemContent: (index: number) => ReactNode;
  readonly computeItemKey: (index: number) => Key;
  readonly initialTopMostItemIndex?: Place;
  readonly "aria-label"?: string;
}) {
  const { height } = useWindowDimensions();
  const scroll = useRef<ScrollViewInstance>(null);
  const wanted = useRef<number | null>(
    indexOf(initialTopMostItemIndex, totalCount) || null,
  );
  const places = useRef(new Map<number, number>());
  const [drawn, setDrawn] = useState(PAGE + (wanted.current ?? 0));
  const reach = (index: number) => {
    const y = places.current.get(index);
    if (y !== undefined) {
      scroll.current?.scrollTo({ y: Math.max(0, y - 88), animated: false });
      return;
    }
    wanted.current = index;
    setDrawn((count) => Math.max(count, index + PAGE));
  };
  useImperativeHandle(ref, () => ({
    scrollToIndex: (place) => reach(indexOf(place, totalCount)),
    scrollIntoView: ({ index }) => reach(index),
  }));
  return (
    <ScrollView
      ref={scroll}
      accessibilityLabel={label}
      accessibilityRole="list"
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
      scrollEventThrottle={64}
      onScroll={({ nativeEvent }) => {
        const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
        const left =
          contentSize.height - contentOffset.y - layoutMeasurement.height;
        if (left < layoutMeasurement.height && drawn < totalCount)
          setDrawn(drawn + PAGE);
      }}
      style={{ maxHeight: height * 0.5, flexGrow: 0 }}
    >
      {Array.from({ length: Math.min(drawn, totalCount) }, (_, index) => (
        <View
          key={computeItemKey(index)}
          onLayout={({ nativeEvent }) => {
            places.current.set(index, nativeEvent.layout.y);
            if (wanted.current !== index) return;
            wanted.current = null;
            reach(index);
          }}
        >
          {itemContent(index)}
        </View>
      ))}
    </ScrollView>
  );
}
