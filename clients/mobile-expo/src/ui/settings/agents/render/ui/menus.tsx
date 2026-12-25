import { MenuView, type MenuAction } from "@expo/ui/community/menu";
import { SymbolView } from "expo-symbols";
import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  CollectContext,
  ENTRY,
  useCollector,
  useDeclared,
  useEnriches,
  type Collector,
  type Entry,
} from "../collect";
import { Content, flatten, linesOf, symbolIn } from "../content";
import {
  InTextContext,
  SurfaceContext,
  TextStyleContext,
  useElementState,
  usePalette,
} from "../context";
import {
  dimmed,
  pressedBox,
  unspoken,
  useHeldPress,
  type ElementProps,
} from "../elements";
import { pageEvent, useHandle } from "../handle";
import { layoutOf, resolveClasses } from "../style";
import { SheetBody, useOverlay } from "./overlays";
import { Slot } from "./slot";

interface MenuRoot {
  readonly collector: Collector;
  readonly entries: readonly Entry[];
  /** Holds what a native menu cannot, so it opens as a sheet. */
  readonly rich: boolean;
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}
const MenuContext = createContext<MenuRoot | null>(null);
const useMenu = (): MenuRoot => {
  const menu = useContext(MenuContext);
  if (menu === null) throw new Error("Used outside its menu.");
  return menu;
};

interface RootProps {
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children?: ReactNode;
}

function useMenuRoot(props: RootProps): MenuRoot {
  const { collector, entries, rich } = useCollector();
  const { open, setOpen } = useOverlay(props);
  // An item no menu can name is drawn in a sheet, with the page's own row.
  const nameless = entries.some(
    (entry) => entry.kind === "item" && entry.title.length === 0,
  );
  return useMemo(
    () => ({ collector, entries, rich: rich || nameless, open, setOpen }),
    [collector, entries, rich, nameless, open, setOpen],
  );
}

/** Sections split at separators and headings, as the system groups them. */
export function actionsOf(
  entries: readonly Entry[],
  path: string,
): MenuAction[] {
  const sections: { title: string; items: MenuAction[] }[] = [
    { title: "", items: [] },
  ];
  entries.forEach((entry, index) => {
    const last = sections[sections.length - 1];
    if (entry.kind !== "item") {
      if (
        entry.kind === "label" ||
        (last !== undefined && last.items.length > 0)
      )
        sections.push({
          title: entry.kind === "label" ? entry.title : "",
          items: [],
        });
      return;
    }
    last?.items.push({
      id: `${path}${index}`,
      title: entry.title,
      image: entry.symbol,
      state: entry.selected ? "on" : undefined,
      attributes: {
        destructive: entry.destructive,
        disabled: entry.disabled,
      },
      subactions:
        entry.children === null
          ? undefined
          : actionsOf(entry.children.read(), `${path}${index}.`),
    });
  });
  const filled = sections.filter(({ items }) => items.length > 0);
  const [only] = filled;
  if (filled.length === 1 && only !== undefined && only.title === "")
    return only.items;
  return filled.map(({ title, items }, index) => ({
    id: `${path}section${index}`,
    title,
    displayInline: true,
    subactions: items,
  }));
}

function pressPath(collector: Collector, path: string): void {
  const [first, ...rest] = path.split(".");
  const entry = collector.read()[Number(first)];
  if (entry === undefined) return;
  if (rest.length > 0 && entry.children !== null)
    pressPath(entry.children, rest.join("."));
  else collector.press(entry);
}

/** What opens the menu: the system's own menu, or the sheet it needs instead. */
function Trigger({
  menu,
  disabled,
  children,
}: {
  menu: MenuRoot;
  disabled: boolean;
  children: ReactNode;
}) {
  const { collector, entries, rich, setOpen } = menu;
  const press = useHeldPress(disabled, () => setOpen(true));
  const face = (
    <View pointerEvents="none" style={disabled ? dimmed : null}>
      {children}
    </View>
  );
  if (rich || disabled || entries.length === 0)
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        onPress={press}
        style={({ pressed }) => pressed && pressedBox}
      >
        {face}
      </Pressable>
    );
  return (
    <MenuView
      actions={actionsOf(entries, "")}
      onPressAction={({ nativeEvent }) =>
        pressPath(collector, nativeEvent.event)
      }
    >
      {face}
    </MenuView>
  );
}

