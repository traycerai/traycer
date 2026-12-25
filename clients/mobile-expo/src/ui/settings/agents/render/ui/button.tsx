import { useContext, useMemo, type ReactNode, type Ref } from "react";
import { ActivityIndicator, Pressable, type ViewStyle } from "react-native";
import { ENTRY, CollectContext, useDeclared, useEnriches } from "../collect";
import {
  Content,
  symbolIn,
  flatten,
  hasSpinner,
  isSpinner,
  wordsOf,
} from "../content";
import {
  FormContext,
  InTextContext,
  RailContext,
  RowContext,
  TextStyleContext,
  useElementState,
  useInPlace,
  usePalette,
} from "../context";
import {
  ListRow,
  ROW_TEXT,
  accessibilityOf,
  dimmed,
  pressedBox,
  submits,
  useHeldPress,
  type ElementProps,
} from "../elements";
import { pageEvent, useHandle, type ElementHandle } from "../handle";
import { useBackButton } from "../page";
import { layoutOf, resolveClasses, withAlpha, type Palette } from "../style";
import { useBar } from "./bar";
import { useLabelled } from "./label";
import { Slot } from "./slot";

export interface ButtonProps extends ElementProps {
  readonly variant?: string | null;
  readonly size?: string | null;
  readonly asChild?: boolean;
  readonly retainEnabledAppearance?: boolean;
  readonly ref?: Ref<ElementHandle>;
  readonly children?: ReactNode;
}

interface Face {
  readonly fill: string | undefined;
  readonly ink: string;
  readonly weight: "400" | "500" | "600";
}

function faceOf(variant: string, on: boolean, { colors }: Palette): Face {
  const c = (name: string): string => colors[name] ?? "#808080";
  const plain = (ink: string): Face => ({
    fill: on ? c("fill") : undefined,
    ink,
    weight: "400",
  });
  switch (variant) {
    case "default":
      return { fill: c("primary"), ink: c("onPrimary"), weight: "600" };
    case "destructive":
      return {
        fill: withAlpha(c("danger"), 0.12),
        ink: c("danger"),
        weight: "500",
      };
    case "destructive-ghost":
    case "muted-destructive":
      return plain(c("danger"));
    case "warning":
      return {
        fill: withAlpha(c("notice"), 0.14),
        ink: c("notice"),
        weight: "500",
      };
    case "warning-ghost":
      return plain(c("notice"));
    case "success-ghost":
      return plain(c("success"));
    case "info-ghost":
    case "link":
    case "plain-link":
    case "quiet-link":
    case "name-link":
    case "underlined":
    case "title-word":
      return plain(c("accent"));
    case "muted":
    case "section-label":
    case "on-fill":
      return plain(c("muted"));
    case "ghost":
    case "pane-row":
      return plain(c("text"));
    default:
      return on
        ? {
            fill: withAlpha(c("accent"), 0.14),
            ink: c("accent"),
            weight: "600",
          }
        : { fill: c("fill"), ink: c("text"), weight: "500" };
  }
}

const ROWS = new Set([
  "card-row",
  "nav-row",
  "table-foot",
  "thread-chip",
  "option-row",
  "route-chip",
  "activity-row",
  "disclosure-row",
  "sheet-row",
]);
const row: ViewStyle = {
  alignSelf: "stretch",
  minHeight: 44,
  paddingVertical: 11,
  gap: 12,
  justifyContent: "flex-start",
};
const shapes: Readonly<Record<string, ViewStyle>> = {
  lg: { minHeight: 44, paddingHorizontal: 18, borderRadius: 22 },
  touch: { minHeight: 44, paddingHorizontal: 14, borderRadius: 22 },
  default: { minHeight: 36, paddingHorizontal: 15, borderRadius: 18 },
  xs: { minHeight: 30, paddingHorizontal: 12, borderRadius: 15 },
};

function shapeOf(size: string, face: Face, iconOnly: boolean): ViewStyle {
  if (ROWS.has(size)) return row;
  if (iconOnly)
    return face.fill === undefined
      ? { minWidth: 30, minHeight: 30 }
      : { width: 34, height: 34, borderRadius: 17 };
  // Words alone are a text button, which needs no room of its own.
  if (face.fill === undefined || size.startsWith("inline"))
    return { minHeight: size.startsWith("inline") ? 0 : 34 };
  return (
    shapes[size] ??
    (/xs|pill|segment/.test(size) ? shapes.xs : shapes.default) ??
    {}
  );
}

/** Words alone start where the text above and below them does. */
const atStart: ViewStyle = { justifyContent: "flex-start" };

