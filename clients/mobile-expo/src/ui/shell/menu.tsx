import { MenuView, type MenuAction } from "@expo/ui/community/menu";
import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import type { MenuItem } from "./bar";

/** Opens a native pull-down menu on tap. `children` is the face it draws. */
export function MenuButton({
  items,
  title,
  children,
  style,
}: {
  items: readonly MenuItem[];
  title?: string;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <NativeMenu items={items} title={title} style={style} hold={false}>
      {children}
    </NativeMenu>
  );
}

/** Opens the native context menu on a long press. Taps go to `children`. */
export function ContextMenu({
  items,
  title,
  children,
  style,
}: {
  items: readonly MenuItem[];
  title?: string;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  if (!items.length) return children;
  return (
    <NativeMenu items={items} title={title} style={style} hold>
      {children}
    </NativeMenu>
  );
}

/**
 * The items of a `ContextMenu` as VoiceOver actions, to spread on the row
 * inside it: a long press is not something VoiceOver offers by itself.
 */
export function menuAccessibility(items: readonly MenuItem[]) {
  const choices = flat(items);
  return {
    accessibilityActions: choices.map(({ title }) => ({
      name: title,
      label: title,
    })),
    onAccessibilityAction: (event: { nativeEvent: { actionName: string } }) =>
      choices
        .find(({ title }) => title === event.nativeEvent.actionName)
        ?.onPress?.(),
  };
}
function flat(items: readonly MenuItem[]): MenuItem[] {
  return items.flatMap((item) => {
    if (item.disabled) return [];
    return item.children ? flat(item.children) : [item];
  });
}

function NativeMenu({
  items,
  title,
  children,
  style,
  hold,
}: {
  items: readonly MenuItem[];
  title: string | undefined;
  children: ReactNode;
  style: StyleProp<ViewStyle>;
  hold: boolean;
}) {
  return (
    <MenuView
      actions={toActions(items, "")}
      title={title}
      style={style}
      shouldOpenOnLongPress={hold}
      onPressAction={(event) =>
        find(items, event.nativeEvent.event)?.onPress?.()
      }
    >
      {children}
    </MenuView>
  );
}

// An item's id is its path of positions, so two items may share a title.
function toActions(items: readonly MenuItem[], prefix: string): MenuAction[] {
  return items.map((item, index) => {
    const id = prefix + index;
    return {
      id,
      title: item.title,
      image: item.symbol,
      state: item.selected ? "on" : undefined,
      attributes: { destructive: item.destructive, disabled: item.disabled },
      displayInline: item.inline,
      subactions: item.children && toActions(item.children, id + "."),
    };
  });
}
function find(items: readonly MenuItem[], id: string): MenuItem | undefined {
  const [first, ...rest] = id.split(".");
  const item = items[Number(first)];
  return rest.length ? find(item?.children ?? [], rest.join(".")) : item;
}
