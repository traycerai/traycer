import type { JsonContent } from "@traycer/protocol/common/registry";
import { editorNodeSize } from "@/components/chat/composer/draft-with-box-below";
import { jsonValuesEqual } from "@/lib/json-values-equal";

export interface PreservedPendingImagesSelection {
  readonly from: number;
  readonly to: number;
}

interface PendingImageEntry {
  readonly id: string | null;
  readonly node: JsonContent;
  readonly blockIndex: number;
  readonly leftTokens: ReadonlyArray<ContextToken>;
  readonly rightTokens: ReadonlyArray<ContextToken>;
}

interface ContextToken {
  readonly kind: "anchor" | "space";
  readonly key: string;
}

interface JoinedParagraphToken {
  readonly kind: "anchor" | "space";
  readonly key: string;
  readonly before: ParagraphPoint;
  readonly after: ParagraphPoint;
  readonly docPosBefore: number;
  readonly docPosAfter: number;
}

interface ParagraphPoint {
  readonly childIndex: number;
  readonly textOffset: number;
}

interface CandidateMatch {
  readonly blockIndex: number;
  readonly point: ParagraphPoint;
  readonly docPos: number;
  readonly bothSidesAnchored: number;
  readonly exactIntraSplit: number;
  readonly totalAnchors: number;
  readonly totalSpaces: number;
  readonly sameParagraph: number;
}

const CONTEXT_TOKEN_PATTERN =
  /[\p{L}\p{M}\p{N}\p{Pc}]+|\s|[^\p{L}\p{M}\p{N}\p{Pc}\s]/gu;
const WORD_FRAGMENT_PATTERN = /^[\p{L}\p{M}\p{N}\p{Pc}]+$/u;

export function isPendingBase64ImageNode(node: JsonContent): boolean {
  return (
    node.type === "imageAttachment" &&
    typeof node.attrs?.b64content === "string"
  );
}

export function hasPendingBase64Images(content: JsonContent): boolean {
  if (isPendingBase64ImageNode(content)) return true;
  const children = content.content;
  if (children === undefined) return false;
  return children.some(hasPendingBase64Images);
}

/**
 * Re-inserts pending inline `b64content` image nodes from `localContent` that
 * were stripped at a persistence/IPC boundary before `joinedContent` was
 * produced. Each pending node stays next to its surrounding text when that
 * text still exists in `joinedContent`, or moves to the end when that text is
 * gone.
 */
export function preservePendingBase64Images(
  localContent: JsonContent,
  localSelection: PreservedPendingImagesSelection | null,
  joinedContent: JsonContent,
  joinedSelection: PreservedPendingImagesSelection | null,
): {
  readonly content: JsonContent;
  readonly selection: PreservedPendingImagesSelection | null;
} {
  if (!hasPendingBase64Images(localContent)) {
    return { content: joinedContent, selection: joinedSelection };
  }

  const existingIds = collectImageAttachmentIds(joinedContent);
  const allPendingIds = collectPendingImageIds(localContent);
  const missingPending = collectPendingEntries(
    localContent,
    existingIds,
    allPendingIds,
  );
  if (missingPending.length === 0) {
    return { content: joinedContent, selection: joinedSelection };
  }

  let currentDoc = joinedContent;
  let currentSelection = joinedSelection;
  const placedIds = new Set<string>(existingIds);

  for (const entry of missingPending) {
    const freshEntry =
      entry.id !== null
        ? (recollectSinglePendingEntry(
            localContent,
            entry.id,
            placedIds,
            allPendingIds,
          ) ?? entry)
        : entry;
    const inserted = insertPendingImage(currentDoc, freshEntry);
    currentDoc = inserted.content;
    if (currentSelection !== null) {
      currentSelection = shiftSelection(
        currentSelection,
        inserted.insertedDocPos,
        inserted.shiftSize,
      );
    }
    if (entry.id !== null) {
      placedIds.add(entry.id);
    }
  }

  if (
    currentSelection === null &&
    localSelection !== null &&
    jsonValuesEqual(localContent, currentDoc)
  ) {
    currentSelection = localSelection;
  }

  return { content: currentDoc, selection: currentSelection };
}