/** A press on `props`, with what its form and its reason to wait add. */
export function usePagePress(props: ButtonProps) {
  const form = useContext(FormContext);
  const state = useElementState(
    props.disabled === true ||
      props["aria-disabled"] === true ||
      props["aria-disabled"] === "true",
  );
  const held = useElementState(props.disabled === true).disabled;
  const { onClick, type } = props;
  const fire = () => {
    if (held) return;
    const event = pageEvent(handle, "", "");
    onClick?.(event);
    if (submits(type) && !event.defaultPrevented) form?.submit();
  };
  const { attach, handle } = useHandle(props.ref, fire, "");
  const press = useHeldPress(held, fire);
  return { attach, press, fire, off: state.disabled };
}

/** The page's button, in the shape its variant and size ask for. */
export function Button({ asChild, ...props }: ButtonProps) {
  return asChild === true ? <Slot {...props} /> : <NativeButton {...props} />;
}

function NativeButton(props: ButtonProps) {
  const palette = usePalette();
  const inText = useContext(InTextContext);
  const above = useContext(TextStyleContext);
  const inRow = useContext(RowContext);
  const bar = useBar();
  const collecting = useContext(CollectContext) !== null;
  const { attach, press, fire, off } = usePagePress(props);
  useLabelled(props.id, fire);
  useEnriches();
  const variant = props.variant ?? "default";
  const size = props.size ?? "default";
  const items = flatten(props.children);
  const words = wordsOf(items);
  const symbol = symbolIn(items);
  const busy = hasSpinner(items);
  const inRail = useContext(RailContext);
  useBackButton(symbol === "chevron.left", fire);
  const named = words.length > 0 || symbol !== undefined;
  useDeclared(
    bar,
    named
      ? {
          ...ENTRY,
          title: words.length > 0 ? words : (props["aria-label"] ?? ""),
          symbol: words.length > 0 ? undefined : symbol,
          disabled: off,
          busy,
          destructive: variant.includes("destructive"),
          primary: variant === "default" || variant === "destructive",
          press: press ?? fire,
        }
      : null,
  );
  const on = [
    props["aria-pressed"],
    props["aria-checked"],
    props["aria-selected"],
  ].some((value) => value === true || value === "true" || value === "mixed");
  const filter =
    props["aria-pressed"] !== undefined &&
    words.length > 0 &&
    props.className?.includes("rounded-full") === true;
  const face = faceOf(
    filter ? (on ? "default" : "secondary") : variant,
    on,
    palette,
  );
  const resolved = resolveClasses(props.className, palette, {
    disabled: off,
    onPage: false,
  });
  const small = /xs|segment|pill/.test(size);
  const text = useMemo(
    () => ({
      ...(size === "inline" ? above : null),
      fontSize: ROWS.has(size) ? 17 : small ? 13 : 15,
      lineHeight: ROWS.has(size) ? 22 : small ? 18 : 20,
      fontWeight: face.weight,
      color: face.ink,
    }),
    [above, size, small, face.weight, face.ink],
  );
  const place = useInPlace(layoutOf(resolved.box));
  if (resolved.hidden || collecting || (bar !== null && named)) return null;
  const iconOnly = words.length === 0 && symbol !== undefined;
  if (inRail && !iconOnly)
    return (
      <TextStyleContext.Provider
        value={{ ...ROW_TEXT, color: palette.colors.accent }}
      >
        <RailContext.Provider value={false}>
          <ListRow
            {...accessibilityOf(props)}
            opens={false}
            disabled={off}
            onPress={press}
          >
            {words}
          </ListRow>
        </RailContext.Provider>
      </TextStyleContext.Provider>
    );
  const pageIsRow = ROWS.has(size);
  return (
    <InTextContext.Provider value={false}>
      <Pressable
        ref={attach}
        {...accessibilityOf(props)}
        accessibilityRole={
          props.role === "checkbox" || props.role === "radio"
            ? props.role
            : variant.endsWith("link")
              ? "link"
              : "button"
        }
        accessibilityState={{ disabled: off, busy, selected: on }}
        hitSlop={8}
        onPress={press}
        style={({ pressed }) => [
          {
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            flexShrink: inText ? 0 : 1,
            alignSelf: "auto",
            borderCurve: "continuous",
            backgroundColor: face.fill,
          },
          shapeOf(size, face, iconOnly),
          !inRow && !iconOnly && face.fill === undefined && atStart,
          place,
          off && props.retainEnabledAppearance !== true && dimmed,
          pressed && pressedBox,
        ]}
      >
        <TextStyleContext.Provider value={text}>
          {busy && !items.some(isSpinner) && (
            <ActivityIndicator size="small" color={face.ink} />
          )}
          <Content
            row
            textual={false}
            lines={pageIsRow ? undefined : (resolved.lines ?? 1)}
            divided={false}
          >
            {props.children}
          </Content>
        </TextStyleContext.Provider>
      </Pressable>
    </InTextContext.Provider>
  );
}

export function ButtonGroup(props: ElementProps) {
  return props.children;
}