/** Reads a closed menu's items, and draws them in a sheet where it must. */
function Items({ children, title }: { children: ReactNode; title: string }) {
  const menu = useMenu();
  return (
    <>
      <CollectContext.Provider value={menu.collector}>
        {children}
      </CollectContext.Provider>
      {menu.open && (menu.rich || menu.entries.length === 0) && (
        <SheetBody
          title={title}
          locked={false}
          close={() => menu.setOpen(false)}
          onShown={undefined}
          onClosed={() => {}}
        >
          <CollectContext.Provider value={null}>
            {children}
          </CollectContext.Provider>
        </SheetBody>
      )}
    </>
  );
}

// ---- Dropdown and context menus

const TitleContext = createContext("");

export function DropdownMenu(props: RootProps) {
  const inText = useContext(InTextContext);
  const collecting = useContext(CollectContext) !== null;
  const menu = useMenuRoot(props);
  useEnriches();
  if (inText || collecting) return null;
  return (
    <MenuContext.Provider value={menu}>{props.children}</MenuContext.Provider>
  );
}

interface TriggerProps extends ElementProps {
  readonly asChild?: boolean;
}

export function DropdownMenuTrigger({ asChild, ...props }: TriggerProps) {
  const menu = useMenu();
  const child = asChild === true ? flatten(props.children)[0] : undefined;
  const childProps =
    typeof child === "object" && child !== null && "props" in child
      ? child.props
      : null;
  const disabled = useElementState(
    props.disabled === true ||
      (typeof childProps === "object" &&
        childProps !== null &&
        "disabled" in childProps &&
        childProps.disabled === true),
  ).disabled;
  return (
    <Trigger menu={menu} disabled={disabled}>
      {asChild === true ? (
        <Slot {...props} disabled={undefined} />
      ) : (
        <Content row textual={false} lines={1} divided={false}>
          {props.children}
        </Content>
      )}
    </Trigger>
  );
}

export function DropdownMenuContent(props: ElementProps) {
  return <Items title={props["aria-label"] ?? ""}>{props.children}</Items>;
}

interface ItemProps extends ElementProps {
  readonly onSelect?: (event: Event) => void;
  readonly textValue?: string;
  readonly variant?: string;
  readonly inset?: boolean;
  readonly value?: string;
  readonly indicator?: string;
}

const named = (props: ItemProps): string => {
  const lines = linesOf(props.children);
  return (
    props.textValue ??
    (lines.length > 0 ? lines.join("\n") : props["aria-label"]) ??
    ""
  );
};

/** One item, in the closed menu's list or as a row of its sheet. */
function Item({
  props,
  selected,
  act,
  stays,
}: {
  props: ItemProps;
  /** Null where the item is not one that can be on. */
  selected: boolean | null;
  act: (() => void) | undefined;
  /** The sheet stays open, as a menu of switches does. */
  stays: boolean;
}) {
  const { colors } = usePalette();
  const collector = useContext(CollectContext);
  const menu = useContext(MenuContext);
  const { disabled } = useElementState(props.disabled === true);
  const { handle } = useHandle(props.ref, undefined, "");
  const run = () => {
    if (disabled) return;
    props.onClick?.(pageEvent(handle, "", ""));
    const event = new Event("select", { cancelable: true });
    props.onSelect?.(event);
    act?.();
    if (!stays && !event.defaultPrevented) menu?.setOpen(false);
  };
  const destructive =
    props.variant === "destructive" ||
    /\btext-destructive\b/.test(props.className ?? "");
  useDeclared(collector, {
    ...ENTRY,
    title: named(props),
    symbol: symbolIn(flatten(props.children)),
    value: props.value ?? null,
    selected: selected === true,
    destructive,
    disabled,
    press: run,
  });
  const press = useHeldPress(disabled, run);
  const text = useMemo(
    () => ({
      fontSize: 17,
      lineHeight: 22,
      color: destructive ? colors.danger : colors.text,
    }),
    [destructive, colors],
  );
  if (collector !== null) return null;
  return (
    <Pressable
      accessibilityRole={selected === null ? "button" : "radio"}
      accessibilityState={{ disabled, checked: selected ?? undefined }}
      accessibilityLabel={props["aria-label"]}
      onPress={press}
      style={({ pressed }) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          minHeight: 48,
          paddingHorizontal: 16,
          paddingVertical: 11,
          borderRadius: 14,
          borderCurve: "continuous",
          backgroundColor: pressed ? colors.selected : colors.row,
        },
        disabled && dimmed,
      ]}
    >
      <TextStyleContext.Provider value={text}>
        <View
          style={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
          }}
        >
          <Content row textual={false} lines={undefined} divided={false}>
            {props.children}
          </Content>
        </View>
      </TextStyleContext.Provider>
      {selected === true && (
        <SymbolView
          {...unspoken}
          name="checkmark"
          size={17}
          tintColor={colors.accent}
        />
      )}
    </Pressable>
  );
}

