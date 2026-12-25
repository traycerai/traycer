import type {
  NativeStackHeaderItem,
  NativeStackNavigationOptions,
} from "@react-navigation/native-stack";
import type { SFSymbol } from "expo-symbols";
import { createContext, use, useLayoutEffect, useRef } from "react";

/** One row of a native menu: a bar button's, a pull-down's or a long press's. */
export interface MenuItem {
  title: string;
  subtitle?: string;
  symbol?: SFSymbol;
  /** Draws a tick. */
  selected?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  /** Opens a second level, or a divided group when `inline`. */
  children?: readonly MenuItem[];
  inline?: boolean;
}

/** A button in the navigation bar. With `menu` it opens a native menu. */
export interface BarButton {
  label: string;
  /** Without a symbol the button shows its label, as Done and Cancel do. */
  symbol?: SFSymbol;
  onPress?: () => void;
  menu?: readonly MenuItem[];
  prominent?: boolean;
  disabled?: boolean;
  /** A count beside the button, or `true` for a plain dot. */
  badge?: number | boolean;
}

export interface BarSearch {
  placeholder: string;
  onChange: (text: string) => void;
  onSubmit?: (text: string) => void;
  onCancel?: () => void;
  autoFocus?: boolean;
}

export interface Bar {
  title?: string;
  /** The large title that shrinks as the list scrolls. */
  large?: boolean;
  left?: readonly BarButton[];
  right?: readonly BarButton[];
  search?: BarSearch;
}

export type SetBar = (bar: Bar | null) => void;
export const BarContext = createContext<SetBar | null>(null);

/**
 * Sets the bar over the calling screen for as long as it is mounted. The bar is
 * compared by content, and a press always runs the latest callback, so callers
 * pass a fresh object each render without memoizing.
 */
export function useBar(bar: Bar | null) {
  const set = use(BarContext);
  const latest = useRef(bar);
  const key = JSON.stringify(bar);
  useLayoutEffect(() => {
    latest.current = bar;
  });
  useLayoutEffect(() => {
    set?.(latest.current && live(latest.current, () => latest.current));
  }, [set, key]);
  // A layout effect, so that it runs before the next caller sets its own bar.
  useLayoutEffect(() => () => set?.(null), [set]);
}

function live(bar: Bar, read: () => Bar | null): Bar {
  const search = bar.search;
  return {
    ...bar,
    left: bar.left?.map((item, i) => liveButton(item, () => read()?.left?.[i])),
    right: bar.right?.map((item, i) =>
      liveButton(item, () => read()?.right?.[i]),
    ),
    search: search && {
      ...search,
      onChange: (text) => read()?.search?.onChange(text),
      onSubmit: (text) => read()?.search?.onSubmit?.(text),
      onCancel: () => read()?.search?.onCancel?.(),
    },
  };
}
function liveButton(
  button: BarButton,
  read: () => BarButton | undefined,
): BarButton {
  return {
    ...button,
    onPress: () => read()?.onPress?.(),
    menu: button.menu?.map((item, i) =>
      liveItem(item, () => read()?.menu?.[i]),
    ),
  };
}
function liveItem(item: MenuItem, read: () => MenuItem | undefined): MenuItem {
  return {
    ...item,
    onPress: () => read()?.onPress?.(),
    children: item.children?.map((child, i) =>
      liveItem(child, () => read()?.children?.[i]),
    ),
  };
}

type MenuEntries = Extract<
  NativeStackHeaderItem,
  { type: "menu" }
>["menu"]["items"];

function menuItems(items: readonly MenuItem[]): MenuEntries {
  return items.map((item) => {
    const icon = item.symbol && {
      type: "sfSymbol" as const,
      name: item.symbol,
    };
    return item.children
      ? {
          type: "submenu" as const,
          label: item.title,
          icon,
          inline: item.inline,
          destructive: item.destructive,
          items: menuItems(item.children),
        }
      : {
          type: "action" as const,
          label: item.title,
          description: item.subtitle,
          icon,
          state: item.selected ? ("on" as const) : ("off" as const),
          destructive: item.destructive,
          disabled: item.disabled,
          onPress: () => item.onPress?.(),
        };
  });
}

/** Bar buttons as native `UIBarButtonItem`s. */
export function headerItems(
  buttons: readonly BarButton[],
): NativeStackHeaderItem[] {
  return buttons.map((button) => {
    const shared = {
      label: button.symbol ? "" : button.label,
      accessibilityLabel: button.label,
      icon: button.symbol && {
        type: "sfSymbol" as const,
        name: button.symbol,
      },
      disabled: button.disabled,
      variant: button.prominent ? ("prominent" as const) : ("plain" as const),
      badge: button.badge
        ? { value: button.badge === true ? "" : button.badge }
        : undefined,
    };
    return button.menu
      ? {
          ...shared,
          type: "menu" as const,
          menu: { items: menuItems(button.menu) },
        }
      : {
          ...shared,
          type: "button" as const,
          onPress: () => button.onPress?.(),
        };
  });
}

export function searchOptions(
  search: BarSearch,
): NonNullable<NativeStackNavigationOptions["headerSearchBarOptions"]> {
  return {
    placeholder: search.placeholder,
    autoFocus: search.autoFocus,
    hideWhenScrolling: false,
    obscureBackground: false,
    autoCapitalize: "none",
    onChangeText: (event) => search.onChange(event.nativeEvent.text),
    onSearchButtonPress: (event) => search.onSubmit?.(event.nativeEvent.text),
    onCancelButtonPress: () => {
      search.onChange("");
      search.onCancel?.();
    },
  };
}