function shiftSelection(
  selection: PreservedPendingImagesSelection,
  insertedDocPos: number,
  shiftSize: number,
): PreservedPendingImagesSelection {
  return {
    from:
      selection.from >= insertedDocPos
        ? selection.from + shiftSize
        : selection.from,
    to:
      selection.to >= insertedDocPos ? selection.to + shiftSize : selection.to,
  };
}

function imageNodeId(node: JsonContent): string | null {
  return typeof node.attrs?.id === "string" && node.attrs.id.length > 0
    ? node.attrs.id
    : null;
}

function collectImageAttachmentIds(content: JsonContent): Set<string> {
  const ids = new Set<string>();
  const visit = (node: JsonContent): void => {
    if (node.type === "imageAttachment") {
      const id = imageNodeId(node);
      if (id !== null) ids.add(id);
      return;
    }
    node.content?.forEach(visit);
  };
  visit(content);
  return ids;
}

function collectPendingImageIds(content: JsonContent): Set<string> {
  const ids = new Set<string>();
  const visit = (node: JsonContent): void => {
    if (isPendingBase64ImageNode(node)) {
      const id = imageNodeId(node);
      if (id !== null) ids.add(id);
      return;
    }
    node.content?.forEach(visit);
  };
  visit(content);
  return ids;
}

function inlineNodeTokens(
  node: JsonContent,
  placedIds: ReadonlySet<string>,
  allPendingIds: ReadonlySet<string>,
): ReadonlyArray<ContextToken> {
  if (isPendingBase64ImageNode(node)) {
    const id = imageNodeId(node);
    if (id !== null && placedIds.has(id)) {
      return [{ kind: "anchor", key: `img:${id}` }];
    }
    return [];
  }
  if (node.type === "imageAttachment") {
    const id = imageNodeId(node);
    if (id !== null && (placedIds.has(id) || !allPendingIds.has(id))) {
      return [{ kind: "anchor", key: `img:${id}` }];
    }
  }
  if (node.type === "text") {
    const text = node.text ?? "";
    const parts = text.match(CONTEXT_TOKEN_PATTERN) ?? [];
    return parts.map((part): ContextToken =>
      /^\s+$/u.test(part)
        ? { kind: "space", key: " " }
        : { kind: "anchor", key: `t:${part}` },
    );
  }
  return [{ kind: "anchor", key: `n:${JSON.stringify(node)}` }];
}

function wordFragmentOf(token: ContextToken | undefined): string | null {
  if (token?.kind !== "anchor" || !token.key.startsWith("t:")) return null;
  const fragment = token.key.slice(2);
  return WORD_FRAGMENT_PATTERN.test(fragment) ? fragment : null;
}

function coalesceAdjacentWordTokens(
  tokens: ReadonlyArray<ContextToken>,
): ReadonlyArray<ContextToken> {
  const merged: ContextToken[] = [];
  for (const token of tokens) {
    const previous = merged.at(-1);
    const prevWord = wordFragmentOf(previous);
    const nextWord = wordFragmentOf(token);
    if (prevWord !== null && nextWord !== null) {
      merged[merged.length - 1] = {
        kind: "anchor",
        key: `t:${prevWord}${nextWord}`,
      };
      continue;
    }
    merged.push(token);
  }
  return merged;
}

