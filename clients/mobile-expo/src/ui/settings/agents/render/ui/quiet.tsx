import { Image } from "expo-image";
import { createContext, useContext, type ReactNode } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { CollectContext } from "../collect";
import { Content, Run, flatten, spinners, wordsOf } from "../content";
import {
  InTextContext,
  ReasonContext,
  TextStyleContext,
  usePalette,
} from "../context";
import type { ElementProps } from "../elements";
import { RevertIcon } from "../icons";
import { resolveClasses, withAlpha } from "../style";
import { Button } from "./button";
import { onlyElement } from "./slot";

interface With {
  readonly children?: ReactNode;
}

/**
 * A tooltip has no hover here. Its words stay with the control: a disabled one
 * answers a press with them, and VoiceOver reads them.
 */
export function TooltipWrapper({
  label,
  children,
}: With & { readonly label?: ReactNode }) {
  const words = wordsOf(label);
  return (
    <ReasonContext.Provider value={words.length > 0 ? words : null}>
      {children}
    </ReasonContext.Provider>
  );
}

function propsOf(node: ReactNode): { readonly children?: ReactNode } {
  const element = onlyElement(node);
  return element !== null &&
    typeof element.props === "object" &&
    element.props !== null
    ? element.props
    : {};
}

/** Reads the words of its `TooltipContent` for the control it is around. */
export function Tooltip({ children }: With) {
  const parts = flatten(children);
  const content = parts.find((part) => typeIs(part, TooltipContent));
  const words = content === undefined ? "" : wordsOf(propsOf(content).children);
  return (
    <ReasonContext.Provider value={words.length > 0 ? words : null}>
      {parts.filter((part) => part !== content)}
    </ReasonContext.Provider>
  );
}

function typeIs(node: ReactNode, component: object): boolean {
  const type = onlyElement(node)?.type;
  return (
    type === component ||
    (typeof type === "function" &&
      "native" in type &&
      type.native === component)
  );
}

export function TooltipTrigger({ children }: With) {
  return children;
}
export function TooltipContent(_props: With) {
  return null;
}
export function TooltipProvider({ children }: With) {
  return children;
}
export const TooltipsSuppressedProvider = TooltipProvider;
export const TooltipsSuppressedContext = createContext(false);
export const TooltipsOnVisibleFocusContext = createContext(false);
export const TooltipFocusVisibleOnlyProvider = TooltipProvider;

export const HOVER_CARD_OPEN_DELAY_MS = 500;
export const HoverCardGroup = TooltipProvider;
/** What a hover card adds is on the page its trigger opens. */
export function HoverCard({
  trigger,
  children,
}: With & { readonly trigger?: ReactNode }) {
  return trigger ?? children;
}

export function AgentSpinningDots({
  testId,
}: {
  readonly className?: string;
  readonly testId?: string;
  readonly variant?: string;
}) {
  const inText = useContext(InTextContext);
  const { color } = useContext(TextStyleContext);
  const { colors } = usePalette();
  if (useContext(CollectContext) !== null) return null;
  const spinner = (
    <ActivityIndicator
      testID={testId}
      size="small"
      color={color ?? colors.muted}
    />
  );
  return inText ? <Text> {spinner} </Text> : spinner;
}
export function MutedAgentSpinner() {
  return (
    <AgentSpinningDots
      className={undefined}
      testId={undefined}
      variant={undefined}
    />
  );
}
spinners.add(AgentSpinningDots);
spinners.add(MutedAgentSpinner);

/** Keyboard hints are for a keyboard. */
export function Kbd(_props: With) {
  return null;
}
export const KbdGroup = Kbd;
export const ShortcutHint = Kbd;

export function StartTruncatedText({
  text,
  children,
}: With & { readonly text?: string }) {
  const { color } = useContext(TextStyleContext);
  const { colors } = usePalette();
  if (useContext(CollectContext) !== null) return null;
  return (
    <Text
      ellipsizeMode="head"
      numberOfLines={1}
      style={{ color: color ?? colors.muted, fontSize: 13, flexShrink: 1 }}
    >
      {text ?? wordsOf(children)}
    </Text>
  );
}

export function Skeleton({ className }: ElementProps) {
  const palette = usePalette();
  const { box } = resolveClasses(className, palette, {
    disabled: false,
    onPage: false,
  });
  return (
    <View
      style={[
        { height: 16, borderRadius: 8, alignSelf: "stretch" },
        box,
        { backgroundColor: palette.colors.fill },
      ]}
    />
  );
}

export function Separator() {
  const { colors } = usePalette();
  return (
    <View
      style={{
        height: 1,
        alignSelf: "stretch",
        backgroundColor: colors.border,
        opacity: 0.6,
      }}
    />
  );
}

const TONES: Readonly<Record<string, string>> = {
  destructive: "danger",
  success: "success",
  warning: "notice",
  info: "accent",
  accent: "accent",
};

export function Badge({
  variant,
  children,
  "aria-label": label,
}: ElementProps & {
  readonly variant?: string | null;
  readonly size?: string | null;
  readonly wrap?: boolean | null;
  readonly asChild?: boolean;
}) {
  const { colors } = usePalette();
  const inText = useContext(InTextContext);
  if (useContext(CollectContext) !== null) return null;
  const ink = colors[TONES[variant ?? ""] ?? "muted"] ?? "#808080";
  const text = {
    color: ink,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "600",
  } as const;
  if (inText) return <Text style={text}> {wordsOf(children)}</Text>;
  return (
    <View
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "center",
        gap: 4,
        flexShrink: 1,
        minHeight: 22,
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 11,
        backgroundColor: withAlpha(ink, 0.13),
      }}
    >
      <TextStyleContext.Provider value={text}>
        <Content row textual={false} lines={2} divided={false}>
          {children}
        </Content>
      </TextStyleContext.Provider>
    </View>
  );
}

export function Avatar({ children, className }: ElementProps) {
  const palette = usePalette();
  const { box } = resolveClasses(className, palette, {
    disabled: false,
    onPage: false,
  });
  const size = typeof box.width === "number" ? box.width : 32;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        overflow: "hidden",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: palette.colors.fill,
      }}
    >
      {children}
    </View>
  );
}
export function AvatarFallback({ children }: With) {
  return (
    <Run style={{ fontWeight: "600" }} lines={1}>
      {children}
    </Run>
  );
}

/** Covers the initials once it has loaded. */
export function AvatarImage({ src, alt }: ElementProps) {
  if (src === undefined || src.length === 0) return null;
  return (
    <Image
      accessibilityLabel={alt}
      source={src}
      style={StyleSheet.absoluteFill}
    />
  );
}

const Off = TooltipProvider;
export const PortalConcealmentProvider = Off;
export const usePortalConcealed = (): boolean => false;
const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
export const useSafeAreaCollisionPadding = () => NO_INSETS;
/** Shown beside a pointer, and on a keyboard's leader key. */
export const ProfileUsageSidecar = (): null => null;
export const PickerLeaderBadge = (): null => null;
export const returnToMenuRow = (): void => {};
export const leaderHint = (): string => "";
export const leaderDigitFor = (): null => null;

/** Undoes one setting's change. */
export function RevertButton({
  onRevert,
  label,
}: {
  readonly onRevert: () => void;
  readonly label: string;
}) {
  return (
    <Button
      variant="muted"
      size="icon-xs"
      aria-label={label}
      onClick={onRevert}
    >
      <RevertIcon />
    </Button>
  );
}