export function DropdownMenuItem(props: ItemProps) {
  return <Item props={props} selected={null} act={undefined} stays={false} />;
}

export function DropdownMenuCheckboxItem({
  onCheckedChange,
  ...props
}: Omit<ItemProps, "checked"> & {
  readonly checked?: boolean | "indeterminate";
  readonly onCheckedChange?: (checked: boolean) => void;
}) {
  const { checked, ...rest } = props;
  return (
    <Item
      props={rest}
      selected={checked === true}
      act={() => onCheckedChange?.(checked !== true)}
      stays
    />
  );
}

const PickContext = createContext<{
  readonly value: string | null;
  readonly pick: (value: string) => void;
}>({ value: null, pick: () => {} });

interface PickProps {
  readonly value?: string;
  readonly onValueChange?: (value: string) => void;
  readonly children?: ReactNode;
}

export function DropdownMenuRadioGroup({
  value,
  onValueChange,
  children,
}: PickProps) {
  const pick = useMemo(
    () => ({
      value: value ?? null,
      pick: (next: string) => onValueChange?.(next),
    }),
    [value, onValueChange],
  );
  return <PickContext.Provider value={pick}>{children}</PickContext.Provider>;
}

export function DropdownMenuRadioItem(
  props: ItemProps & { readonly value: string },
) {
  const { value, pick } = useContext(PickContext);
  return (
    <Item
      props={props}
      selected={value === props.value}
      act={() => pick(props.value)}
      stays={false}
    />
  );
}

export function DropdownMenuLabel(props: ElementProps) {
  const collector = useContext(CollectContext);
  const { colors } = usePalette();
  useDeclared(collector, {
    ...ENTRY,
    kind: "label",
    title: linesOf(props.children).join(" "),
  });
  if (collector !== null) return null;
  return (
    <Text
      accessibilityRole="header"
      style={{
        color: colors.muted,
        fontSize: 13,
        lineHeight: 18,
        paddingHorizontal: 16,
      }}
    >
      {linesOf(props.children).join("\n")}
    </Text>
  );
}

export function DropdownMenuSeparator() {
  useDeclared(useContext(CollectContext), { ...ENTRY, kind: "separator" });
  return null;
}

export function DropdownMenuGroup({ children }: ElementProps) {
  return children;
}
export const DropdownMenuPortal = DropdownMenuGroup;
export function DropdownMenuShortcut(_props: ElementProps) {
  return null;
}

/** A menu inside the menu. */
export function DropdownMenuSub({ children }: ElementProps) {
  const outer = useContext(CollectContext);
  const { collector } = useCollector();
  const context = useMemo(() => ({ outer, collector }), [outer, collector]);
  return <SubContext.Provider value={context}>{children}</SubContext.Provider>;
}
const SubContext = createContext<{
  readonly outer: Collector | null;
  readonly collector: Collector;
} | null>(null);

export function DropdownMenuSubTrigger(props: ItemProps) {
  const sub = useContext(SubContext);
  const { disabled } = useElementState(props.disabled === true);
  useDeclared(sub?.outer ?? null, {
    ...ENTRY,
    title: named(props),
    symbol: symbolIn(flatten(props.children)),
    disabled,
    children: sub?.collector ?? null,
  });
  return sub?.outer === null ? (
    <DropdownMenuLabel>{props.children}</DropdownMenuLabel>
  ) : null;
}

export function DropdownMenuSubContent({ children }: ElementProps) {
  const sub = useContext(SubContext);
  return sub === null || sub.outer === null ? (
    children
  ) : (
    <CollectContext.Provider value={sub.collector}>
      {children}
    </CollectContext.Provider>
  );
}

/** A long press is the page's own here, so a context menu only draws its child. */
export function ContextMenuTrigger({ children }: TriggerProps) {
  return children;
}
export const ContextMenu = DropdownMenuGroup;
export const ContextMenuContent = DropdownMenuShortcut;
export {
  DropdownMenuItem as ContextMenuItem,
  DropdownMenuSeparator as ContextMenuSeparator,
  DropdownMenuCheckboxItem as ContextMenuCheckboxItem,
  DropdownMenuLabel as ContextMenuLabel,
  DropdownMenuRadioGroup as ContextMenuRadioGroup,
  DropdownMenuRadioItem as ContextMenuRadioItem,
  DropdownMenuSub as ContextMenuSub,
  DropdownMenuSubContent as ContextMenuSubContent,
  DropdownMenuSubTrigger as ContextMenuSubTrigger,
};

