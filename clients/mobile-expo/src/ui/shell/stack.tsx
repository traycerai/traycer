import {
  createNavigationContainerRef,
  NavigationContainer,
  StackActions,
  useIsFocused,
  useNavigation,
  type RouteProp,
} from "@react-navigation/native";
import {
  createNativeStackNavigator,
  type NativeStackNavigationOptions,
} from "@react-navigation/native-stack";
import {
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { AppState, Platform, StyleSheet, Text, View } from "react-native";
import { common, useAppearance } from "../appearance";
import { BarContext, headerItems, searchOptions, type Bar } from "./bar";
import {
  NavigatorContext,
  type Detents,
  type Navigator,
  type Screen,
  type SheetScreen,
} from "./navigator";
import { IconButton } from "./controls";
import { MenuButton } from "./menu";
import { Guard } from "./Guard";
import { NeedsComputer, useWaiting } from "./Waiting";

type Params = {
  stage: undefined;
  screen: { id: string };
  sheet: { id: string };
};
type InnerParams = { root: { id: string }; screen: { id: string } };

const Root = createNativeStackNavigator<Params>();
const Inner = createNativeStackNavigator<InnerParams>();
const container = createNavigationContainerRef<Params>();

// Screens hold a render function, which a route's params must not carry. A
// screen lives here from the moment it is pushed until its route is gone.
const screens = new Map<string, SheetScreen>();
const listeners = new Set<() => void>();
const still = new Set<string>();
let nextId = 0;
function register(screen: SheetScreen) {
  const id = String(++nextId);
  screens.set(id, screen);
  return id;
}
/** Replaces what an open screen draws. Used by the declarative `Sheet`. */
export function updateScreen(id: string, screen: SheetScreen) {
  if (!screens.has(id)) return;
  screens.set(id, screen);
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function useScreen(id: string) {
  return useSyncExternalStore(subscribe, () => screens.get(id) ?? null);
}
function useRelease(id: string) {
  useEffect(
    () => () => {
      const screen = screens.get(id);
      screens.delete(id);
      screen?.onClose?.();
    },
    [id],
  );
}

// A link or a tapped notification can ask for a screen before the first one is
// up.
const waiting: (() => void)[] = [];
function whenReady(run: () => void) {
  if (container.isReady()) run();
  else waiting.push(run);
}

export function presentSheet(sheet: SheetScreen) {
  const id = register(sheet);
  whenReady(() => container.dispatch(StackActions.push("sheet", { id })));
  return id;
}
function rootRoutes() {
  return container.isReady() ? (container.getRootState()?.routes ?? []) : [];
}
function pop(count: number) {
  if (count > 0) container.dispatch(StackActions.pop(count));
}
/** Closes this sheet and whatever is above it. */
export function dismissSheet(id: string) {
  const routes = rootRoutes();
  const index = routes.findIndex(
    (route) => route.params && "id" in route.params && route.params.id === id,
  );
  if (index > 0) pop(routes.length - index);
}
/**
 * Closes every sheet, then pushes on the app's own stack. Without `animated`
 * the screen is simply there, for when the page is sliding back from under the
 * drawer already.
 */
export function pushRoot(screen: Screen, animated: boolean) {
  const routes = rootRoutes();
  const first = routes.findIndex((route) => route.name === "sheet");
  if (first > 0) pop(routes.length - first);
  const id = register({ ...screen, detents: "full" });
  if (!animated) still.add(id);
  whenReady(() => container.dispatch(StackActions.push("screen", { id })));
}
export function dismissAll() {
  pop(rootRoutes().length - 1);
}
export function canGoBack() {
  return container.isReady() && container.canGoBack();
}

/** `true` while the calling screen is in front and the app is in use. */
export function useScreenActive() {
  const focused = useIsFocused();
  const [inUse, setInUse] = useState(AppState.currentState !== "background");
  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) =>
      setInUse(state !== "background"),
    );
    return () => listener.remove();
  }, []);
  return focused && inUse;
}

function useBarOptions() {
  const { colors, dark } = useAppearance();
  return useMemo(
    (): NativeStackNavigationOptions => ({
      statusBarStyle: dark ? "light" : "dark",
      headerTintColor: colors.text,
      headerTitleStyle: { color: colors.text },
      headerLargeTitleStyle: { color: colors.text },
      headerStyle: { backgroundColor: colors.background },
      headerShadowVisible: false,
      headerLargeTitleShadowVisible: false,
      headerBackButtonDisplayMode: "minimal",
      contentStyle: { backgroundColor: colors.background },
    }),
    [colors, dark],
  );
}

