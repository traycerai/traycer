import { Image } from "expo-image";
import type { SFSymbol } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import type { ValueMark } from "@/components/settings/skill-store/skill-table-model";
import { useCompactRelativeTime } from "@/lib/relative-time";
import type { Author, SkillPlace } from "@/lib/skill-store/skill-store-answers";
import {
  agentShown,
  authorName,
  ownerEnvironmentName,
  reachWords,
} from "@/lib/skill-store/skill-store-words";
import type { SkillOwner } from "@/lib/skill-store/skill-store-answers";
import { useAppearance } from "../../appearance";
import { AppText, Symbol, type Tone } from "../../parts";
import { Face } from "../../task/Face";

const SIZE = 16;

const symbols: Record<
  Exclude<ValueMark["kind"], "environment" | "bot">,
  SFSymbol
> = {
  everywhere: "globe",
  task: "square.stack.3d.up",
  factory: "shippingbox",
  "hidden-bot": "questionmark.bubble",
  repository: "arrow.triangle.branch",
  team: "person.2",
};

/** The picture before who gets a skill or where it is from. */
export function Mark({ mark }: { mark: ValueMark }) {
  const { colors } = useAppearance();
  if (mark.kind === "bot")
    return (
      <Face chatId={mark.chatId} appearance={mark.appearance} size={SIZE} />
    );
  const name =
    mark.kind === "environment"
      ? mark.personal
        ? "person"
        : "person.2"
      : symbols[mark.kind];
  return <Symbol name={name} size={12} color={colors.muted} />;
}

/** Who made a change: a bot's face, a repository, or the person's picture. */
export function AuthorMark({ author }: { author: Author }) {
  const { colors } = useAppearance();
  if (author.source !== null) return <Mark mark={{ kind: "repository" }} />;
  const agent = agentShown(author);
  if (agent?.kind === "task") return <Mark mark={{ kind: "task" }} />;
  if (agent?.kind === "bot")
    return (
      <Mark
        mark={
          agent.chatId === null
            ? { kind: "hidden-bot" }
            : {
                kind: "bot",
                chatId: agent.chatId,
                appearance: agent.appearance,
              }
        }
      />
    );
  return (
    <View
      accessible={false}
      style={[styles.person, { backgroundColor: colors.fill }]}
    >
      <AppText
        kind="caption"
        tone="muted"
        allowFontScaling={false}
        style={styles.initial}
      >
        {authorName(author).slice(0, 1).toUpperCase()}
      </AppText>
      {author.avatarUrl !== null && (
        <Image
          source={{ uri: author.avatarUrl, width: SIZE, height: SIZE }}
          cachePolicy="memory-disk"
          style={StyleSheet.absoluteFill}
        />
      )}
    </View>
  );
}

/** Where a skill applies, in one short phrase. */
export function reachOf(
  places: readonly SkillPlace[],
  owner: SkillOwner,
): string | null {
  const [first, ...rest] = places;
  return first === undefined
    ? null
    : reachWords([first, ...rest], ownerEnvironmentName(owner)).text;
}

/** A small label beside a skill's name. */
export function Badge({ label, tone }: { label: string; tone: Tone }) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.badge, { backgroundColor: colors.fill }]}>
      <AppText kind="caption" tone={tone} numberOfLines={1}>
        {label}
      </AppText>
    </View>
  );
}

/** A leaf, so the minute clock repaints only the time. */
export function Age({ at }: { at: number }) {
  const age = useCompactRelativeTime(at);
  return (
    <AppText kind="footnote" tone="muted" maxFontSizeMultiplier={1.6}>
      {age}
    </AppText>
  );
}

const styles = StyleSheet.create({
  person: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  initial: { fontSize: 9, lineHeight: 12 },
  badge: {
    borderRadius: 7,
    borderCurve: "continuous",
    paddingHorizontal: 7,
    paddingVertical: 2,
    flexShrink: 1,
  },
});
