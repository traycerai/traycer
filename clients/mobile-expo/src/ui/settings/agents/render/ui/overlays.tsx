import { SymbolView } from "expo-symbols";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import {
  CollectContext,
  useCollector,
  type Collector,
  type Entry,
} from "../collect";
import { Content, Run, flatten, isRun, wordsOf } from "../content";
import {
  FormContext,
  InTextContext,
  ReasonContext,
  SurfaceContext,
  TextStyleContext,
  usePalette,
} from "../context";
import type { ElementProps } from "../elements";
import { dimmed, pressedBox, unspoken } from "../elements";
import { PageBarContext } from "../page";
import { resolveClasses } from "../style";
import { Toasts } from "../../../../shell/toast";
import { BarContext } from "./bar";
import { Slot, onlyElement } from "./slot";

interface Overlay {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}
const OverlayContext = createContext<Overlay>({
  open: false,
  setOpen: () => {},
});

const TitleContext = createContext<((title: string | null) => void) | null>(
  null,
);

interface RootProps {
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children?: ReactNode;
}

/** Whether a page's overlay is open, held here where the page does not hold it. */
export function useOverlay({
  open,
  defaultOpen,
  onOpenChange,
}: RootProps): Overlay {
  const [held, setHeld] = useState(defaultOpen === true);
  const shown = open ?? held;
  return useMemo(
    () => ({
      open: shown,
      setOpen: (next: boolean) => {
        setHeld(next);
        onOpenChange?.(next);
      },
    }),
    [shown, onOpenChange],
  );
}

export function Dialog(props: RootProps) {
  return (
    <OverlayContext.Provider value={useOverlay(props)}>
      {props.children}
    </OverlayContext.Provider>
  );
}

interface TriggerProps extends ElementProps {
  readonly asChild?: boolean;
}

export function DialogTrigger({ asChild, ...props }: TriggerProps) {
  const { open, setOpen } = useContext(OverlayContext);
  const press = () => setOpen(!open);
  if (asChild === true) return <Slot {...props} onClick={press} />;
  return (
    <Pressable accessibilityRole="button" onPress={press}>
      <Content row={false} textual={false} lines={undefined} divided={false}>
        {props.children}
      </Content>
    </Pressable>
  );
}

export function DialogClose({ asChild, ...props }: TriggerProps) {
  const { setOpen } = useContext(OverlayContext);
  const press = () => setOpen(false);
  if (asChild === true) return <Slot {...props} onClick={press} />;
  return (
    <Pressable accessibilityRole="button" onPress={press}>
      <Content row={false} textual={false} lines={undefined} divided={false}>
        {props.children}
      </Content>
    </Pressable>
  );
}

export interface ContentProps extends ElementProps {
  readonly showCloseButton?: boolean;
  readonly closeDisabled?: boolean;
  readonly onOpenAutoFocus?: (event: Event) => void;
  readonly onCloseAutoFocus?: (event: Event) => void;
  readonly onFocusReturnComplete?: () => void;
}

const InPlaceContext = createContext(false);

/** Draws the overlay in `children` where it stands, not in a sheet of its own. */
export function InPlaceOverlay({ children }: { children: ReactNode }) {
  return <InPlaceContext.Provider value>{children}</InPlaceContext.Provider>;
}

export function DialogContent(props: ContentProps) {
  const { open, setOpen } = useContext(OverlayContext);
  const collecting = useContext(CollectContext) !== null;
  if (useContext(InPlaceContext))
    return (
      <InPlaceContext.Provider value={false}>
        <Content row={false} textual={false} lines={undefined} divided={false}>
          {props.children}
        </Content>
      </InPlaceContext.Provider>
    );
  if (!open || collecting) return null;
  return (
    <SheetBody
      title={props["aria-label"] ?? null}
      locked={props.closeDisabled === true}
      close={() => setOpen(false)}
      onShown={props.onOpenAutoFocus}
      onClosed={() => {
        props.onCloseAutoFocus?.(new Event("close"));
        props.onFocusReturnComplete?.();
      }}
    >
      {props.children}
    </SheetBody>
  );
}