const titleInContent =
  Platform.OS === "ios" && Number.parseInt(String(Platform.Version), 10) >= 26;
/**
 * How a bar of this colour meets what is under it. Below a small title the
 * screen starts under the bar; a search field alone would put it behind. A
 * large title belongs to the screen's list, which does run behind the bar, and
 * from iOS 26 a bar with a colour of its own hides that title.
 */
export function barOver(
  large: boolean,
  color: string,
): NativeStackNavigationOptions {
  return {
    headerLargeTitleEnabled: large,
    headerTransparent: large ? undefined : false,
    headerStyle: {
      backgroundColor: large && titleInContent ? "transparent" : color,
    },
  };
}

/** Hands `useBar` calls in `children` to the native bar of this route. */
function NativeBar({
  title,
  leading,
  children,
}: {
  title: string;
  leading: Bar["left"];
  children: ReactNode;
}) {
  const navigation = useNavigation();
  const { colors } = useAppearance();
  const inSheet = navigation.getParent() !== undefined;
  const color = inSheet ? colors.sheet : colors.background;
  const [large, setLarge] = useState(false);
  const set = useCallback(
    (bar: Bar | null) => {
      setLarge(!!bar?.large);
      const left = bar?.left ?? leading;
      const right = bar?.right;
      const options: NativeStackNavigationOptions = {
        title: bar?.title ?? title,
        ...barOver(!!bar?.large, color),
        headerSearchBarOptions: bar?.search && searchOptions(bar.search),
      };
      if (Platform.OS === "ios") {
        options.unstable_headerLeftItems = left && (() => headerItems(left));
        options.unstable_headerRightItems = right && (() => headerItems(right));
      } else {
        options.headerLeft = left && (() => <Buttons items={left} />);
        options.headerRight = right && (() => <Buttons items={right} />);
      }
      navigation.setOptions(options);
    },
    [navigation, title, leading, color],
  );
  const body = <BarContext value={set}>{children}</BarContext>;
  return inSheet ? <SheetBody large={large}>{body}</SheetBody> : body;
}

/**
 * Keeps a screen inside a sheet at its own size. `react-native-screens` gives
 * the whole sheet's height to the first scroll view it finds among a screen's
 * children, or by following first children, which hides the end of a list and
 * whatever is above it. A large title follows that scroll view, so it can only
 * be hidden from the first search.
 */
export function SheetBody({
  large,
  children,
}: {
  large: boolean;
  children: ReactNode;
}) {
  return (
    <View collapsable={false} style={common.fill}>
      {!large && <View collapsable={false} />}
      {children}
    </View>
  );
}
export function Buttons({ items }: { items: NonNullable<Bar["right"]> }) {
  return (
    <View style={{ flexDirection: "row" }}>
      {items.map((item, index) =>
        item.menu ? (
          <MenuButton key={index} items={item.menu}>
            <IconButton
              symbol={item.symbol ?? "ellipsis"}
              label={item.label}
              onPress={null}
            />
          </MenuButton>
        ) : (
          <IconButton
            key={index}
            symbol={item.symbol}
            label={item.label}
            badge={item.badge}
            disabled={item.disabled}
            onPress={() => item.onPress?.()}
          />
        ),
      )}
    </View>
  );
}

function ScreenRoute({
  route,
}: {
  route: RouteProp<{ screen: { id: string } }, "screen">;
}) {
  const { id } = route.params;
  const screen = useScreen(id);
  const navigation = useNavigation();
  useRelease(id);
  // Only the push goes unanimated. Going back slides as usual.
  useEffect(() => {
    if (!still.delete(id)) return;
    const options: NativeStackNavigationOptions = { animation: "default" };
    navigation.setOptions(options);
  }, [id, navigation]);
  if (!screen) return null;
  return (
    <Nested>
      <NativeBar title={screen.title} leading={undefined}>
        <Contents screen={screen} />
      </NativeBar>
    </Nested>
  );
}

function Contents({ screen }: { screen: Screen }) {
  const body = <Drawn screen={screen} />;
  return (
    <Guard name="This screen">
      {screen.offline ? body : <NeedsComputer>{body}</NeedsComputer>}
    </Guard>
  );
}
// `render` runs in here so that the guard sees it fail.
function Drawn({ screen }: { screen: Screen }) {
  return screen.render();
}

/** `push` and `back` act on the stack the caller is in. */
function Nested({ children }: { children: ReactNode }) {
  const outer = use(NavigatorContext);
  const navigation = useNavigation();
  const value = useMemo(
    (): Navigator | null =>
      outer && {
        ...outer,
        push: (screen: Screen) =>
          navigation.dispatch(
            StackActions.push("screen", {
              id: register({ ...screen, detents: "full" }),
            }),
          ),
        back: () => {
          if (navigation.canGoBack()) navigation.goBack();
        },
      },
    [outer, navigation],
  );
  return <NavigatorContext value={value}>{children}</NavigatorContext>;
}

