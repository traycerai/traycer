import Slider from "@expo/ui/community/slider";
import {
  ColorPicker,
  Host,
  List,
  Stepper,
  Text as NativeText,
} from "@expo/ui/swift-ui";
import { environment, labelsHidden } from "@expo/ui/swift-ui/modifiers";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Pressable, Text, View } from "react-native";
import { useAppearance } from "../../appearance";
import { Row, Symbol, useGrouped } from "../controls";

/** Puts one changed setting back. Nothing is drawn while it is unchanged. */
export function Revert({
  label,
  onPress,
}: {
  label: string;
  onPress: (() => void) | null;
}) {
  const { colors } = useAppearance();
  if (onPress === null) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Revert ${label}`}
      hitSlop={12}
      onPress={onPress}
    >
      <Symbol name="arrow.uturn.backward" size={16} color={colors.muted} />
    </Pressable>
  );
}

/** Marks a list row whose section holds a change. */
export function ChangedDot() {
  const { colors } = useAppearance();
  return (
    <View
      accessible
      accessibilityLabel="Changed"
      style={{
        width: 8,
        height: 8,
        borderRadius: 4,
        backgroundColor: colors.accent,
      }}
    />
  );
}

/** A number with the system stepper. */
export function NumberRow({
  label,
  detail,
  value,
  unit,
  min,
  max,
  anchor,
  onChange,
  onRevert,
}: {
  label: string;
  detail: string | null;
  value: number;
  unit: string;
  min: number;
  max: number;
  anchor: string | null;
  onChange: (value: number) => void;
  onRevert: (() => void) | null;
}) {
  const { dark } = useAppearance();
  return (
    <Row
      label={label}
      detail={detail ?? undefined}
      value={`${value} ${unit}`}
      anchor={anchor}
    >
      <Revert label={label} onPress={onRevert} />
      <Host matchContents colorScheme={dark ? "dark" : "light"}>
        <Stepper
          label={label}
          value={value}
          step={1}
          min={min}
          max={max}
          onValueChange={onChange}
          modifiers={[labelsHidden()]}
        />
      </Host>
    </Row>
  );
}

const REST_MS = 150;

/**
 * What a row shows while its control is dragged. Sending each step on would
 * redraw the whole app, so `send` hears a value once it has rested.
 */
function useDragged<T>(
  value: T,
  send: (value: T) => void,
): readonly [T, (next: T) => void] {
  const [held, setHeld] = useState<{
    readonly value: T;
    /** What the row was given when this was set. */
    readonly over: T;
    readonly sent: boolean;
  } | null>(null);
  if (held !== null && held.over !== value)
    setHeld(held.sent ? null : { ...held, over: value });
  const latest = useRef(send);
  const waiting = useRef<{
    readonly value: T;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  useLayoutEffect(() => {
    latest.current = send;
  });
  const flush = useCallback(() => {
    const due = waiting.current;
    if (due === null) return;
    clearTimeout(due.timer);
    waiting.current = null;
    setHeld((old) => old && { ...old, sent: true });
    latest.current(due.value);
  }, []);
  // Before the page's own passive cleanup, which may undo what was tried.
  useLayoutEffect(() => flush, [flush]);
  const drag = (next: T) => {
    if (waiting.current !== null) clearTimeout(waiting.current.timer);
    waiting.current = { value: next, timer: setTimeout(flush, REST_MS) };
    setHeld({ value: next, over: value, sent: false });
  };
  return [held === null ? value : held.value, drag];
}

/** A percentage on the system slider, under its label. */
export function SliderRow({
  label,
  detail,
  value,
  min,
  max,
  ends,
  anchor,
  onChange,
  onRevert,
}: {
  label: string;
  detail: string | null;
  value: number;
  min: number;
  max: number;
  /** Words under the two ends of the track. */
  ends: readonly [string, string] | null;
  anchor: string | null;
  onChange: (value: number) => void;
  onRevert: (() => void) | null;
}) {
  const { colors } = useAppearance();
  const [shown, drag] = useDragged(value, onChange);
  return (
    <Row
      label={label}
      anchor={anchor}
      value={`${shown}%`}
      detail={
        <View style={{ gap: 6 }}>
          {detail !== null && <Detail>{detail}</Detail>}
          <Slider
            accessibilityLabel={label}
            value={shown}
            minimumValue={min}
            maximumValue={max}
            step={1}
            minimumTrackTintColor={colors.primary}
            onValueChange={(next) => {
              const step = Math.round(next);
              if (step !== shown) drag(step);
            }}
            style={{ height: 36 }}
          />
          {ends !== null && (
            <View
              style={{ flexDirection: "row", justifyContent: "space-between" }}
            >
              <Detail>{ends[0]}</Detail>
              <Detail>{ends[1]}</Detail>
            </View>
          )}
        </View>
      }
    >
      <Revert label={label} onPress={onRevert} />
    </Row>
  );
}

function Detail({ children }: { children: ReactNode }) {
  const { colors } = useAppearance();
  return (
    <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 18 }}>
      {children}
    </Text>
  );
}

/** A color with the system color well. */
export function ColorRow({
  label,
  name,
  value,
  onChange,
}: {
  label: string;
  /** What the color well is called on its own. */
  name: string;
  value: string;
  onChange: (color: string) => void;
}) {
  const [shown, drag] = useDragged(value, onChange);
  return (
    <Row label={label}>
      <Host matchContents>
        <ColorPicker
          label={name}
          selection={shown}
          supportsOpacity={false}
          onSelectionChange={(next) => {
            const color = next.slice(0, 7);
            if (color !== shown) drag(color);
          }}
          modifiers={[labelsHidden()]}
        />
      </Host>
    </Row>
  );
}

export interface OrderedItem {
  readonly id: string;
  readonly label: string;
}

/**
 * A page that sets a list's order with the system's drag handles. It holds
 * the order it was opened with and reports each move.
 */
export function ReorderPage({
  items,
  onMove,
}: {
  items: readonly OrderedItem[];
  onMove: (id: string, toIndex: number) => void;
}) {
  const { dark } = useAppearance();
  const { page } = useGrouped();
  const [order, setOrder] = useState(items);
  return (
    <Host
      colorScheme={dark ? "dark" : "light"}
      style={{ flex: 1, backgroundColor: page }}
    >
      <List modifiers={[environment("editMode", "active")]}>
        <List.ForEach
          data={order}
          keyExtractor={(item) => item.id}
          recycling={false}
          onMove={([from], destination) => {
            const moved = from === undefined ? undefined : order[from];
            if (moved === undefined || from === undefined) return;
            const to = destination > from ? destination - 1 : destination;
            if (to === from) return;
            const next = order.filter((item) => item.id !== moved.id);
            next.splice(to, 0, moved);
            setOrder(next);
            onMove(moved.id, to);
          }}
        >
          {({ item }) => <NativeText>{item.label}</NativeText>}
        </List.ForEach>
      </List>
    </Host>
  );
}