function collectPendingEntries(
  localContent: JsonContent,
  placedIds: ReadonlySet<string>,
  allPendingIds: ReadonlySet<string>,
): ReadonlyArray<PendingImageEntry> {
  const entries: PendingImageEntry[] = [];
  const blocks = localContent.content ?? [];
  for (const [blockIndex, block] of blocks.entries()) {
    if (block.type === "paragraph") {
      const children = block.content ?? [];
      for (const [childIndex, child] of children.entries()) {
        if (!isPendingBase64ImageNode(child)) continue;
        const id = imageNodeId(child);
        if (id !== null && placedIds.has(id)) continue;
        const leftTokens = coalesceAdjacentWordTokens(
          children
            .slice(0, childIndex)
            .flatMap((sibling) =>
              inlineNodeTokens(sibling, placedIds, allPendingIds),
            ),
        );
        const rightTokens = coalesceAdjacentWordTokens(
          children
            .slice(childIndex + 1)
            .flatMap((sibling) =>
              inlineNodeTokens(sibling, placedIds, allPendingIds),
            ),
        );
        entries.push({
          id,
          node: child,
          blockIndex,
          leftTokens,
          rightTokens,
        });
      }
      continue;
    }
    collectNestedPendingEntries(block, blockIndex, placedIds, entries);
  }
  return entries;
}

function recollectSinglePendingEntry(
  localContent: JsonContent,
  targetId: string,
  placedIds: ReadonlySet<string>,
  allPendingIds: ReadonlySet<string>,
): PendingImageEntry | null {
  const blocks = localContent.content ?? [];
  for (const [blockIndex, block] of blocks.entries()) {
    if (block.type !== "paragraph") continue;
    const children = block.content ?? [];
    for (const [childIndex, child] of children.entries()) {
      if (!isPendingBase64ImageNode(child) || imageNodeId(child) !== targetId) {
        continue;
      }
      return {
        id: targetId,
        node: child,
        blockIndex,
        leftTokens: coalesceAdjacentWordTokens(
          children
            .slice(0, childIndex)
            .flatMap((sibling) =>
              inlineNodeTokens(sibling, placedIds, allPendingIds),
            ),
        ),
        rightTokens: coalesceAdjacentWordTokens(
          children
            .slice(childIndex + 1)
            .flatMap((sibling) =>
              inlineNodeTokens(sibling, placedIds, allPendingIds),
            ),
        ),
      };
    }
  }
  return null;
}

function collectNestedPendingEntries(
  node: JsonContent,
  blockIndex: number,
  placedIds: ReadonlySet<string>,
  out: PendingImageEntry[],
): void {
  if (isPendingBase64ImageNode(node)) {
    const id = imageNodeId(node);
    if (id !== null && placedIds.has(id)) return;
    out.push({
      id,
      node,
      blockIndex,
      leftTokens: [],
      rightTokens: [],
    });
    return;
  }
  node.content?.forEach((child) => {
    collectNestedPendingEntries(child, blockIndex, placedIds, out);
  });
}

function tokenizeJoinedParagraph(
  block: JsonContent,
  paragraphContentDocPos: number,
): {
  readonly tokens: ReadonlyArray<JoinedParagraphToken>;
  readonly endPoint: ParagraphPoint;
  readonly endDocPos: number;
} {
  const children = block.content ?? [];
  const tokens: JoinedParagraphToken[] = [];
  let docPos = paragraphContentDocPos;

  for (const [childIndex, child] of children.entries()) {
    if (child.type === "text") {
      const text = child.text ?? "";
      let offset = 0;
      for (const match of text.matchAll(CONTEXT_TOKEN_PATTERN)) {
        const part = match[0];
        const start = match.index;
        const end = start + part.length;
        tokens.push({
          kind: /^\s+$/u.test(part) ? "space" : "anchor",
          key: /^\s+$/u.test(part) ? " " : `t:${part}`,
          before: { childIndex, textOffset: start },
          after: { childIndex, textOffset: end },
          docPosBefore: docPos + start,
          docPosAfter: docPos + end,
        });
        offset = end;
      }
      docPos += Math.max(offset, text.length);
      continue;
    }
    const id = child.type === "imageAttachment" ? imageNodeId(child) : null;
    const key = id !== null ? `img:${id}` : `n:${JSON.stringify(child)}`;
    const size = editorNodeSize(child);
    tokens.push({
      kind: "anchor",
      key,
      before: { childIndex, textOffset: 0 },
      after: { childIndex: childIndex + 1, textOffset: 0 },
      docPosBefore: docPos,
      docPosAfter: docPos + size,
    });
    docPos += size;
  }

  return {
    tokens,
    endPoint: { childIndex: children.length, textOffset: 0 },
    endDocPos: docPos,
  };
}

