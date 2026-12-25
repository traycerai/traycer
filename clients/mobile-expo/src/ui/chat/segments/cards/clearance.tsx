import {
  type ComponentRef,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  Keyboard,
  type StyleProp,
  type View,
  type ViewStyle,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  withTiming,
} from "react-native-reanimated";
import { create } from "zustand";
import { useTranscript } from "../context";

type Part = ComponentRef<typeof View>;

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** What the cards of a chat let the person press or type in, by chat. */
const controls = new Map<string, Set<Part>>();
/** The pills over each chat, told when something may have moved under them. */
const pills = new Map<string, Set<() => void>>();

/** Long enough for a scroll or an opening card to come to rest. */
const REST_MS = 120;

/** The chat scrolled or a card changed size: its pills look once it rests. */
export function chatMoved(chatId: string): void {
  pills.get(chatId)?.forEach((look) => look());
}

function join<T>(groups: Map<string, Set<T>>, chatId: string, one: T) {
  const group = groups.get(chatId) ?? new Set<T>();
  groups.set(chatId, group.add(one));
  return () => {
    group.delete(one);
    if (group.size === 0 && groups.get(chatId) === group) groups.delete(chatId);
  };
}

/** The ref of a control in a card, which no pill may come to rest on. */
export function useCardControl(): (part: Part | null) => void {
  const { chat } = useTranscript();
  const leave = useRef<() => void>(() => undefined);
  return useCallback(
    (part: Part | null) => {
      leave.current();
      leave.current =
        part === null ? () => undefined : join(controls, chat.id, part);
      chatMoved(chat.id);
    },
    [chat.id],
  );
}

const useTyping = create<{
  readonly chatId: string | null;
  readonly field: string | null;
}>()(() => ({ chatId: null, field: null }));

/** A card's text field: whether it is being typed in, and what tells so. */
export function useCardField(): {
  readonly focused: boolean;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
} {
  const { chat } = useTranscript();
  const field = useId();
  const onFocus = useCallback(
    () => useTyping.setState({ chatId: chat.id, field }),
    [chat.id, field],
  );
  const onBlur = useCallback(() => {
    if (useTyping.getState().field === field)
      useTyping.setState({ chatId: null, field: null });
  }, [field]);
  // A field that is taken away while it has the keyboard never says so.
  useEffect(() => onBlur, [onBlur]);
  return {
    focused: useTyping((state) => state.field === field),
    onFocus,
    onBlur,
  };
}

const rectOf = (part: Part) =>
  new Promise<Rect>((resolve) =>
    part.measureInWindow((x, y, width, height) =>
      resolve({ x, y, width, height }),
    ),
  );

const touches = (a: Rect, b: Rect) =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;

/**
 * A pill that floats over the chat. It steps aside while the person types in
 * a card, and wherever it would come to rest on a card's own controls.
 */
export function KeepClear({
  style,
  children,
}: {
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const { chat } = useTranscript();
  const pill = useRef<Part>(null);
  const [covering, setCovering] = useState(false);
  const typing = useTyping((state) => state.chatId === chat.id);
  useEffect(() => {
    let looks = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const look = async () => {
      timer = null;
      const mine = ++looks;
      if (pill.current === null) return;
      const parts = [...(controls.get(chat.id) ?? [])];
      const [own, ...others] = await Promise.all(
        [pill.current, ...parts].map(rectOf),
      );
      if (mine === looks)
        setCovering(others.some((other) => touches(own, other)));
    };
    const lookSoon = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => void look(), REST_MS);
    };
    void look();
    const leave = join(pills, chat.id, lookSoon);
    const keyboard = [
      Keyboard.addListener("keyboardDidShow", lookSoon),
      Keyboard.addListener("keyboardDidHide", lookSoon),
    ];
    return () => {
      looks = -1;
      if (timer !== null) clearTimeout(timer);
      leave();
      for (const one of keyboard) one.remove();
    };
  }, [chat.id]);
  const aside = typing || covering;
  const fade = useAnimatedStyle(
    () => ({ opacity: withTiming(aside ? 0 : 1, { duration: 120 }) }),
    [aside],
  );
  return (
    <Animated.View
      ref={pill}
      pointerEvents={aside ? "none" : "box-none"}
      accessibilityElementsHidden={aside}
      importantForAccessibility={aside ? "no-hide-descendants" : "auto"}
      style={[style, fade]}
    >
      {children}
    </Animated.View>
  );
}