function SheetRoute({ route }: { route: RouteProp<Params, "sheet"> }) {
  const { id } = route.params;
  const { colors } = useAppearance();
  const options = useBarOptions();
  const sheet = useScreen(id);
  const waiting = useWaiting();
  useRelease(id);
  if (!sheet) return null;
  // A bare sheet draws its own bar, which is not there while the app waits.
  const bare = sheet.bare && !waiting;
  if (sheet.detents === "fit")
    return (
      <Nested>
        <FitSheet sheet={sheet} />
      </Nested>
    );
  return (
    <Inner.Navigator
      screenOptions={{
        ...options,
        headerStyle: { backgroundColor: colors.sheet },
        contentStyle: { backgroundColor: colors.sheet },
      }}
    >
      <Inner.Screen
        name="root"
        component={SheetRoot}
        initialParams={{ id }}
        options={{ title: sheet.title, headerShown: !bare }}
      />
      <Inner.Screen name="screen" component={ScreenRoute} options={titleFor} />
    </Inner.Navigator>
  );
}
function SheetRoot({ route }: { route: RouteProp<InnerParams, "root"> }) {
  const sheet = useScreen(route.params.id);
  const navigation = useNavigation();
  const leading = useMemo(
    () => [
      {
        label: "Close",
        symbol: "xmark" as const,
        onPress: () => navigation.getParent()?.goBack(),
      },
    ],
    [navigation],
  );
  if (!sheet) return null;
  return (
    <Nested>
      <NativeBar title={sheet.title} leading={leading}>
        <Contents screen={sheet} />
      </NativeBar>
    </Nested>
  );
}
function FitSheet({ sheet }: { sheet: SheetScreen }) {
  const { colors } = useAppearance();
  const [bar, setBar] = useState<Bar | null>(null);
  return (
    <BarContext value={setBar}>
      <View style={{ backgroundColor: colors.sheet, paddingTop: 14 }}>
        {!sheet.bare && (
          <View style={styles.fitBar}>
            <View style={common.fill}>
              {bar?.left && <Buttons items={bar.left} />}
            </View>
            <Text
              accessibilityRole="header"
              numberOfLines={1}
              style={[styles.fitTitle, { color: colors.text }]}
            >
              {bar?.title ?? sheet.title}
            </Text>
            <View style={[common.fill, { alignItems: "flex-end" }]}>
              {bar?.right && <Buttons items={bar.right} />}
            </View>
          </View>
        )}
        <Contents screen={sheet} />
      </View>
    </BarContext>
  );
}

function titleFor({ route }: { route: { params: { id: string } } }) {
  const { id } = route.params;
  return {
    title: screens.get(id)?.title ?? "",
    animation: still.has(id) ? ("none" as const) : ("default" as const),
  };
}
function detentsOf(detents: Detents) {
  if (detents === "fit") return "fitToContents" as const;
  if (detents === "half") return [0.55, 1];
  return detents === "full" ? [1] : [...detents];
}

/** The app's one native stack: the stage, then whatever is pushed or presented. */
export function AppStack({
  stage,
  onChange,
}: {
  stage: () => ReactNode;
  onChange: (depth: number) => void;
}) {
  const theme = useAppearance();
  const options = useBarOptions();
  const { colors } = theme;
  return (
    <NavigationContainer
      ref={container}
      theme={theme}
      onReady={() => {
        onChange(0);
        for (const run of waiting.splice(0)) run();
      }}
      onStateChange={(state) => onChange((state?.routes.length ?? 1) - 1)}
    >
      <Root.Navigator screenOptions={options}>
        <Root.Screen
          name="stage"
          component={stage}
          options={{ headerShown: false }}
        />
        <Root.Screen name="screen" component={ScreenRoute} options={titleFor} />
        <Root.Screen
          name="sheet"
          component={SheetRoute}
          options={({ route }) => {
            const sheet = screens.get(route.params.id);
            return {
              headerShown: false,
              presentation: "formSheet",
              sheetAllowedDetents: detentsOf(sheet?.detents ?? "full"),
              sheetGrabberVisible: !sheet?.locked,
              gestureEnabled: !sheet?.locked,
              contentStyle: { backgroundColor: colors.sheet },
            };
          }}
        />
      </Root.Navigator>
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  fitBar: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    paddingHorizontal: 10,
  },
  fitTitle: { fontSize: 17, fontWeight: "600" },
});