function scoreLeftMatch(
  leftTokens: ReadonlyArray<ContextToken>,
  joinedTokens: ReadonlyArray<JoinedParagraphToken>,
  boundaryIndex: number,
): { readonly anchors: number; readonly spaces: number } {
  let li = leftTokens.length - 1;
  let ji = boundaryIndex - 1;
  let anchors = 0;
  let spaces = 0;
  while (li >= 0 && ji >= 0) {
    const localToken = leftTokens[li];
    const joinedToken = joinedTokens[ji];
    if (localToken.key === joinedToken.key) {
      if (localToken.kind === "anchor") anchors += 1;
      else spaces += 1;
      li -= 1;
      ji -= 1;
      continue;
    }
    if (localToken.kind === "space" && spaces === 0 && anchors === 0) {
      li -= 1;
      continue;
    }
    break;
  }
  return { anchors, spaces };
}

function scoreRightMatch(
  rightTokens: ReadonlyArray<ContextToken>,
  joinedTokens: ReadonlyArray<JoinedParagraphToken>,
  boundaryIndex: number,
): { readonly anchors: number; readonly spaces: number } {
  let ri = 0;
  let ji = boundaryIndex;
  let anchors = 0;
  let spaces = 0;
  while (ri < rightTokens.length && ji < joinedTokens.length) {
    const localToken = rightTokens[ri];
    const joinedToken = joinedTokens[ji];
    if (localToken.key === joinedToken.key) {
      if (localToken.kind === "anchor") anchors += 1;
      else spaces += 1;
      ri += 1;
      ji += 1;
      continue;
    }
    if (localToken.kind === "space" && spaces === 0 && anchors === 0) {
      ri += 1;
      continue;
    }
    break;
  }
  return { anchors, spaces };
}

function isBetterCandidate(a: CandidateMatch, b: CandidateMatch): boolean {
  if (a.bothSidesAnchored !== b.bothSidesAnchored) {
    return a.bothSidesAnchored > b.bothSidesAnchored;
  }
  if (a.exactIntraSplit !== b.exactIntraSplit) {
    return a.exactIntraSplit > b.exactIntraSplit;
  }
  if (a.totalAnchors !== b.totalAnchors) {
    return a.totalAnchors > b.totalAnchors;
  }
  if (a.totalSpaces !== b.totalSpaces) {
    return a.totalSpaces > b.totalSpaces;
  }
  if (a.sameParagraph !== b.sameParagraph) {
    return a.sameParagraph > b.sameParagraph;
  }
  return false;
}

function insertIntoParagraphAtPoint(
  paragraph: JsonContent,
  point: ParagraphPoint,
  nodeToInsert: JsonContent,
): JsonContent {
  const children = paragraph.content ?? [];
  if (point.childIndex >= children.length) {
    return {
      ...paragraph,
      content: [...children, nodeToInsert],
    };
  }
  const target = children[point.childIndex];
  if (target.type !== "text" || point.textOffset <= 0) {
    return {
      ...paragraph,
      content: [
        ...children.slice(0, point.childIndex),
        nodeToInsert,
        ...children.slice(point.childIndex),
      ],
    };
  }
  const text = target.text ?? "";
  if (point.textOffset >= text.length) {
    return {
      ...paragraph,
      content: [
        ...children.slice(0, point.childIndex + 1),
        nodeToInsert,
        ...children.slice(point.childIndex + 1),
      ],
    };
  }
  const leftText: JsonContent = {
    ...target,
    text: text.slice(0, point.textOffset),
  };
  const rightText: JsonContent = {
    ...target,
    text: text.slice(point.textOffset),
  };
  return {
    ...paragraph,
    content: [
      ...children.slice(0, point.childIndex),
      leftText,
      nodeToInsert,
      rightText,
      ...children.slice(point.childIndex + 1),
    ],
  };
}

