import {
  derivePrAttentionQueue,
  formatPrAttentionHeadline,
  formatPrAttentionSubline,
  prAttentionRowText,
  type PrAttentionItem,
  type PrAttentionQueue,
} from "@/lib/pr/pr-attention-queue";
import { prCheckContextKey } from "@/lib/pr/pr-check-groups";
import {
  buildPrActivityQuote,
  buildPrCheckQuote,
  buildPrDescriptionQuote,
  buildPrOverviewQuote,
} from "@/lib/pr/pr-quote";
import { Image } from "expo-image";
import type { SFSymbol } from "expo-symbols";
import { Pressable, StyleSheet, View } from "react-native";
import { common, useAppearance } from "../../appearance";
import { openInBrowser } from "../../chat/markdown/host";
import { AppText, Symbol } from "../../parts";
import { MONO } from "../files/CodeView";
import { Face } from "./look";
import { Body, Card } from "./pieces";
import { QuoteButton, SendButton, type SendTo } from "./send";
import type { PrDetail } from "./streams";

const symbols: Record<PrAttentionItem["kind"], SFSymbol> = {
  "check-failure": "xmark.circle.fill",
  "changes-requested": "exclamationmark.triangle.fill",
  "review-required": "eye.fill",
};

export function attentionOf({ core, checks, activity }: PrDetail) {
  return derivePrAttentionQueue({ core, checks, activity });
}

/** The whole finding behind a row, which shows one line of it. */
function quoteOf({ core, checks, activity }: PrDetail, item: PrAttentionItem) {
  const check = checks.contexts.find(
    (context, index) =>
      `check:${prCheckContextKey(context, index)}` === item.key,
  );
  if (item.kind === "check-failure" && check !== undefined)
    return buildPrCheckQuote(core, check);
  const said = activity.items.find(
    (entry) => `review:${entry.id}` === item.key,
  );
  return said === undefined
    ? buildPrOverviewQuote(core)
    : buildPrActivityQuote(core, said);
}

/** What stands between this pull request and a merge. */
export function Attention({
  detail,
  queue,
  to,
}: {
  detail: PrDetail;
  queue: PrAttentionQueue;
  to: SendTo;
}) {
  const { colors } = useAppearance();
  const calm = queue.items.length === 0;
  const subline = formatPrAttentionSubline(queue);
  return (
    <>
      <Card
        tone={calm ? "success" : "error"}
        head={
          <>
            <Symbol
              name={
                calm ? "checkmark.circle.fill" : "exclamationmark.triangle.fill"
              }
              size={17}
              color={calm ? colors.success : colors.error}
            />
            <View style={[common.fill, styles.head]}>
              <AppText kind="subhead" weight="600">
                {formatPrAttentionHeadline(queue)}
              </AppText>
              {subline !== null && (
                <AppText kind="caption" tone="muted">
                  {subline}
                </AppText>
              )}
            </View>
          </>
        }
      >
        {queue.items.map((item, index) => (
          <View
            key={item.key}
            style={[
              styles.item,
              index > 0 && {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderColor: colors.border,
              },
            ]}
          >
            <Finding item={item} />
            <SendButton to={to} build={() => quoteOf(detail, item)} />
          </View>
        ))}
      </Card>
      {queue.isWindowTruncated && (
        <AppText kind="caption" tone="muted" style={styles.note}>
          From the last 20 comments and reviews and the first 50 checks. GitHub
          may have more.
        </AppText>
      )}
    </>
  );
}

function Finding({ item }: { item: PrAttentionItem }) {
  const { colors } = useAppearance();
  const { headline, meta, isIdentifier } = prAttentionRowText(item);
  const url = item.detailsUrl;
  const source = item.kind === "check-failure" ? "check" : "review";
  return (
    <Pressable
      accessibilityRole={url === null ? "text" : "link"}
      disabled={url === null}
      onPress={() => {
        if (url !== null) openInBrowser(url);
      }}
      style={({ pressed }) => [styles.finding, pressed && styles.pressed]}
    >
      <View style={styles.mark}>
        {item.actor !== null ? (
          <Face actor={item.actor} size={24} />
        ) : item.iconUrl !== null ? (
          <Image
            source={{ uri: item.iconUrl, width: 20, height: 20 }}
            cachePolicy="memory-disk"
            contentFit="contain"
            style={styles.app}
          />
        ) : (
          <Symbol
            name={symbols[item.kind]}
            size={18}
            color={
              item.kind === "review-required" ? colors.notice : colors.error
            }
          />
        )}
      </View>
      <View style={common.fill}>
        <AppText
          kind="subhead"
          numberOfLines={3}
          style={isIdentifier && styles.code}
        >
          {headline}
        </AppText>
        <AppText kind="caption" tone="muted" numberOfLines={1}>
          {meta === null ? source : `${source} · ${meta}`}
        </AppText>
      </View>
      {url !== null && (
        <Symbol name="arrow.up.right" size={12} color={colors.muted} />
      )}
    </Pressable>
  );
}

export function Description({ detail, to }: { detail: PrDetail; to: SendTo }) {
  const { core } = detail;
  return (
    <Card
      tone={null}
      head={
        <>
          <AppText kind="subhead" weight="600" style={common.fill}>
            Description
          </AppText>
          <QuoteButton
            what="the description"
            to={to}
            build={() => buildPrDescriptionQuote(core)}
          />
        </>
      }
    >
      <View style={styles.body}>
        <Body text={core.body ?? ""} empty="No description provided." />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { paddingVertical: 8 },
  item: { gap: 10, padding: 14 },
  finding: { flexDirection: "row", alignItems: "center", gap: 10 },
  pressed: { opacity: 0.5 },
  mark: { width: 24, alignItems: "center" },
  app: { width: 20, height: 20, borderRadius: 5 },
  code: { fontFamily: MONO, fontSize: 13 },
  note: { paddingHorizontal: 20, paddingBottom: 14 },
  body: { padding: 14 },
});