/** A system page sheet around `children`, with the page's own contexts. */
export function SheetBody({
  title,
  locked,
  close,
  onShown,
  onClosed,
  children,
}: {
  title: string | null;
  locked: boolean;
  close: () => void;
  onShown: ((event: Event) => void) | undefined;
  onClosed: () => void;
  children: ReactNode;
}) {
  const { colors } = usePalette();
  const [said, setSaid] = useState<string | null>(null);
  // A swipe takes the sheet down before the page is asked, so a page that
  // stays open gets a new one.
  const [attempt, setAttempt] = useState(0);
  const [asked, setAsked] = useState(false);
  const { collector, entries } = useCollector();
  useEffect(() => {
    if (!asked) return;
    const timer = setTimeout(() => {
      setAsked(false);
      setAttempt((count) => count + 1);
    }, 350);
    return () => clearTimeout(timer);
  }, [asked]);
  const heard = useRef({ onShown, onClosed });
  heard.current = { onShown, onClosed };
  useEffect(() => {
    heard.current.onShown?.(new Event("open"));
    return () => heard.current.onClosed();
  }, []);
  const primary = entries.findLast((entry) => entry.primary);
  const leave = entries.find((entry) => entry !== primary);
  const rest = entries.filter((entry) => entry !== primary && entry !== leave);
  return (
    <Modal
      key={attempt}
      visible
      animationType="slide"
      presentationStyle="pageSheet"
      allowSwipeDismissal={!locked}
      onRequestClose={() => {
        if (locked) return;
        setAsked(true);
        close();
      }}
    >
      <Reset>
        <SafeAreaProvider style={{ backgroundColor: colors.sheet }}>
          <SheetBar
            title={said ?? title ?? ""}
            leave={leave ?? null}
            primary={primary ?? null}
            close={close}
            locked={locked}
            press={(entry) => collector.press(entry)}
          />
          <TitleContext.Provider value={setSaid}>
            <FooterContext.Provider value={collector}>
              <SheetScroll>
                {children}
                {rest.map((entry) => (
                  <SheetAction
                    key={entry.title}
                    entry={entry}
                    press={() => collector.press(entry)}
                  />
                ))}
              </SheetScroll>
            </FooterContext.Provider>
          </TitleContext.Provider>
          <Toasts />
        </SafeAreaProvider>
      </Reset>
    </Modal>
  );
}

const FooterContext = createContext<Collector | null>(null);

/** A sheet starts over: nothing it sits in styles or holds what it draws. */
function Reset({ children }: { children: ReactNode }) {
  return (
    <InTextContext.Provider value={false}>
      <TextStyleContext.Provider value={plain}>
        <SurfaceContext.Provider value="page">
          <ReasonContext.Provider value={null}>
            <BarContext.Provider value={null}>
              <FormContext.Provider value={null}>
                <PageBarContext.Provider value={null}>
                  {children}
                </PageBarContext.Provider>
              </FormContext.Provider>
            </BarContext.Provider>
          </ReasonContext.Provider>
        </SurfaceContext.Provider>
      </TextStyleContext.Provider>
    </InTextContext.Provider>
  );
}
const plain = {};

function SheetScroll({ children }: { children: ReactNode }) {
  const { bottom } = useSafeAreaInsets();
  return (
    <ScrollView
      automaticallyAdjustKeyboardInsets
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{
        gap: 16,
        paddingHorizontal: 16,
        paddingTop: 8,
        paddingBottom: bottom + 24,
      }}
    >
      <Content row={false} textual={false} lines={undefined} divided={false}>
        {children}
      </Content>
    </ScrollView>
  );
}

function SheetBar({
  title,
  leave,
  primary,
  close,
  locked,
  press,
}: {
  title: string;
  leave: Entry | null;
  primary: Entry | null;
  close: () => void;
  locked: boolean;
  press: (entry: Entry) => void;
}) {
  const { colors } = usePalette();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        minHeight: 56,
        paddingHorizontal: 16,
        paddingTop: 6,
        gap: 12,
      }}
    >
      <View style={{ flex: 1, alignItems: "flex-start" }}>
        {leave === null ? (
          !locked && (
            <Pressable
              accessibilityLabel="Close"
              accessibilityRole="button"
              hitSlop={10}
              onPress={close}
              style={({ pressed }) => [
                {
                  width: 32,
                  height: 32,
                  borderRadius: 16,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.fill,
                },
                pressed && pressedBox,
              ]}
            >
              <SymbolView
                {...unspoken}
                name="xmark"
                size={13}
                tintColor={colors.text}
              />
            </Pressable>
          )
        ) : (
          <BarWord entry={leave} press={() => press(leave)} />
        )}
      </View>
      <Text
        accessibilityRole="header"
        numberOfLines={2}
        style={{
          flexShrink: 1,
          maxWidth: "58%",
          color: colors.text,
          fontSize: 17,
          lineHeight: 21,
          fontWeight: "600",
          textAlign: "center",
        }}
      >
        {title}
      </Text>
      <View style={{ flex: 1, alignItems: "flex-end" }}>
        {primary !== null && (
          <BarWord entry={primary} press={() => press(primary)} />
        )}
      </View>
    </View>
  );
}

