import type { PrChecksDotTone } from "@/lib/pr/pr-list-projection";
import { prSourceNoticeMessageFor } from "@/lib/pr/pr-source-notice-message";
import { useRelativeTimestamp, useResetCountdown } from "@/lib/relative-time";
import type {
  PrActor,
  PrLightItem,
  PrSourceNotice,
} from "@traycer/protocol/host/pr-schemas";
import { Image } from "expo-image";
import type { SFSymbol } from "expo-symbols";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useAppearance } from "../../appearance";
import { AppText, Symbol } from "../../parts";
import { openInBrowser } from "../../chat/markdown/host";
import type { MenuItem } from "../../shell/bar";
import type { Tone } from "../../shell/controls";
import { copyText } from "../files/share";

export type PrFace = "open" | "draft" | "merged" | "closed";
export function prFace({
  state,
  isDraft,
}: Pick<PrLightItem, "state" | "isDraft">): PrFace {
  return state === "open" && isDraft === true ? "draft" : state;
}

const faces: Record<
  PrFace,
  { symbol: SFSymbol; label: string; light: string; dark: string }
> = {
  open: {
    symbol: "arrow.triangle.pull",
    label: "Open",
    light: "#1a7f37",
    dark: "#57d874",
  },
  draft: {
    symbol: "arrow.triangle.pull",
    label: "Draft",
    light: "#6e7781",
    dark: "#9aa4af",
  },
  merged: {
    symbol: "arrow.triangle.merge",
    label: "Merged",
    light: "#8250df",
    dark: "#b794f6",
  },
  closed: {
    symbol: "xmark.circle",
    label: "Closed",
    light: "#cf222e",
    dark: "#ff8078",
  },
};
export function faceLabel(face: PrFace) {
  return faces[face].label;
}
function useFaceColor(face: PrFace) {
  return useAppearance().dark ? faces[face].dark : faces[face].light;
}
export function StateIcon({ face, size }: { face: PrFace; size: number }) {
  return (
    <Symbol name={faces[face].symbol} size={size} color={useFaceColor(face)} />
  );
}
export function StatePill({ face, label }: { face: PrFace; label: string }) {
  const color = useFaceColor(face);
  return (
    <View
      accessible
      accessibilityLabel={`${faces[face].label} ${label}`}
      style={[styles.pill, { backgroundColor: `${color}26` }]}
    >
      <Symbol name={faces[face].symbol} size={12} color={color} />
      <AppText kind="footnote" weight="600">
        {label}
      </AppText>
    </View>
  );
}

export const toneOf: Record<PrChecksDotTone, Tone> = {
  ok: "success",
  fail: "error",
  pending: "notice",
  none: "muted",
};

/** A small fact about a pull request: its checks, its review, its comments. */
export function Badge({
  symbol,
  label,
  tone,
  spoken,
}: {
  symbol: SFSymbol | null;
  label: string;
  tone: Tone;
  spoken: string;
}) {
  const { colors } = useAppearance();
  return (
    <View
      accessible
      accessibilityLabel={spoken}
      style={[styles.badge, { backgroundColor: colors.fill }]}
    >
      {symbol && <Symbol name={symbol} size={10} color={colors[tone]} />}
      <AppText kind="caption" tone={tone} weight="600" numberOfLines={1}>
        {label}
      </AppText>
    </View>
  );
}

export function Face({ actor, size }: { actor: PrActor | null; size: number }) {
  const { colors } = useAppearance();
  return (
    <View
      accessible={false}
      style={[
        styles.face,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: colors.fill,
        },
      ]}
    >
      {actor?.avatarUrl ? (
        <Image
          source={{ uri: actor.avatarUrl, width: size, height: size }}
          cachePolicy="memory-disk"
          style={StyleSheet.absoluteFill}
        />
      ) : (
        <Symbol name="person.fill" size={size * 0.5} color={colors.muted} />
      )}
    </View>
  );
}

export function When({ at }: { at: number }) {
  return (
    <AppText kind="caption" tone="muted" numberOfLines={1}>
      {useRelativeTimestamp(at)}
    </AppText>
  );
}

export function SourceNotice({ notice }: { notice: PrSourceNotice }) {
  const countdown = useResetCountdown(notice.retryAt);
  return (
    <Banner tone="muted" title={null}>
      {prSourceNoticeMessageFor(notice, countdown, "pull-requests")}
    </Banner>
  );
}

export function Banner({
  tone,
  title,
  children,
}: {
  tone: "muted" | "notice" | "error";
  title: string | null;
  children: ReactNode;
}) {
  const { colors } = useAppearance();
  return (
    <View
      accessible
      accessibilityRole="alert"
      style={[styles.banner, { backgroundColor: colors.fill }]}
    >
      <Symbol
        name={tone === "muted" ? "clock" : "exclamationmark.triangle.fill"}
        size={15}
        color={colors[tone]}
      />
      <View style={styles.words}>
        {title !== null && (
          <AppText kind="subhead" weight="600">
            {title}
          </AppText>
        )}
        <AppText kind="footnote" tone="muted">
          {children}
        </AppText>
      </View>
    </View>
  );
}

export function githubItems(url: string | null): MenuItem[] {
  return [
    {
      title: "Open on GitHub",
      symbol: "safari",
      disabled: url === null,
      onPress: () => {
        if (url !== null) openInBrowser(url);
      },
    },
    {
      title: "Copy Link",
      symbol: "link",
      disabled: url === null,
      onPress: () => {
        if (url !== null) void copyText(url, "Copied link");
      },
    },
  ];
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 12,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 9,
    paddingHorizontal: 7,
    paddingVertical: 2,
    flexShrink: 1,
  },
  face: { overflow: "hidden", alignItems: "center", justifyContent: "center" },
  banner: {
    flexDirection: "row",
    gap: 10,
    marginHorizontal: 16,
    marginVertical: 6,
    borderRadius: 14,
    borderCurve: "continuous",
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  words: { flex: 1, gap: 2 },
});