function bestCandidateInParagraph(
  block: JsonContent,
  blockIndex: number,
  paragraphContentDocPos: number,
  entry: PendingImageEntry,
): CandidateMatch | null {
  const tokenized = tokenizeJoinedParagraph(block, paragraphContentDocPos);
  let best: CandidateMatch | null = null;
  for (let b = 0; b <= tokenized.tokens.length; b += 1) {
    const candidate = candidateAtBoundary(tokenized, blockIndex, b, entry);
    if (
      candidate !== null &&
      (best === null || isBetterCandidate(candidate, best))
    ) {
      best = candidate;
    }
  }
  const intra = bestIntraWordCandidate(tokenized.tokens, blockIndex, entry);
  if (intra !== null && (best === null || isBetterCandidate(intra, best))) {
    best = intra;
  }
  return best;
}

function bestIntraWordCandidate(
  joinedTokens: ReadonlyArray<JoinedParagraphToken>,
  blockIndex: number,
  entry: PendingImageEntry,
): CandidateMatch | null {
  const leftFragment = wordFragmentOf(entry.leftTokens.at(-1));
  const rightFragment = wordFragmentOf(entry.rightTokens[0]);
  if (leftFragment === null || rightFragment === null) return null;

  const word = leftFragment + rightFragment;
  let best: CandidateMatch | null = null;
  for (const [tokenIndex, token] of joinedTokens.entries()) {
    const joinedWord = wordFragmentOf(token);
    if (
      joinedWord === null ||
      token.before.childIndex !== token.after.childIndex
    )
      continue;
    const first = joinedWord.indexOf(word);
    if (first < 0) continue;

    // Interior matches tie. Only a match at an edge can score additional
    // context, so a repeated word needs at most two candidates.
    const last = joinedWord.length - word.length;
    const starts =
      first !== last && joinedWord.endsWith(word) ? [first, last] : [first];
    for (const start of starts) {
      const candidate = buildIntraSplitCandidate(
        joinedTokens,
        token,
        tokenIndex,
        {
          blockIndex,
          entry,
          offset: start + leftFragment.length,
          exactLeft: start === 0,
          exactRight: start === last,
        },
      );
      if (best === null || isBetterCandidate(candidate, best)) best = candidate;
    }
  }
  return best;
}

function buildIntraSplitCandidate(
  joinedTokens: ReadonlyArray<JoinedParagraphToken>,
  token: JoinedParagraphToken,
  tokenIndex: number,
  split: {
    readonly blockIndex: number;
    readonly entry: PendingImageEntry;
    readonly offset: number;
    readonly exactLeft: boolean;
    readonly exactRight: boolean;
  },
): CandidateMatch {
  const outerLeft = split.exactLeft
    ? scoreLeftMatch(
        split.entry.leftTokens.slice(0, -1),
        joinedTokens,
        tokenIndex,
      )
    : { anchors: 0, spaces: 0 };
  const outerRight = split.exactRight
    ? scoreRightMatch(
        split.entry.rightTokens.slice(1),
        joinedTokens,
        tokenIndex + 1,
      )
    : { anchors: 0, spaces: 0 };
  return {
    blockIndex: split.blockIndex,
    point: {
      childIndex: token.before.childIndex,
      textOffset: token.before.textOffset + split.offset,
    },
    docPos: token.docPosBefore + split.offset,
    bothSidesAnchored: 1,
    exactIntraSplit: (split.exactLeft ? 1 : 0) + (split.exactRight ? 1 : 0),
    totalAnchors: 2 + outerLeft.anchors + outerRight.anchors,
    totalSpaces: outerLeft.spaces + outerRight.spaces,
    sameParagraph: split.blockIndex === split.entry.blockIndex ? 1 : 0,
  };
}

