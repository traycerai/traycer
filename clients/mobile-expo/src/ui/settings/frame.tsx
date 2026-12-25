import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type ComponentType,
  type ReactNode,
} from "react";
import { Platform, Pressable, Text } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type {
  NativeStackHeaderItem,
  NativeStackNavigationOptions,
  NativeStackNavigationProp,
} from "@react-navigation/native-stack";
import type { SFSymbol } from "expo-symbols";
import type { SettingsSectionId } from "@/lib/settings-sections";
import type { ComputerClient } from "../../client";
import { useAppearance } from "../appearance";
import type { AccountReads } from "./accountReads";
import type { Remote } from "./controls";
import type { Environments } from "./environments";

/** A page pushed over a section: its own title, back button and scroll. */
export interface SettingsSubpage {
  readonly title: string;
  readonly body: ReactNode;
}

/** A system sheet. `"fit"` is as tall as its content; numbers are detents. */
export interface SettingsSheet {
  readonly title: string;
  readonly body: ReactNode;
  readonly detents: "fit" | readonly number[];
}

export interface SettingsFrame {
  readonly computer: ComputerClient;
  /** The connected computer, or null in the sample. */
  readonly remote: Remote | null;
  /** The signed-in account's calls, or null in the sample. */
  readonly account: AccountReads | null;
  readonly hostName: string;
  readonly environments: Environments;
  /** Show a section. `anchor` is a settings-search anchor to scroll to. */
  readonly open: (section: SettingsSectionId, anchor: string | null) => void;
  readonly push: (page: SettingsSubpage) => void;
  readonly present: (sheet: SettingsSheet) => void;
  /** Close the page or sheet on top. */
  readonly back: () => void;
  /** Leave Settings. */
  readonly close: () => void;
  readonly switchHost: () => void;
  readonly signOut: () => void;
  readonly startTask: () => void;
}

/**
 * What a section draws. A panel returns its own scroll container (`Page`, or a
 * `FlatList`/`SectionList` spread with `useListProps()`), so a long list stays
 * virtualized and the large title collapses with it.
 */
export type SettingsPanels = Partial<Record<SettingsSectionId, ComponentType>>;

const Context = createContext<SettingsFrame | null>(null);
export const SettingsFrameProvider = Context.Provider;

export function useSettings(): SettingsFrame {
  const frame = useContext(Context);
  if (frame === null) throw new Error("useSettings needs the settings frame");
  return frame;
}

/** The search anchor this section was opened at, for `Row` and `Group`. */
export const AnchorContext = createContext<string | null>(null);

/** For a page that opens a subpage to reach the row a search result names. */
export function useWantedAnchor(): string | null {
  return useContext(AnchorContext);
}

export type Routes = {
  index: undefined;
  section: { id: SettingsSectionId; anchor: string | null };
  page: { key: string };
  sheet: { key: string };
};

export interface BarButton {
  readonly label: string;
  readonly symbol: SFSymbol | null;
  readonly onPress: () => void;
  readonly disabled: boolean;
  /** Set to open a menu instead of calling `onPress`. */
  readonly menu:
    | readonly {
        readonly label: string;
        readonly symbol: SFSymbol | null;
        readonly checked: boolean;
        readonly destructive: boolean;
        readonly disabled: boolean;
        readonly onPress: () => void;
      }[]
    | null;
}

function nativeItem(button: BarButton): NativeStackHeaderItem {
  const shared = {
    label: button.label,
    accessibilityLabel: button.label,
    disabled: button.disabled,
    icon:
      button.symbol === null
        ? undefined
        : { type: "sfSymbol" as const, name: button.symbol },
  };
  return button.menu === null
    ? { type: "button", ...shared, onPress: button.onPress }
    : {
        type: "menu",
        ...shared,
        menu: {
          items: button.menu.map((item) => ({
            type: "action" as const,
            label: item.label,
            icon:
              item.symbol === null
                ? undefined
                : { type: "sfSymbol" as const, name: item.symbol },
            state: item.checked ? ("on" as const) : ("off" as const),
            destructive: item.destructive,
            disabled: item.disabled,
            onPress: item.onPress,
          })),
        },
      };
}

function BarText({ button }: { button: BarButton }) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={button.label}
      disabled={button.disabled}
      onPress={button.onPress}
      style={{ padding: 10, opacity: button.disabled ? 0.4 : 1 }}
    >
      <Text style={{ color: colors.text, fontSize: 16, fontWeight: "600" }}>
        {button.label}
      </Text>
    </Pressable>
  );
}

export function barOptions(
  side: "left" | "right",
  buttons: readonly BarButton[],
): NativeStackNavigationOptions {
  const native = () => buttons.map(nativeItem);
  const fallback = () => (
    <>
      {buttons.map((button) => (
        <BarText key={button.label} button={button} />
      ))}
    </>
  );
  if (Platform.OS === "ios")
    return side === "left"
      ? { unstable_headerLeftItems: native }
      : { unstable_headerRightItems: native };
  return side === "left" ? { headerLeft: fallback } : { headerRight: fallback };
}

/** All of `buttons` that the bar draws. */
function shownIn(buttons: readonly BarButton[]): string {
  return JSON.stringify(
    buttons.map(({ label, symbol, disabled, menu }) => [
      label,
      symbol,
      disabled,
      menu?.map((item) => [
        item.label,
        item.symbol,
        item.checked,
        item.destructive,
        item.disabled,
      ]) ?? null,
    ]),
  );
}

/**
 * Navigation-bar buttons for the page this is called from. The bar gets new
 * ones only when they look different, because that closes a menu open in it.
 */
export function useBarButtons(
  side: "left" | "right",
  buttons: readonly BarButton[],
) {
  const navigation = useNavigation<NativeStackNavigationProp<Routes>>();
  const latest = useRef(buttons);
  useLayoutEffect(() => {
    latest.current = buttons;
  });
  const shown = shownIn(buttons);
  useLayoutEffect(() => {
    navigation.setOptions(
      barOptions(
        side,
        latest.current.map((button, index) => ({
          ...button,
          onPress: () => latest.current[index]?.onPress(),
          menu:
            button.menu?.map((item, at) => ({
              ...item,
              onPress: () => latest.current[index]?.menu?.[at]?.onPress(),
            })) ?? null,
        })),
      ),
    );
  }, [navigation, side, shown]);
}

/**
 * The system search field in this page's navigation bar. `onChange` must be
 * stable (a state setter).
 */
export function usePageSearch(
  placeholder: string,
  onChange: (query: string) => void,
) {
  const navigation = useNavigation<NativeStackNavigationProp<Routes>>();
  useLayoutEffect(() => {
    navigation.setOptions({
      headerSearchBarOptions: {
        placeholder,
        placement: "stacked",
        hideWhenScrolling: false,
        autoCapitalize: "none",
        onChangeText: (event) => onChange(event.nativeEvent.text),
        onCancelButtonPress: () => onChange(""),
      },
    });
  }, [navigation, placeholder, onChange]);
}
