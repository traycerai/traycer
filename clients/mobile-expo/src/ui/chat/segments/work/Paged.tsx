import {
  type ComponentRef,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { StyleSheet, View } from "react-native";
import { useAppearance } from "../../../appearance";
import { useTranscript } from "../context";
import { More } from "./parts";
import { useLanding } from "./store";

/** What is drawn of a list: `to` is null while it follows the end. */
interface Page {
  readonly from: number;
  readonly to: number | null;
}

/**
 * Part of a list inside one row of the transcript, with a line at each end
 * for the rest: a run or a helper can hold hundreds of steps. What a search
 * or a link lands on is paged in, and marked for a moment.
 */
export function Paged<T>({
  items,
  idOf,
  size,
  fromEnd,
  children,
}: {
  items: readonly T[];
  idOf: (item: T, index: number) => string;
  size: number;
  fromEnd: boolean;
  children: (item: T) => ReactNode;
}) {
  const { holdPlace, revealPart } = useTranscript();
  const { colors } = useAppearance();
  const [page, setPage] = useState<Page | null>(
    fromEnd ? null : { from: 0, to: size },
  );
  const landing = useLanding(({ path }) =>
    items.some((item, index) => path.has(idOf(item, index))),
  );
  const until = (end: number) => (fromEnd && end >= items.length ? null : end);
  const from = page?.from ?? Math.max(0, items.length - size);
  const to = Math.min(items.length, page?.to ?? items.length);
  const at =
    landing === null
      ? -1
      : items.findIndex((item, index) => landing.path.has(idOf(item, index)));
  if (at !== -1 && (at < from || at >= to))
    setPage({ from: Math.max(0, at - 2), to: until(at + size - 2) });
  const later = items.length - to;
  const landed = useRef<ComponentRef<typeof View>>(null);
  const found = at !== -1 && idOf(items[at], at) === landing?.blockId;
  useEffect(() => {
    if (found && landed.current !== null) revealPart(landed.current);
  }, [found, landing, revealPart]);
  const turn = (next: Page) => {
    holdPlace();
    setPage(next);
  };
  return (
    <>
      {from > 0 ? (
        <More
          label={`Show ${Math.min(size, from)} earlier of ${from}`}
          onPress={() =>
            turn({ from: Math.max(0, from - size), to: page?.to ?? null })
          }
        />
      ) : null}
      {items.slice(from, to).map((item, index) => {
        const id = idOf(item, from + index);
        return (
          <View
            key={id}
            ref={landing?.blockId === id ? landed : undefined}
            style={
              landing?.blockId === id && [
                styles.landed,
                { backgroundColor: colors.selected },
              ]
            }
          >
            {children(item)}
          </View>
        );
      })}
      {later > 0 ? (
        <More
          label={`Show ${Math.min(size, later)} more of ${later}`}
          onPress={() => turn({ from, to: until(to + size) })}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  landed: { borderRadius: 8, marginHorizontal: -6, paddingHorizontal: 6 },
});
