import { formatPrCheckStatusLabel } from "@/lib/pr/pr-detail-projection";
import {
  formatPrCheckName,
  type PrCheckOutcome,
} from "@/lib/pr/pr-check-groups";
import { buildPrFileQuote } from "@/lib/pr/pr-quote";
import { getBasename, getDirname } from "@/lib/path/cross-platform-path";
import type {
  PrChangedFile,
  PrCheckContext,
  PrCommit,
  PrDetailCore,
} from "@traycer/protocol/host/pr-schemas";
import { Image } from "expo-image";
import type { SFSymbol } from "expo-symbols";
import { memo, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { common, useAppearance } from "../../appearance";
import { openInBrowser } from "../../chat/markdown/host";
import { AppText, ContextMenu, Symbol } from "../../parts";
import type { MenuItem } from "../../shell/bar";
import type { Tone } from "../../shell/controls";
import { Stats } from "../diff/FileDiffScreen";
import { MONO } from "../files/CodeView";
import { FileIcon } from "../files/FileIcon";
import { copyText } from "../files/share";
import { Face, When } from "./look";
import type { SendTo } from "./send";

function Line({
  leading,
  title,
  subtitle,
  trailing,
  label,
  menu,
  onPress,
}: {
  leading: ReactNode;
  title: string;
  subtitle: string | null;
  trailing: ReactNode;
  label: string;
  menu: readonly MenuItem[];
  onPress: (() => void) | null;
}) {
  const { colors } = useAppearance();
  return (
    <ContextMenu items={menu}>
      <Pressable
        accessibilityRole={onPress ? "button" : "text"}
        accessibilityLabel={label}
        disabled={!onPress}
        onPress={() => onPress?.()}
        style={({ pressed }) => [
          styles.line,
          { borderColor: colors.border },
          pressed && { backgroundColor: colors.selected },
        ]}
      >
        {leading}
        <View style={[common.fill, styles.words]}>
          <AppText kind="subhead" numberOfLines={2}>
            {title}
          </AppText>
          {subtitle !== null && (
            <AppText
              kind="caption"
              tone="muted"
              numberOfLines={1}
              ellipsizeMode="middle"
            >
              {subtitle}
            </AppText>
          )}
        </View>
        {trailing}
      </Pressable>
    </ContextMenu>
  );
}

export const CommitRow = memo(function CommitRow({
  commit,
  prUrl,
}: {
  commit: PrCommit;
  prUrl: string | null;
}) {
  const { colors } = useAppearance();
  const sha = commit.oid.slice(0, 7);
  const actor =
    commit.author ??
    (commit.authorName ? { login: commit.authorName, avatarUrl: null } : null);
  const title = commit.messageHeadline ?? sha;
  const url = prUrl === null ? null : `${prUrl}/commits/${commit.oid}`;
  const copy = () => void copyText(commit.oid, "Copied commit sha");
  return (
    <Line
      leading={<Face actor={actor} size={26} />}
      title={title}
      subtitle={actor?.login ?? null}
      label={[title, actor?.login].filter(Boolean).join(", ")}
      menu={[
        {
          title: "Open on GitHub",
          symbol: "safari",
          disabled: url === null,
          onPress: () => {
            if (url !== null) openInBrowser(url);
          },
        },
        { title: "Copy Sha", symbol: "doc.on.doc", onPress: copy },
      ]}
      onPress={url === null ? null : () => openInBrowser(url)}
      trailing={
        <View style={styles.end}>
          {commit.committedAt !== null && <When at={commit.committedAt} />}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Copy commit sha ${sha}`}
            hitSlop={8}
            onPress={copy}
            style={({ pressed }) => [
              styles.sha,
              { backgroundColor: colors.fill },
              pressed && styles.pressed,
            ]}
          >
            <AppText kind="caption" tone="muted" style={styles.code}>
              {sha}
            </AppText>
          </Pressable>
        </View>
      }
    />
  );
});

const outcomes: Record<PrCheckOutcome, { symbol: SFSymbol; tone: Tone }> = {
  failing: { symbol: "xmark.circle.fill", tone: "error" },
  pending: { symbol: "clock.fill", tone: "notice" },
  skipped: { symbol: "slash.circle", tone: "muted" },
  successful: { symbol: "checkmark.circle.fill", tone: "success" },
};

export const CheckRow = memo(function CheckRow({
  context,
  outcome,
}: {
  context: PrCheckContext;
  outcome: PrCheckOutcome;
}) {
  const { colors } = useAppearance();
  const { symbol, tone } = outcomes[outcome];
  const name = formatPrCheckName(context);
  const status = formatPrCheckStatusLabel(context);
  const url = context.detailsUrl;
  return (
    <Line
      leading={
        <>
          <Symbol name={symbol} size={17} color={colors[tone]} />
          {!!context.appLogoUrl && (
            <Image
              source={{ uri: context.appLogoUrl, width: 18, height: 18 }}
              cachePolicy="memory-disk"
              contentFit="contain"
              accessibilityLabel={context.appName ?? undefined}
              style={styles.app}
            />
          )}
        </>
      }
      title={name}
      subtitle={context.description || null}
      label={`${name}, ${status}`}
      menu={[]}
      onPress={url === null ? null : () => openInBrowser(url)}
      trailing={
        <AppText kind="footnote" tone={tone}>
          {status}
        </AppText>
      }
    />
  );
});

const changes: Record<
  NonNullable<PrChangedFile["changeType"]>,
  { symbol: SFSymbol; tone: Tone; says: string }
> = {
  added: { symbol: "plus", tone: "success", says: "added" },
  deleted: { symbol: "minus", tone: "error", says: "deleted" },
  renamed: { symbol: "arrow.right", tone: "muted", says: "renamed" },
  copied: { symbol: "arrow.right", tone: "muted", says: "copied" },
  modified: { symbol: "circle.fill", tone: "notice", says: "modified" },
  changed: { symbol: "circle.fill", tone: "notice", says: "changed" },
};

export const FileRow = memo(function FileRow({
  file,
  core,
  to,
  onOpen,
}: {
  file: PrChangedFile;
  core: PrDetailCore;
  to: SendTo;
  onOpen: (path: string) => void;
}) {
  const { colors } = useAppearance();
  const { symbol, tone, says } = changes[file.changeType ?? "modified"];
  return (
    <Line
      leading={<FileIcon path={file.path} size={20} />}
      title={getBasename(file.path)}
      subtitle={getDirname(file.path) || null}
      label={`${file.path}, ${says}`}
      menu={[
        {
          title: "Open Diff",
          symbol: "plus.forwardslash.minus",
          onPress: () => onOpen(file.path),
        },
        {
          title: to.target === null ? "Quote" : `Quote to ${to.target.title}`,
          symbol: "text.quote",
          disabled: to.target === null,
          onPress: () => to.quote(buildPrFileQuote(core, file)),
        },
        {
          title: "Copy Path",
          symbol: "doc.on.doc",
          onPress: () => void copyText(file.path, "Copied path"),
        },
      ]}
      onPress={() => onOpen(file.path)}
      trailing={
        <>
          <Stats
            insertions={file.additions ?? 0}
            deletions={file.deletions ?? 0}
          />
          <Symbol
            name={symbol}
            size={symbol === "circle.fill" ? 8 : 12}
            weight="semibold"
            color={colors[tone]}
          />
        </>
      }
    />
  );
});

const styles = StyleSheet.create({
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  words: { gap: 2 },
  end: { alignItems: "flex-end", gap: 4 },
  sha: { borderRadius: 7, paddingHorizontal: 7, paddingVertical: 2 },
  pressed: { opacity: 0.5 },
  code: { fontFamily: MONO },
  app: { width: 18, height: 18, borderRadius: 4 },
});