// ---- Select

const SelectContext = createContext<{
  readonly menu: MenuRoot;
  readonly value: string | null;
  readonly disabled: boolean;
} | null>(null);

interface SelectProps extends RootProps, PickProps {
  readonly defaultValue?: string;
  readonly disabled?: boolean;
}

export function Select(props: SelectProps) {
  const { onValueChange } = props;
  const menu = useMenuRoot(props);
  const [held, setHeld] = useState(props.defaultValue ?? null);
  const value = props.value ?? held;
  const { disabled } = useElementState(props.disabled === true);
  const pick = useMemo(
    () => ({
      value,
      pick: (next: string) => {
        setHeld(next);
        if (next !== value) onValueChange?.(next);
      },
    }),
    [value, onValueChange],
  );
  const context = useMemo(
    () => ({ menu, value, disabled }),
    [menu, value, disabled],
  );
  useEnriches();
  if (useContext(CollectContext) !== null) return null;
  return (
    <SelectContext.Provider value={context}>
      <MenuContext.Provider value={menu}>
        <PickContext.Provider value={pick}>
          {props.children}
        </PickContext.Provider>
      </MenuContext.Provider>
    </SelectContext.Provider>
  );
}

export function SelectTrigger(
  props: ElementProps & { readonly size?: string; readonly popup?: string },
) {
  const palette = usePalette();
  const select = useContext(SelectContext);
  const { colors } = palette;
  const { disabled } = useElementState(
    props.disabled === true || select?.disabled === true,
  );
  const { box } = resolveClasses(props.className, palette, {
    disabled,
    onPage: false,
  });
  const text = useMemo(
    () => ({ color: colors.muted, fontSize: 17, lineHeight: 22 }),
    [colors],
  );
  const wide = /(?:^|\s)w-full(?:\s|$)/.test(props.className ?? "");
  const label = props["aria-label"];
  const onPage = useContext(SurfaceContext) === "page";
  if (select === null) return null;
  return (
    <TitleContext.Provider value={label ?? ""}>
      <View style={wide ? styles.wide : [{ flexShrink: 1 }, layoutOf(box)]}>
        <Trigger menu={select.menu} disabled={disabled}>
          <View
            accessible
            accessibilityRole="button"
            accessibilityLabel={label}
            style={[
              styles.trigger,
              wide &&
                (onPage
                  ? [styles.row, { backgroundColor: colors.card }]
                  : [styles.field, { backgroundColor: colors.fill }]),
            ]}
          >
            {wide && onPage && (
              <Text
                numberOfLines={1}
                style={{ flex: 1, color: colors.text, fontSize: 17 }}
              >
                {label}
              </Text>
            )}
            <View style={wide && !onPage ? { flex: 1 } : { flexShrink: 1 }}>
              <TextStyleContext.Provider value={text}>
                <Content row textual={false} lines={1} divided={false}>
                  {props.children}
                </Content>
              </TextStyleContext.Provider>
            </View>
            <SymbolView
              {...unspoken}
              name="chevron.up.chevron.down"
              size={12}
              tintColor={colors.muted}
            />
          </View>
        </Trigger>
      </View>
    </TitleContext.Provider>
  );
}

export function SelectValue({
  placeholder,
  children,
}: {
  readonly placeholder?: ReactNode;
  readonly children?: ReactNode;
}) {
  const select = useContext(SelectContext);
  const { color } = useContext(TextStyleContext);
  const chosen = select?.menu.entries.find(
    (entry) => entry.value === select.value,
  );
  const [title] = chosen?.title.split("\n") ?? [];
  if (children !== undefined && children !== null)
    return (
      <Content row textual={false} lines={1} divided={false}>
        {children}
      </Content>
    );
  return (
    <Text
      numberOfLines={1}
      style={{ color, fontSize: 17, lineHeight: 22, flexShrink: 1 }}
    >
      {title ?? placeholder ?? ""}
    </Text>
  );
}

export function SelectContent(props: ElementProps) {
  return <Items title={props["aria-label"] ?? ""}>{props.children}</Items>;
}
export const SelectItem = DropdownMenuRadioItem;
export const SelectGroup = DropdownMenuGroup;
export const SelectLabel = DropdownMenuLabel;
export const SelectSeparator = DropdownMenuSeparator;

const styles = StyleSheet.create({
  wide: { alignSelf: "stretch" },
  trigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minHeight: 32,
  },
  row: {
    minHeight: 52,
    paddingHorizontal: 16,
    borderRadius: 22,
    borderCurve: "continuous",
  },
  field: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderCurve: "continuous",
  },
});
