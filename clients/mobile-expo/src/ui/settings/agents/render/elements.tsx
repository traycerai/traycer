import {
  isValidElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type Ref,
} from "react";
import {
  Linking,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type AccessibilityRole,
  type PressableProps,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { Image } from "expo-image";
import { SymbolView } from "expo-symbols";
import * as Svg from "react-native-svg";
import { CollectContext, ENTRY, useDeclared, useEnriches } from "./collect";
import {
  DisabledContext,
  FormContext,
  InTextContext,
  MarkerContext,
  RailContext,
  RowContext,
  ReasonContext,
  SurfaceContext,
  TextStyleContext,
  useElementState,
  useInPlace,
  usePalette,
} from "./context";
import {
  BASE_TEXT,
  Content,
  Gathered,
  Grid,
  Hairline,
  Run,
  Subgrid,
  flatten,
  isRun,
  joins,
  wordsOf,
} from "./content";
import {
  pageEvent,
  useHandle,
  type ElementHandle,
  type PageEvent,
} from "./handle";
import {
  PAGE_INSET,
  resolveClasses,
  type Palette,
  type Resolved,
} from "./style";
import { toast } from "../../../shell/toast";
import { usePageBar } from "./page";
import { Foot } from "./ui/foot";
import { TabStrip } from "./ui/strip";

type Handler = (event: PageEvent) => unknown;

export interface ElementProps {
  readonly className?: string;
  readonly style?: unknown;
  readonly children?: ReactNode;
  readonly ref?: Ref<ElementHandle>;
  readonly role?: string;
  readonly id?: string;
  readonly inert?: boolean;
  readonly hidden?: boolean;
  readonly disabled?: boolean;
  readonly onClick?: Handler;
  readonly onChange?: Handler;
  readonly onInput?: Handler;
  readonly onSubmit?: Handler;
  readonly onBlur?: Handler;
  readonly onFocus?: Handler;
  readonly onKeyDown?: Handler;
  readonly type?: string;
  readonly href?: string;
  readonly src?: string;
  readonly alt?: string;
  readonly value?: string | number | readonly string[];
  readonly defaultValue?: string | number | readonly string[];
  readonly placeholder?: string;
  readonly readOnly?: boolean;
  readonly autoFocus?: boolean;
  readonly autoComplete?: string;
  readonly inputMode?: string;
  readonly maxLength?: number;
  readonly rows?: number;
  readonly checked?: boolean;
  readonly "aria-label"?: string;
  readonly "aria-hidden"?: boolean | "true" | "false";
  readonly "aria-disabled"?: boolean | "true" | "false";
  readonly "aria-checked"?: boolean | "true" | "false" | "mixed";
  readonly "aria-selected"?: boolean | "true" | "false";
  readonly "aria-pressed"?: boolean | "true" | "false" | "mixed";
  readonly "aria-busy"?: boolean | "true" | "false";
  readonly "aria-orientation"?: "horizontal" | "vertical";
  readonly "aria-expanded"?: boolean | "true" | "false";
  readonly "data-testid"?: string;
}

const ROLES: Readonly<Record<string, AccessibilityRole>> = {
  button: "button",
  link: "link",
  heading: "header",
  checkbox: "checkbox",
  radio: "radio",
  switch: "switch",
  tab: "tab",
  alert: "alert",
  img: "image",
  menuitem: "menuitem",
  progressbar: "progressbar",
};

const yes = (value: boolean | string | undefined): boolean =>
  value === true || value === "true";

/** Only sizes and places survive from a page's own style; colors are ours. */
function ownStyle(style: unknown): ViewStyle {
  if (typeof style !== "object" || style === null) return {};
  const kept: Record<string, unknown> = {};
  for (const key of ["backgroundColor", "opacity", "width"]) {
    const value: unknown = Reflect.get(style, key);
    if (typeof value === "number") kept[key] = value;
    if (typeof value === "string" && /^(?:#|rgb|\d+(?:\.\d+)?%$)/.test(value))
      kept[key] = value;
  }
  return kept;
}

export function accessibilityOf(props: ElementProps) {
  const role = props.role === undefined ? undefined : ROLES[props.role];
  return {
    accessibilityLabel: props["aria-label"],
    accessibilityRole: role,
    accessibilityElementsHidden: yes(props["aria-hidden"]),
    accessibilityState: {
      disabled: props.disabled === true || yes(props["aria-disabled"]),
      checked:
        props["aria-checked"] === undefined
          ? undefined
          : props["aria-checked"] === "mixed"
            ? ("mixed" as const)
            : yes(props["aria-checked"]),
      selected: yes(props["aria-selected"]) || yes(props["aria-pressed"]),
      expanded:
        props["aria-expanded"] === undefined
          ? undefined
          : yes(props["aria-expanded"]),
    },
    testID: props["data-testid"],
  };
}

/** A press, or why there is none: a held control says so when it is pressed. */
export function useHeldPress(
  disabled: boolean,
  press: (() => void) | undefined,
): (() => void) | undefined {
  const reason = useContext(ReasonContext);
  if (!disabled) return press;
  return reason === null ? undefined : () => toast({ message: reason });
}

const HEADINGS: Readonly<Record<string, TextStyle>> = {
  h1: { fontSize: 22, lineHeight: 28, fontWeight: "700" },
  h2: { fontSize: 17, lineHeight: 22, fontWeight: "600" },
  h3: { fontSize: 17, lineHeight: 22, fontWeight: "600" },
  h4: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  strong: { fontWeight: "600" },
  b: { fontWeight: "600" },
  em: { fontStyle: "italic" },
  code: { fontFamily: "Menlo" },
  pre: { fontFamily: "Menlo", fontSize: 13, lineHeight: 19 },
  th: { fontWeight: "600" },
};
const TEXT_TAGS = new Set([
  "p",
  "span",
  "h1",
  "h2",
  "h3",
  "h4",
  "strong",
  "em",
  "b",
  "i",
  "code",
  "small",
  "time",
  "a",
  "label",
  "dt",
  "dd",
  "output",
  "legend",
  "abbr",
]);
const ROW_TAGS = new Set(["tr"]);

/** On the page a card is a white block, as in a grouped list. */
function cardLook(
  { card, box }: Resolved,
  surface: "page" | "card",
  palette: Palette,
  radius: number,
): ViewStyle | null {
  if (!card || box.backgroundColor !== undefined) return null;
  return surface === "page"
    ? {
        borderWidth: 0,
        borderRadius: radius,
        backgroundColor: palette.colors.card,
      }
    : { borderRadius: 14 };
}

/** A list's item beside its bullet or number. */
function Item(props: ElementProps) {
  const marker = useContext(MarkerContext);
  if (marker === null) return <Box {...props} tag="li" />;
  return (
    <MarkerContext.Provider value={null}>
      <View style={styles.item}>
        <View style={styles.marker}>
          <Run style={{}} lines={1}>
            {marker}
          </Run>
        </View>
        <View style={styles.itemBody}>
          <Box {...props} tag="li" />
        </View>
      </View>
    </MarkerContext.Provider>
  );
}

const marked = (items: readonly ReactNode[], decimal: boolean): ReactNode[] =>
  items.map((item, index) => (
    <MarkerContext.Provider
      key={isValidElement(item) ? item.key : index}
      value={decimal ? `${index + 1}.` : "•"}
    >
      {item}
    </MarkerContext.Provider>
  ));

const isTabColumn = (props: ElementProps): boolean =>
  props.role === "tablist" && props["aria-orientation"] === "vertical";

/** Any element that only holds others. */
export function Box({ tag, ...props }: ElementProps & { tag: string }) {
  const palette = usePalette();
  const inherited = useContext(TextStyleContext);
  const inText = useContext(InTextContext);
  const surface = useContext(SurfaceContext);
  const state = useElementState(
    props.disabled === true || yes(props["aria-disabled"]),
  );
  const resolved = resolveClasses(props.className, palette, state);
  const inRail = useContext(RailContext);
  const inRow = useContext(RowContext);
  const inBar = usePageBar() !== null;
  const box = useInPlace(resolved.box);
  const { onClick } = props;
  const press =
    onClick === undefined
      ? undefined
      : () => void onClick(pageEvent(handle, "", ""));
  const { attach, handle } = useHandle(props.ref, press, "");
  const text = useMemo(
    () => ({ ...HEADINGS[tag], ...resolved.text }),
    [tag, resolved.text],
  );
  const passed = useMemo(() => ({ ...inherited, ...text }), [inherited, text]);
  const collecting = useContext(CollectContext) !== null;
  if (resolved.hidden || props.hidden === true) return null;
  const items = flatten(props.children);
  if (isTabColumn(props))
    return <TabStrip label={props["aria-label"]}>{props.children}</TabStrip>;
  if (collecting) return <Gathered items={items} />;
  if (items.length === 0 && /(?:^|\s)empty:hidden/.test(props.className ?? ""))
    return null;
  const link =
    tag === "a" && props.href !== undefined && press === undefined
      ? () => void Linking.openURL(props.href ?? "")
      : press;

  if (inText)
    return (
      <Text
        style={[text, link !== undefined && styles.linked]}
        onPress={link}
        accessibilityRole={link === undefined ? undefined : "link"}
      >
        {props.children}
      </Text>
    );

  // What sits under a column of tabs sits beside the strip it becomes.
  const holdsTabs = items.some(
    (item) => isValidElement<ElementProps>(item) && isTabColumn(item.props),
  );
  const row =
    holdsTabs ||
    (resolved.flex ? resolved.box.flexDirection === "row" : ROW_TAGS.has(tag));
  const boxless =
    Object.keys(resolved.box).length === 0 ||
    Object.keys(resolved.box).every((key) => /^flex|^alignSelf/.test(key));
  const textual = !resolved.flex && TEXT_TAGS.has(tag);
  const asText =
    !resolved.flex &&
    (isRun(items) || (textual && items.length > 0 && items.every(joins)));

  // Words straight on the page line up with the words in the cards.
  const note =
    tag === "p" &&
    asText &&
    state.onPage &&
    !inRow &&
    resolved.box.paddingHorizontal === undefined;

  if (asText && boxless && link === undefined && props.role === undefined)
    return (
      <View
        ref={attach}
        style={[fits, box, note && noted, ownStyle(props.style)]}
        testID={props["data-testid"]}
        collapsable
      >
        <Run style={text} lines={resolved.lines}>
          {props.children}
        </Run>
      </View>
    );

  const style: StyleProp<ViewStyle> = [
    fits,
    row && rowBox,
    box,
    props.inert === true && untouchable,
    cardLook(resolved, surface, palette, 22),
    note && noted,
    ownStyle(props.style),
    holdsTabs && tabLine,
    inRail && !row && !asText && listed,
    resolved.marker !== null && unindented,
  ];
  const body = asText ? (
    <Run style={text} lines={resolved.lines}>
      {props.children}
    </Run>
  ) : resolved.tracks === "parent" ? (
    <Subgrid
      box={resolved.box}
      lines={resolved.lines}
      divided={resolved.divided}
    >
      {props.children}
    </Subgrid>
  ) : resolved.tracks !== null ? (
    <Grid
      tracks={resolved.tracks}
      box={resolved.box}
      lines={resolved.lines}
      divided={resolved.divided}
    >
      {props.children}
    </Grid>
  ) : (
    <Content
      row={row}
      textual={textual}
      lines={resolved.lines}
      divided={resolved.divided}
    >
      {resolved.marker === null
        ? props.children
        : marked(items, resolved.marker === "decimal")}
    </Content>
  );
  const inside = (
    <SurfaceContext.Provider value={resolved.card ? "card" : surface}>
      <TextStyleContext.Provider value={asText ? inherited : passed}>
        {body}
      </TextStyleContext.Provider>
    </SurfaceContext.Provider>
  );
  if (link !== undefined)
    return (
      <Pressable
        ref={attach}
        {...accessibilityOf(props)}
        disabled={state.disabled}
        onPress={link}
        style={({ pressed }) => [style, pressed && pressedBox]}
      >
        {inside}
      </Pressable>
    );
  if (resolved.foot && inBar) return <Foot box={resolved.box}>{inside}</Foot>;
  if (resolved.collapses)
    return <Collapsing style={style}>{inside}</Collapsing>;
  return (
    <View
      ref={attach}
      {...accessibilityOf(props)}
      onLayout={props.ref === undefined ? undefined : handle.onLayout}
      style={style}
    >
      {inside}
    </View>
  );
}

/**
 * A box that leaves no gap while nothing in it shows. Whether a component
 * inside draws anything is only known once the system has laid it out.
 */
function Collapsing({
  style,
  children,
}: {
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const [empty, setEmpty] = useState(true);
  const {
    flexDirection,
    flexWrap,
    alignItems,
    justifyContent,
    gap,
    rowGap,
    columnGap,
    ...outer
  } = StyleSheet.flatten(style) ?? {};
  return (
    <View style={[outer, empty && gone]}>
      <View
        onLayout={({ nativeEvent }) =>
          setEmpty(nativeEvent.layout.height === 0)
        }
        style={{
          flexDirection,
          flexWrap,
          alignItems,
          justifyContent,
          gap,
          rowGap,
          columnGap,
        }}
      >
        {children}
      </View>
    </View>
  );
}

/** A button in a form sends it unless it says otherwise. */
export const submits = (type: string | undefined): boolean =>
  type === undefined || type === "submit";

/** A `button` a page drew itself, usually a whole row. */
function PressBox(props: ElementProps) {
  const palette = usePalette();
  const inherited = useContext(TextStyleContext);
  const form = useContext(FormContext);
  const disabled = props.disabled === true;
  const state = useElementState(disabled || yes(props["aria-disabled"]));
  const resolved = resolveClasses(props.className, palette, state);
  const box = useInPlace(resolved.box);
  const surface = useContext(SurfaceContext);
  const inRail = useContext(RailContext);
  const collector = useContext(CollectContext);
  const isTab = props.role === "tab";
  const { onClick, type } = props;
  const fire = () => {
    const event = pageEvent(handle, "", "");
    onClick?.(event);
    if (submits(type) && !event.defaultPrevented) form?.submit();
  };
  const press = useHeldPress(disabled, fire);
  const { attach, handle } = useHandle(props.ref, fire, "");
  const passed = useMemo(
    () =>
      inRail
        ? { ...inherited, color: palette.colors.text, ...ROW_TEXT }
        : { ...inherited, ...resolved.text },
    [inRail, inherited, palette, resolved.text],
  );
  useEffect(
    () => (isTab ? undefined : collector?.enrich()),
    [isTab, collector],
  );
  const title = props["aria-label"] ?? wordsOf(props.children);
  useDeclared(isTab ? collector : null, {
    ...ENTRY,
    title,
    value: title,
    selected: yes(props["aria-selected"]),
    busy: yes(props["aria-busy"]),
    disabled,
    press: fire,
  });
  if (resolved.hidden || props.hidden === true) return null;
  if (collector !== null) return null;
  const items = flatten(props.children);
  const run = isRun(items);
  if (inRail)
    return (
      <InTextContext.Provider value={false}>
        <RailContext.Provider value={false}>
          <TextStyleContext.Provider value={passed}>
            <ListRow
              {...accessibilityOf(props)}
              opens
              onPress={press}
              disabled={disabled}
            >
              {props.children}
            </ListRow>
          </TextStyleContext.Provider>
        </RailContext.Provider>
      </InTextContext.Provider>
    );
  return (
    <InTextContext.Provider value={false}>
      <Pressable
        ref={attach}
        {...accessibilityOf(props)}
        accessibilityRole={ROLES[props.role ?? "button"] ?? "button"}
        hitSlop={8}
        onPress={press}
        style={({ pressed }) => [
          fits,
          box,
          cardLook(resolved, surface, palette, 18),
          disabled && dimmed,
          pressed && pressedBox,
        ]}
      >
        <TextStyleContext.Provider value={passed}>
          {run ? (
            <Run style={{}} lines={resolved.lines}>
              {props.children}
            </Run>
          ) : (
            <Content
              row={resolved.box.flexDirection === "row"}
              textual={false}
              lines={resolved.lines}
              divided={resolved.divided}
            >
              {props.children}
            </Content>
          )}
        </TextStyleContext.Provider>
      </Pressable>
    </InTextContext.Provider>
  );
}

/** A row of a grouped list. Each draws the line below it. */
export function ListRow({
  opens,
  disabled,
  children,
  ...press
}: {
  /** It leads to a page of its own. */
  opens: boolean;
  disabled: boolean;
  children: ReactNode;
} & Pick<
  PressableProps,
  "accessibilityLabel" | "accessibilityState" | "testID" | "onPress"
>) {
  const { colors } = usePalette();
  return (
    <Pressable
      {...press}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.listRow,
        { borderBottomColor: colors.border },
        disabled && dimmed,
        pressed && { backgroundColor: colors.selected },
      ]}
    >
      <View style={styles.listWords}>
        <Content row={false} textual={false} lines={undefined} divided={false}>
          {children}
        </Content>
      </View>
      {opens && (
        <SymbolView
          {...unspoken}
          name="chevron.right"
          size={13}
          tintColor={colors.muted}
          weight="semibold"
        />
      )}
    </Pressable>
  );
}

const KEYBOARDS: Readonly<Record<string, "url" | "email-address" | "numeric">> =
  { url: "url", email: "email-address", number: "numeric", numeric: "numeric" };

const asText = (value: ElementProps["value"]): string | undefined =>
  value === undefined
    ? undefined
    : typeof value === "object"
      ? value.join(",")
      : String(value);

/** A page's text field. Enter reaches the page as a key, then sends the form. */
export function TextField({
  multiline,
  plain,
  ...props
}: ElementProps & {
  multiline: boolean;
  /** Draw no field of its own: the box around it is the field. */
  plain: boolean;
}) {
  const palette = usePalette();
  const { colors } = palette;
  const form = useContext(FormContext);
  const reason = useContext(ReasonContext);
  const disabled = useContext(DisabledContext) || props.disabled === true;
  const resolved = resolveClasses(props.className, palette, {
    disabled,
    onPage: false,
  });
  const [held, setHeld] = useState(asText(props.defaultValue) ?? "");
  const value = asText(props.value) ?? held;
  const { attach, handle } = useHandle(props.ref, undefined, value);
  const { onChange, onInput, onBlur, onFocus, onKeyDown } = props;
  const collecting = useContext(CollectContext) !== null;
  useEnriches();
  if (collecting || resolved.hidden || props.type === "hidden") return null;
  const numeric =
    KEYBOARDS[props.inputMode ?? ""] ?? KEYBOARDS[props.type ?? ""];
  const monospaced =
    resolved.text.fontFamily !== undefined
      ? { fontFamily: resolved.text.fontFamily }
      : null;
  return (
    <TextInput
      ref={attach}
      accessibilityLabel={props["aria-label"]}
      accessibilityHint={reason ?? undefined}
      testID={props["data-testid"]}
      autoCapitalize="none"
      autoCorrect={false}
      autoFocus={props.autoFocus}
      clearButtonMode={multiline ? "never" : "while-editing"}
      editable={!disabled && props.readOnly !== true}
      keyboardType={numeric}
      maxLength={props.maxLength}
      multiline={multiline}
      placeholder={props.placeholder}
      placeholderTextColor={colors.muted}
      secureTextEntry={props.type === "password"}
      submitBehavior={multiline ? "newline" : "blurAndSubmit"}
      value={value}
      onChangeText={(next) => {
        setHeld(next);
        const event = pageEvent(handle, next, "");
        onInput?.(event);
        onChange?.(event);
      }}
      onBlur={() => onBlur?.(pageEvent(handle, value, ""))}
      onFocus={() => onFocus?.(pageEvent(handle, value, ""))}
      onSubmitEditing={() => {
        if (multiline) return;
        const event = pageEvent(handle, value, "Enter");
        onKeyDown?.(event);
        if (!event.defaultPrevented) form?.submit();
      }}
      style={[
        {
          color: colors.text,
          fontSize: 17,
          minHeight: multiline ? Math.max(88, (props.rows ?? 4) * 22) : 44,
          textAlignVertical: multiline ? "top" : "center",
          flexShrink: 1,
        },
        plain
          ? { flexGrow: 1, flexBasis: 0, paddingVertical: 0 }
          : {
              alignSelf: "stretch",
              flexGrow: resolved.box.flexGrow,
              backgroundColor: colors.fill,
              borderRadius: 12,
              borderCurve: "continuous",
              paddingHorizontal: 12,
              paddingVertical: multiline ? 11 : 0,
            },
        monospaced,
        disabled && dimmed,
      ]}
    />
  );
}

function Input(props: ElementProps) {
  if (props.type === "checkbox" || props.type === "radio")
    return <CheckInput {...props} />;
  if (props.type === "file") return null;
  return <TextField {...props} multiline={false} plain={false} />;
}

function CheckInput(props: ElementProps) {
  const { colors } = usePalette();
  const { onChange } = props;
  const { handle } = useHandle(props.ref, undefined, "");
  const checked = props.checked === true;
  return (
    <Pressable
      accessibilityLabel={props["aria-label"]}
      accessibilityRole={props.type === "radio" ? "radio" : "checkbox"}
      accessibilityState={{ checked, disabled: props.disabled }}
      disabled={props.disabled}
      hitSlop={10}
      onPress={() => {
        const event = pageEvent(handle, asText(props.value) ?? "", "");
        Object.defineProperty(event.target, "checked", { value: !checked });
        onChange?.(event);
      }}
      style={{
        width: 22,
        height: 22,
        borderRadius: 11,
        borderWidth: checked ? 7 : 1.5,
        borderColor: checked ? colors.accent : colors.muted,
      }}
    />
  );
}

function Form(props: ElementProps) {
  const latest = useRef(props.onSubmit);
  latest.current = props.onSubmit;
  const { handle } = useHandle(undefined, undefined, "");
  const form = useMemo(
    () => ({
      submit: () => void latest.current?.(pageEvent(handle, "", "")),
    }),
    [handle],
  );
  return (
    <FormContext.Provider value={form}>
      <Box {...props} onClick={undefined} tag="form" />
    </FormContext.Provider>
  );
}

function Fieldset(props: ElementProps) {
  const above = useContext(DisabledContext);
  return (
    <DisabledContext.Provider value={above || props.disabled === true}>
      <Box {...props} disabled={undefined} tag="fieldset" />
    </DisabledContext.Provider>
  );
}

function Picture(props: ElementProps) {
  const palette = usePalette();
  const state = useElementState(false);
  const { box, hidden } = resolveClasses(props.className, palette, state);
  if (hidden || props.src === undefined || props.src.length === 0) return null;
  return (
    <Image
      accessibilityLabel={props.alt}
      source={props.src}
      contentFit="contain"
      style={{
        width: typeof box.width === "number" ? box.width : 20,
        height: typeof box.height === "number" ? box.height : 20,
        borderRadius: box.borderRadius,
      }}
    />
  );
}

function LineBreak() {
  const inText = useContext(InTextContext);
  return inText ? "\n" : null;
}

function Nothing() {
  return null;
}

/** A page's drawing, with the color of the text around it as its ink. */
function Drawing({
  className,
  children,
  viewBox,
  width,
  height,
  fill,
  stroke,
  strokeWidth,
}: {
  readonly className?: string;
  readonly children?: ReactNode;
  readonly viewBox?: string;
  readonly width?: number | string;
  readonly height?: number | string;
  readonly fill?: string;
  readonly stroke?: string;
  readonly strokeWidth?: number | string;
}) {
  const palette = usePalette();
  const inherited = useContext(TextStyleContext);
  const { box, text, hidden } = resolveClasses(className, palette, {
    disabled: false,
    onPage: false,
  });
  if (hidden) return null;
  const color = text.color ?? inherited.color ?? palette.colors.text;
  const size = typeof box.width === "number" ? box.width : 16;
  return (
    <Svg.Svg
      viewBox={viewBox}
      width={size > 0 ? size * 1.25 : width}
      height={typeof box.height === "number" ? box.height * 1.25 : height}
      color={color}
      fill={fill}
      stroke={stroke}
      strokeWidth={strokeWidth}
      style={{ flexShrink: 0 }}
    >
      {children}
    </Svg.Svg>
  );
}

const gone: ViewStyle = {
  position: "absolute",
  opacity: 0,
  pointerEvents: "none",
};
const fits: ViewStyle = { flexShrink: 1 };
const untouchable: ViewStyle = { pointerEvents: "none" };
const rowBox: ViewStyle = { flexDirection: "row" };
const unindented: ViewStyle = { paddingLeft: 0 };
const tabLine: ViewStyle = {
  flexDirection: "row",
  alignItems: "center",
  gap: 8,
  padding: 0,
  borderRightWidth: 0,
  backgroundColor: "transparent",
};
const noted: ViewStyle = { paddingHorizontal: PAGE_INSET };
const listed: ViewStyle = { gap: 0, padding: 0, paddingHorizontal: 0 };
export const ROW_TEXT: TextStyle = { fontSize: 17, lineHeight: 22 };
const styles = StyleSheet.create({
  linked: { textDecorationLine: "underline" },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  listWords: { flex: 1, gap: 2 },
  item: { flexDirection: "row" },
  marker: { width: 18 },
  itemBody: { flex: 1 },
});
/** For a picture beside words, or in a control that has a name. */
export const unspoken = {
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
} as const;
export const dimmed: ViewStyle = { opacity: 0.4 };
export const pressedBox: ViewStyle = { opacity: 0.6 };
export { BASE_TEXT };

function tagged(tag: string, component: ComponentType<ElementProps>) {
  return Object.assign(component, { tag, displayName: tag });
}

const elements = new Map<string, unknown>([
  ["button", tagged("button", PressBox)],
  ["input", tagged("input", Input)],
  [
    "textarea",
    tagged("textarea", (props) => (
      <TextField {...props} multiline plain={false} />
    )),
  ],
  ["form", tagged("form", Form)],
  ["li", tagged("li", Item)],
  ["fieldset", tagged("fieldset", Fieldset)],
  ["img", tagged("img", Picture)],
  ["br", tagged("br", LineBreak)],
  ["hr", tagged("hr", Hairline)],
  ["svg", Object.assign(Drawing, { tag: "svg" })],
  ["path", Svg.Path],
  ["g", Svg.G],
  ["circle", Svg.Circle],
  ["ellipse", Svg.Ellipse],
  ["rect", Svg.Rect],
  ["line", Svg.Line],
  ["polyline", Svg.Polyline],
  ["polygon", Svg.Polygon],
  ["defs", Svg.Defs],
  ["use", Svg.Use],
  ["symbol", Svg.Symbol],
  ["mask", Svg.Mask],
  ["clipPath", Svg.ClipPath],
  ["linearGradient", Svg.LinearGradient],
  ["radialGradient", Svg.RadialGradient],
  ["stop", Svg.Stop],
  ["title", Nothing],
  ["iframe", Nothing],
  ["canvas", Nothing],
  ["video", Nothing],
  ["audio", Nothing],
  ["style", Nothing],
]);

/** The native component that draws `tag`. */
export function elementFor(tag: string): unknown {
  const known = elements.get(tag);
  if (known !== undefined) return known;
  const made = tagged(tag, (props) => <Box {...props} tag={tag} />);
  elements.set(tag, made);
  return made;
}
