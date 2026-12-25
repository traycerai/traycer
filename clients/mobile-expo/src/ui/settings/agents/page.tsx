import {
  useNavigation,
  usePreventRemove,
  type NavigationAction,
} from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ScrollView,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScopeLine, useGrouped, useListProps } from "../controls";
import {
  useBarButtons,
  useSettings,
  type BarButton,
  type Routes,
} from "../frame";
import { sectionLabel, type SettingsSectionId } from "../sections";
import { PageBarContext, type HeaderAction, type PageBar } from "./render/page";
import { ReferenceScope } from "./runtime";

type Scroll = NativeSyntheticEvent<NativeScrollEvent>;

const LEAVES_PAGE = new Set(["GO_BACK", "POP"]);

const toButton = ({ entry, press }: HeaderAction): BarButton => ({
  label: entry.title,
  symbol: entry.symbol ?? null,
  disabled: entry.disabled || entry.busy,
  onPress: press,
  menu: null,
});

/**
 * A section drawn from the reference app's own page. Its title, actions and
 * way back out of a part belong to the navigation bar, and leaving a part
 * returns to where its list was scrolled.
 */
export function SectionPage({
  section,
  children,
}: {
  section: SettingsSectionId;
  children: ReactNode;
}) {
  const navigation = useNavigation<NativeStackNavigationProp<Routes>>();
  const { environments } = useSettings();
  const list = useListProps();
  const [actions, setActions] = useState<readonly (readonly HeaderAction[])[]>(
    [],
  );
  const [title, setTitle] = useState<string | null>(null);
  const [back, setBack] = useState<{ readonly go: () => void } | null>(null);
  const [footer, setFooter] = useState<ReactNode>(null);
  const bar = useMemo<PageBar>(
    () => ({
      setActions(next) {
        setActions((held) => [...held, next]);
        return () => setActions((held) => held.filter((one) => one !== next));
      },
      setTitle(next) {
        setTitle(next);
        return () => setTitle((held) => (held === next ? null : held));
      },
      setBack(go) {
        const next = { go };
        setBack(next);
        return () => setBack((held) => (held === next ? null : held));
      },
      setFooter(next) {
        setFooter(next);
        return () => setFooter((held) => (held === next ? null : held));
      },
    }),
    [],
  );

  const name = sectionLabel(section, environments.pick);
  const inPart = back !== null;
  useLayoutEffect(() => {
    navigation.setOptions({
      title: title ?? name,
      headerBackTitle: inPart ? name : undefined,
      headerBackButtonMenuEnabled: !inPart,
    });
  }, [navigation, title, name, inPart]);
  useBarButtons("right", actions.flat().map(toButton));
  usePreventRemove(
    inPart,
    ({ data }: { data: { action: NavigationAction } }) => {
      if (LEAVES_PAGE.has(data.action.type)) back?.go();
      else navigation.dispatch(data.action);
    },
  );

  const scroll = useRef<ScrollViewInstance>(null);
  const top = useRef<number | null>(null);
  const at = useRef(0);
  const onScrollBeginDrag = useCallback(({ nativeEvent }: Scroll) => {
    top.current ??= nativeEvent.contentOffset.y;
  }, []);
  const onScroll = useCallback(({ nativeEvent }: Scroll) => {
    at.current = nativeEvent.contentOffset.y;
  }, []);
  useLayoutEffect(() => {
    // Before the first drag every part already starts at the top.
    if (!inPart || top.current === null) return undefined;
    const left = at.current;
    scroll.current?.scrollTo({ y: top.current, animated: false });
    return () => {
      requestAnimationFrame(() =>
        scroll.current?.scrollTo({ y: left, animated: false }),
      );
    };
  }, [inPart]);

  return (
    <>
      <ScrollView
        ref={scroll}
        {...list}
        automaticallyAdjustKeyboardInsets={footer === null}
        onScroll={onScroll}
        onScrollBeginDrag={onScrollBeginDrag}
        scrollEventThrottle={64}
        scrollToOverflowEnabled
      >
        <PageBarContext.Provider value={bar}>
          <View style={{ gap: 20 }}>
            <ScopeLine />
            {children}
          </View>
        </PageBarContext.Provider>
      </ScrollView>
      {footer !== null && <Footer>{footer}</Footer>}
    </>
  );
}

/** Under a page's scroll, above the keyboard or the home indicator. */
function Footer({ children }: { children: ReactNode }) {
  const { colors, page } = useGrouped();
  const { bottom } = useSafeAreaInsets();
  const { height } = useReanimatedKeyboardAnimation();
  const lifted = useAnimatedStyle(
    () => ({ paddingBottom: Math.max(bottom, 8 - height.get()) }),
    [bottom],
  );
  return (
    <Animated.View
      style={[
        styles.footer,
        { backgroundColor: page, borderTopColor: colors.border },
        lifted,
      ]}
    >
      <ReferenceScope pending={null}>{children}</ReferenceScope>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  footer: {
    paddingHorizontal: 16,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
