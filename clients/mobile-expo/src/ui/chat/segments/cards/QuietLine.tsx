import type { SFSymbol } from "expo-symbols";
import { memo, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { artifactDiffRenderable } from "@traycer/protocol/host/agent/gui/artifact-diff-renderable";
import {
  changedSkills,
  madeChanges,
  skillsLineWords,
} from "@/components/chat/segments/changed-skills";
import { stampedStanding } from "@/components/chat/segments/skill-change-standing";
import {
  courierExchangeOf,
  courierPeerName,
  exchangeLineFailure,
  exchangeLineWords,
  namedExchangePeers,
  type CourierExchange,
} from "@/components/courier/courier-bot-exchanges";
import {
  type CourierDocumentChange,
  courierDocumentsOf,
} from "@/components/courier/courier-documents";
import {
  type CourierDocumentsLayout,
  courierDocumentsLayout,
  courierDocumentTag,
} from "@/components/courier/courier-documents-rows";
import {
  type CourierSkillChange,
  courierSkillChangesOf,
} from "@/components/courier/courier-skills";
import { AppText, Symbol } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { useChatName, useTranscript } from "../context";
import { InlineDiff } from "../work/FileChange";
import { useOpen } from "../work/store";
import { artifactSymbols, useShownArtifact } from "./artifacts";
import { useCardColors } from "./kit";

/**
 * What a bot did beside its messages, in one quiet line: the chats it wrote
 * to, the documents it changed, or the skills it changed.
 */
export const QuietLine = memo(function QuietLine({
  item,
}: {
  item: { readonly id: string };
}) {
  const exchange = courierExchangeOf(item);
  if (exchange !== null) return <ExchangeLine exchange={exchange} />;
  const documents = courierDocumentsOf(item);
  if (documents !== null)
    return <DocumentsLine id={item.id} documents={documents.documents} />;
  const skills = courierSkillChangesOf(item);
  return skills === null ? null : <SkillsLine changes={skills} />;
});

/** The words between names: "A", "A and B", "A, B and C", "A, B". */
function joint(index: number, count: number, others: number): string {
  if (index === 0) return " ";
  return index === count - 1 && others === 0 ? " and " : ", ";
}

function ExchangeLine({ exchange }: { exchange: CourierExchange }) {
  const { openConversation } = useTranscript();
  const colors = useCardColors();
  const { before, after } = exchangeLineWords(exchange);
  const failure = exchangeLineFailure(exchange);
  const named = namedExchangePeers(exchange);
  const others = exchange.peers.length - named.length;
  const first = exchange.peers[0];
  return (
    <Line
      symbol="bubble.left.and.bubble.right"
      press={() => openConversation(first, exchange.messageId)}
      open={null}
    >
      {before}
      {named.map((chatId, index) => (
        <AppText key={chatId} kind="footnote">
          {joint(index, named.length, others)}
          <PeerName
            chatId={chatId}
            press={() =>
              openConversation(
                chatId,
                chatId === first ? exchange.messageId : null,
              )
            }
          />
        </AppText>
      ))}
      {others === 0 ? null : ` and ${others} others`}
      {after === null ? null : ` ${after}`}
      {failure === null ? null : (
        <AppText kind="footnote" style={{ color: colors.danger }}>
          {` · ${failure}`}
        </AppText>
      )}
    </Line>
  );
}

function PeerName({ chatId, press }: { chatId: string; press: () => void }) {
  const title = useChatName(chatId);
  return (
    <AppText
      kind="footnote"
      weight="600"
      accessibilityRole="link"
      suppressHighlighting
      onPress={press}
    >
      {courierPeerName(chatId, title ?? "", "bot")}
    </AppText>
  );
}

function DocumentsLine({
  id,
  documents,
}: {
  id: string;
  documents: readonly CourierDocumentChange[];
}) {
  const [open, toggle] = useOpen(id);
  const { rows, list } = courierDocumentsLayout(documents);
  if (rows.length === 0) return null;
  return (
    <View>
      {rows.map((row, at) => (
        <Line
          key={row.verb}
          symbol="doc.text"
          press={toggle}
          open={at === rows.length - 1 ? open : null}
        >
          {row.verb}
          {"count" in row ? (
            <AppText kind="footnote" weight="600">
              {` ${row.count} ${row.noun}`}
            </AppText>
          ) : (
            <>
              {row.named.map((document, index) => (
                <AppText key={document.artifactId} kind="footnote">
                  {joint(index, row.named.length, row.others)}
                  <DocumentName document={document} />
                </AppText>
              ))}
              {row.others === 0 ? null : ` and ${row.others} others`}
            </>
          )}
        </Line>
      ))}
      {open ? <DocumentList line={id} list={list} /> : null}
    </View>
  );
}

function useDocument(document: CourierDocumentChange) {
  return useShownArtifact({
    artifactId: document.artifactId,
    artifactKind: document.artifactKind,
    title: document.title,
    deleted: document.change === "deleted",
  });
}

function DocumentName({ document }: { document: CourierDocumentChange }) {
  const { openArtifact } = useTranscript();
  const { title, opens } = useDocument(document);
  return (
    <AppText
      kind="footnote"
      weight="600"
      accessibilityRole={opens ? "link" : undefined}
      suppressHighlighting
      onPress={opens ? () => openArtifact(document.artifactId) : undefined}
    >
      {title}
    </AppText>
  );
}

function DocumentList({
  line,
  list,
}: {
  line: string;
  list: CourierDocumentsLayout["list"];
}) {
  const colors = useCardColors();
  return (
    <View style={[styles.list, { backgroundColor: colors.fill }]}>
      {list.map(({ document }, index) => (
        <View key={document.artifactId}>
          {index === 0 ? null : (
            <View
              style={[styles.hairline, { backgroundColor: colors.hairline }]}
            />
          )}
          <DocumentRow line={line} document={document} />
        </View>
      ))}
    </View>
  );
}

const diffOperations = {
  created: "create",
  edited: "update",
  deleted: "delete",
} as const;

function DocumentRow({
  line,
  document,
}: {
  line: string;
  document: CourierDocumentChange;
}) {
  const { openArtifact } = useTranscript();
  const colors = useCardColors();
  const { kind, title, deleted, opens } = useDocument(document);
  const [diffOpen, toggleDiff] = useOpen(`${line}:${document.artifactId}`);
  const { diff } = document;
  const shows =
    diff !== null &&
    artifactDiffRenderable({
      operation: diffOperations[document.change],
      beforeHash: diff.beforeHash,
      afterHash: diff.afterHash,
    });
  return (
    <View>
      <View style={styles.row}>
        <Pressable
          accessibilityRole={opens ? "button" : "text"}
          accessibilityLabel={`${title}, ${courierDocumentTag(document)}`}
          disabled={!opens}
          onPress={() => openArtifact(document.artifactId)}
          style={({ pressed }) => [styles.rowMain, pressed && styles.dim]}
        >
          <Symbol name={artifactSymbols[kind]} size={17} color={colors.muted} />
          <AppText
            kind="subhead"
            numberOfLines={1}
            tone={deleted ? "muted" : "text"}
            style={[styles.shrink, deleted && styles.struck]}
          >
            {title}
          </AppText>
          <View style={styles.grow} />
          <AppText
            kind="footnote"
            tone={document.change === "created" ? "success" : "muted"}
          >
            {courierDocumentTag(document)}
          </AppText>
        </Pressable>
        {shows ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${diffOpen ? "Hide diff" : "View diff"}: ${title}`}
            accessibilityState={{ expanded: diffOpen }}
            onPress={toggleDiff}
            style={({ pressed }) => [styles.toggle, pressed && styles.dim]}
          >
            <Symbol
              name="plus.forwardslash.minus"
              size={15}
              color={diffOpen ? colors.link : colors.muted}
            />
          </Pressable>
        ) : null}
      </View>
      {shows && diffOpen ? (
        <View style={styles.diff}>
          <InlineDiff
            path="index.md"
            beforeHash={diff.beforeHash}
            afterHash={diff.afterHash}
          />
        </View>
      ) : null}
    </View>
  );
}

function SkillsLine({ changes }: { changes: readonly CourierSkillChange[] }) {
  const navigator = useNavigator();
  const made = madeChanges(changes.map(stampedStanding));
  const { verb, skills, rest } = skillsLineWords(made, changedSkills(made));
  return (
    <Line
      symbol="sparkles"
      press={() => navigator.openSettings("skills")}
      open={null}
    >
      {`${verb} `}
      <AppText kind="footnote" weight="600">
        {skills}
      </AppText>
      {rest}
    </Line>
  );
}

function Line({
  symbol,
  press,
  open,
  children,
}: {
  symbol: SFSymbol;
  press: (() => void) | null;
  /** Whether what it opens is showing; `null` when it opens nothing here. */
  open: boolean | null;
  children: ReactNode;
}) {
  const colors = useCardColors();
  return (
    <Pressable
      accessibilityRole={press === null ? undefined : "button"}
      accessibilityState={open === null ? undefined : { expanded: open }}
      accessible={press !== null}
      disabled={press === null}
      onPress={press ?? undefined}
      style={({ pressed }) => [styles.line, pressed && styles.dim]}
    >
      <Symbol name={symbol} size={13} color={colors.muted} />
      <AppText
        kind="footnote"
        tone="muted"
        numberOfLines={2}
        style={styles.shrink}
      >
        {children}
      </AppText>
      {press === null ? null : (
        <Symbol
          name={open === true ? "chevron.down" : "chevron.right"}
          size={10}
          color={colors.muted}
        />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  line: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    minHeight: 36,
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  shrink: { flexShrink: 1 },
  grow: { flex: 1 },
  dim: { opacity: 0.55 },
  list: {
    borderRadius: 16,
    borderCurve: "continuous",
    overflow: "hidden",
    marginTop: 2,
    marginBottom: 6,
  },
  hairline: { height: StyleSheet.hairlineWidth, marginLeft: 42 },
  row: { flexDirection: "row", alignItems: "center" },
  rowMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 14,
  },
  struck: { textDecorationLine: "line-through" },
  toggle: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  diff: { paddingHorizontal: 12, paddingBottom: 12 },
});