function candidateAtBoundary(
  tokenized: {
    readonly tokens: ReadonlyArray<JoinedParagraphToken>;
    readonly endPoint: ParagraphPoint;
    readonly endDocPos: number;
  },
  blockIndex: number,
  b: number,
  entry: PendingImageEntry,
): CandidateMatch | null {
  const left = scoreLeftMatch(entry.leftTokens, tokenized.tokens, b);
  const right = scoreRightMatch(entry.rightTokens, tokenized.tokens, b);
  const totalAnchors = left.anchors + right.anchors;
  if (totalAnchors === 0) return null;
  const point =
    b === 0
      ? (tokenized.tokens[0]?.before ?? tokenized.endPoint)
      : tokenized.tokens[b - 1].after;
  const docPos =
    b === 0
      ? (tokenized.tokens[0]?.docPosBefore ?? tokenized.endDocPos)
      : tokenized.tokens[b - 1].docPosAfter;
  return {
    blockIndex,
    point,
    docPos,
    bothSidesAnchored: left.anchors > 0 && right.anchors > 0 ? 1 : 0,
    exactIntraSplit: 2,
    totalAnchors,
    totalSpaces: left.spaces + right.spaces,
    sameParagraph: blockIndex === entry.blockIndex ? 1 : 0,
  };
}

function findBestInsertionCandidate(
  blocks: ReadonlyArray<JsonContent>,
  entry: PendingImageEntry,
): CandidateMatch | null {
  const hasContext =
    entry.leftTokens.some((token) => token.kind === "anchor") ||
    entry.rightTokens.some((token) => token.kind === "anchor");
  if (!hasContext) return null;
  let best: CandidateMatch | null = null;
  let runningDocPos = 0;
  for (const [blockIndex, block] of blocks.entries()) {
    if (block.type === "paragraph") {
      const candidate = bestCandidateInParagraph(
        block,
        blockIndex,
        runningDocPos + 1,
        entry,
      );
      if (
        candidate !== null &&
        (best === null || isBetterCandidate(candidate, best))
      ) {
        best = candidate;
      }
    }
    runningDocPos += editorNodeSize(block);
  }
  return best;
}

function insertPendingImage(
  doc: JsonContent,
  entry: PendingImageEntry,
): {
  readonly content: JsonContent;
  readonly insertedDocPos: number;
  readonly shiftSize: number;
} {
  const blocks = doc.content ?? [];
  const best = findBestInsertionCandidate(blocks, entry);

  if (best !== null) {
    const nextBlocks = blocks.map((block, index) =>
      index === best.blockIndex
        ? insertIntoParagraphAtPoint(block, best.point, entry.node)
        : block,
    );
    return {
      content: { ...doc, content: nextBlocks },
      insertedDocPos: best.docPos,
      shiftSize: editorNodeSize(entry.node),
    };
  }

  return appendPendingImageAtEnd(doc, entry.node);
}

function appendPendingImageAtEnd(
  doc: JsonContent,
  nodeToInsert: JsonContent,
): {
  readonly content: JsonContent;
  readonly insertedDocPos: number;
  readonly shiftSize: number;
} {
  const blocks = doc.content ?? [];
  const totalDocContentSize = blocks.reduce(
    (sum, block) => sum + editorNodeSize(block),
    0,
  );
  if (blocks.length > 0 && blocks[blocks.length - 1].type === "paragraph") {
    const lastIndex = blocks.length - 1;
    const lastBlock = blocks[lastIndex];
    const nextLastBlock: JsonContent = {
      ...lastBlock,
      content: [...(lastBlock.content ?? []), nodeToInsert],
    };
    return {
      content: {
        ...doc,
        content: [...blocks.slice(0, lastIndex), nextLastBlock],
      },
      insertedDocPos: totalDocContentSize - 1,
      shiftSize: editorNodeSize(nodeToInsert),
    };
  }
  const trailingParagraph: JsonContent = {
    type: "paragraph",
    content: [nodeToInsert],
  };
  return {
    content: {
      ...doc,
      content: [...blocks, trailingParagraph],
    },
    insertedDocPos: totalDocContentSize,
    shiftSize: editorNodeSize(trailingParagraph),
  };
}