function BarWord({ entry, press }: { entry: Entry; press: () => void }) {
  const { colors } = usePalette();
  const ink = entry.destructive ? colors.danger : colors.accent;
  if (entry.busy) return <ActivityIndicator color={colors.muted} />;
  return (
    <Pressable
      accessibilityLabel={entry.title}
      accessibilityRole="button"
      accessibilityState={{ disabled: entry.disabled }}
      hitSlop={12}
      onPress={press}
      style={({ pressed }) => [entry.disabled && dimmed, pressed && pressedBox]}
    >
      {entry.symbol === undefined ? (
        <Text
          numberOfLines={2}
          style={{
            color: ink,
            fontSize: 17,
            lineHeight: 21,
            fontWeight: entry.primary ? "600" : "400",
          }}
        >
          {entry.title}
        </Text>
      ) : (
        <SymbolView
          {...unspoken}
          name={entry.symbol}
          size={20}
          tintColor={ink}
        />
      )}
    </Pressable>
  );
}

/** An action a sheet's bar has no room for. */
function SheetAction({ entry, press }: { entry: Entry; press: () => void }) {
  const { colors } = usePalette();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: entry.disabled, busy: entry.busy }}
      onPress={press}
      style={({ pressed }) => [
        {
          minHeight: 50,
          borderRadius: 25,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: colors.fill,
        },
        entry.disabled && dimmed,
        pressed && pressedBox,
      ]}
    >
      {entry.busy ? (
        <ActivityIndicator color={colors.muted} />
      ) : (
        <Text
          style={{
            color: entry.destructive ? colors.danger : colors.text,
            fontSize: 17,
          }}
        >
          {entry.title}
        </Text>
      )}
    </Pressable>
  );
}

/** Names the sheet in its bar; a title the bar cannot hold stays in the page. */
export function DialogTitle(props: ElementProps) {
  const say = useContext(TitleContext);
  const words = wordsOf(props.children);
  useLayoutEffect(() => {
    if (words.length === 0) return;
    say?.(words);
    return () => say?.(null);
  }, [say, words]);
  if (say !== null && words.length > 0) return null;
  return (
    <Run
      style={{ fontSize: 20, lineHeight: 25, fontWeight: "600" }}
      lines={undefined}
    >
      {props.children}
    </Run>
  );
}

export function DialogDescription(props: ElementProps) {
  const palette = usePalette();
  const items = flatten(props.children);
  const text = useMemo(
    () => ({ color: palette.colors.muted, fontSize: 15, lineHeight: 20 }),
    [palette],
  );
  const { hidden } = resolveClasses(props.className, palette, {
    disabled: false,
    onPage: true,
  });
  if (hidden || items.length === 0) return null;
  return isRun(items) ? (
    <Run style={text} lines={undefined}>
      {props.children}
    </Run>
  ) : (
    <TextStyleContext.Provider value={text}>
      <View style={{ gap: 8 }}>
        <Content row={false} textual={false} lines={undefined} divided={false}>
          {props.children}
        </Content>
      </View>
    </TextStyleContext.Provider>
  );
}

export function DialogHeader({ children }: ElementProps) {
  return (
    <Content row={false} textual={false} lines={undefined} divided={false}>
      {children}
    </Content>
  );
}

/** Its buttons are the sheet's bar buttons. */
export function DialogFooter({ children }: ElementProps) {
  const collector = useContext(FooterContext);
  return (
    <BarContext.Provider value={collector}>
      <Content row={false} textual={false} lines={undefined} divided={false}>
        {children}
      </Content>
    </BarContext.Provider>
  );
}

export const DialogOverlay = () => null;
export const DialogPortal = ({ children }: ElementProps) => children;

export {
  Dialog as Drawer,
  DialogClose as DrawerClose,
  DialogContent as DrawerContent,
  DialogDescription as DrawerDescription,
  DialogFooter as DrawerFooter,
  DialogHeader as DrawerHeader,
  DialogTitle as DrawerTitle,
  DialogTrigger as DrawerTrigger,
  Dialog as Popover,
  DialogContent as PopoverContent,
  DialogDescription as PopoverDescription,
  DialogHeader as PopoverHeader,
  DialogTitle as PopoverTitle,
  DialogTrigger as PopoverTrigger,
  Dialog as Sheet,
  DialogClose as SheetClose,
  DialogContent as SheetContent,
  DialogContent as SheetRegionContent,
  DialogDescription as SheetDescription,
  DialogFooter as SheetFooter,
  DialogHeader as SheetHeader,
  DialogTitle as SheetTitle,
  DialogTrigger as SheetTrigger,
};

/** A sheet hangs from the screen, so an anchor is only its child. */
export function PopoverAnchor({ children }: ElementProps): ReactNode {
  const only: ReactElement | null = onlyElement(children);
  return only ?? children;
}
