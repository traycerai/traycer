import {
  encodePdfCommentBox,
  readPdfCommentAnchor,
} from "@/components/epic-canvas/pdf-preview/pdf-comment-anchor";
import { useEffect, useMemo, useState, type RefObject } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { common, useAppearance } from "../../appearance";
import { openInBrowser } from "../../chat/markdown/host";
import { haptic, PrimaryButton, toast } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { Notice } from "../comments/Notice";
import { composeComment, openThread } from "../comments/open";
import { useReveal } from "../comments/reveal";
import { useThreads } from "../comments/threads";
import { canCommentOnElements } from "../comments/writes";
import type { FilePages } from "./file-pages";
import { PageNumber } from "./PageNumber";
import type {
  PdfHeading,
  PdfPlace,
  PdfView,
  PdfViewRef,
} from "./viewer/native";

/** The reference counts a page's width and height in this many steps. */
const UNITS = 10_000;
const LONGEST_QUOTE = 500;

/** `null` when the place has no size. */
function elementIdOf(sha256: string, { box }: PdfPlace): string | null {
  const [left, top, right, bottom] = box.map((part) =>
    Math.round(Math.max(0, Math.min(1, part)) * UNITS),
  );
  return left < right && top < bottom
    ? encodePdfCommentBox(sha256, { left, top, right, bottom })
    : null;
}

/** A PDF with its comments. */
export function PdfArtifact({
  View: Pages,
  uri,
  onFail,
  remote,
  task,
  artifact,
  records,
  sha256,
  latest,
  threadId,
  asking,
  onAsked,
  pages,
  onHeadings,
}: FilePages & {
  View: NonNullable<typeof PdfView>;
  uri: string;
  pages: RefObject<PdfViewRef | null>;
  onHeadings: (headings: readonly PdfHeading[]) => void;
}) {
  const go = useNavigator();
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const threads = useThreads(task.id, artifact.id, records);
  const [landing, setLanding] = useState(threadId);
  /** 0 until the file is open. */
  const [count, setCount] = useState(0);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(false);
  const placed = useMemo(
    () =>
      (latest ? threads : []).flatMap(({ threadId: id, resolved, data }) => {
        const anchor =
          data.anchorKind === "element"
            ? readPdfCommentAnchor(data.artboard, data.elementId, sha256)
            : null;
        if (anchor === null) return [];
        const { left, top, right, bottom: end } = anchor.box;
        return [
          {
            id,
            page: anchor.page,
            box: [left, top, right, end].map((part) => part / UNITS),
            resolved,
          },
        ];
      }),
    [latest, sha256, threads],
  );
  const marks = useMemo(
    () =>
      placed.flatMap(({ resolved, ...mark }) => {
        const picked = mark.id === landing;
        return resolved && !picked ? [] : [{ ...mark, picked }];
      }),
    [landing, placed],
  );
  useReveal(artifact.id, (id) => {
    if (!placed.some((mark) => mark.id === id))
      toast({ message: "This comment’s place is not shown here." });
    else if (id === landing) void pages.current?.reveal(id);
    else setLanding(id);
  });
  const landed =
    count > 0 && marks.some(({ picked }) => picked) ? landing : null;
  useEffect(() => {
    if (landed !== null) void pages.current?.reveal(landed);
  }, [landed, pages]);

  function pick(place: PdfPlace, words: string): void {
    const elementId = elementIdOf(sha256, place);
    if (elementId === null) return;
    onAsked();
    haptic("tap");
    const quote = words.trim().slice(0, LONGEST_QUOTE);
    const artboard = `Page ${place.page}`;
    composeComment(go, remote, task, {
      artifact,
      anchor: {
        kind: "element",
        artboard,
        elementId,
        label: `${artboard} · ${quote.slice(0, 100) || "Selected area"}`,
      },
      quote,
      onClose: () => undefined,
      onSent: setLanding,
    });
  }

  return (
    <View style={common.fill}>
      <Pages
        ref={pages}
        style={[common.fill, { backgroundColor: colors.background }]}
        uri={uri}
        marks={marks}
        drawing={asking}
        onPick={({ nativeEvent }) => pick(nativeEvent, nativeEvent.quote)}
        onMark={({ nativeEvent: { id } }) => {
          setLanding(id);
          openThread(go, task, { artifactId: artifact.id, threadId: id });
        }}
        onSelection={({ nativeEvent }) => setSelected(nativeEvent.selected)}
        onLink={({ nativeEvent }) => openInBrowser(nativeEvent.url)}
        onReady={({ nativeEvent }) => {
          setCount(nativeEvent.pages);
          onHeadings(nativeEvent.headings);
        }}
        onPage={({ nativeEvent }) => setPage(nativeEvent.page)}
        onFail={onFail}
      />
      <PageNumber
        unit="page"
        page={page}
        count={count}
        onGo={(next) => void pages.current?.goTo(next)}
      />
      {asking && (
        <Notice text="Draw around what to comment on." onDone={onAsked} />
      )}
      {selected && !asking && latest && canCommentOnElements(remote) && (
        <View style={[styles.comment, { bottom: bottom + 12 }]}>
          <PrimaryButton
            label="Comment on selection"
            symbol="plus.bubble"
            onPress={() => void pages.current?.pickSelection()}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  comment: { position: "absolute", left: 20, right: 20 },
});
