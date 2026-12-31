import { memo, useMemo, type ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { RenderedComposerNode } from "./render-node";
import { QuoteGroupCard } from "./quote-card";
import type { ComposerContentRenderVariant } from "./types";
import { composerContentRenderProfile } from "./render-profile";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import { buildImageAttachmentDisplayLabels } from "@/lib/composer/image-attachment-labels";
import { useComposerChipSelection } from "@/lib/composer/composer-chip-selection";

interface ComposerContentRendererProps {
  readonly content: JsonContent;
  readonly variant: ComposerContentRenderVariant | undefined;
  readonly className: string | undefined;
  readonly testId: string | undefined;
}

function ComposerContentRendererBase(
  props: ComposerContentRendererProps,
): ReactNode {
  useComposerChipSelection();
  const { className, content, testId } = props;
  const variant = props.variant ?? "message";
  const profile = composerContentRenderProfile(variant);
  const topNodes = content.content ?? [];
  const imageAtoms = useMemo(() => collectImageAtoms(content), [content]);
  const context = useMemo(
    () => ({
      draft: variant === "draft",
      imageLabelsById: buildImageAttachmentDisplayLabels(imageAtoms),
      profile,
    }),
    [imageAtoms, profile, variant],
  );

  const renderTop = (node: JsonContent, i: number): ReactNode => {
    const nodeKey = `n${i}`;
    const child = (
      <RenderedComposerNode
        key={nodeKey}
        node={node}
        nodeKey={nodeKey}
        context={context}
      />
    );
    return profile.renderTopLevelNode({
      child,
      index: i,
      nodeKey,
    });
  };
  const children: ReactNode[] =
    variant === "message"
      ? quoteRuns(topNodes).map((run) =>
          run.quotes.length < 2 ? (
            run.nodes.map(({ node, index }) => renderTop(node, index))
          ) : (
            <QuoteGroupCard key={`g${run.nodes[0].index}`} quotes={run.quotes}>
              {run.nodes.map(({ node, index }) => renderTop(node, index))}
            </QuoteGroupCard>
          ),
        )
      : topNodes.map(renderTop);

  // The live editor keeps a writable paragraph after a final block.
  const last = topNodes.at(-1)?.type;
  if (
    variant === "draft" &&
    last !== undefined &&
    last !== "paragraph" &&
    last !== "skillReview"
  ) {
    children.push(
      <p key="trailing">
        <br />
      </p>,
    );
  }
  return profile.renderRoot({ children, className, testId });
}

interface PlacedNode {
  readonly node: JsonContent;
  readonly index: number;
}

interface QuoteRun {
  readonly nodes: PlacedNode[];
  readonly quotes: JsonContent[];
}

/**
 * The nodes in order, with quotes that follow each other in one run. Quoting
 * leaves an empty line or its source's chip after a quote; neither parts two
 * quotes, while words of the writer's own do.
 */
function quoteRuns(nodes: ReadonlyArray<JsonContent>): ReadonlyArray<QuoteRun> {
  const runs: QuoteRun[] = [];
  let blanks: PlacedNode[] = [];
  const endBlanks = (): void => {
    runs.push(...blanks.map((blank) => ({ nodes: [blank], quotes: [] })));
    blanks = [];
  };
  nodes.forEach((node, index) => {
    const open = runs.at(-1);
    const quoted = isQuote(node);
    if (open === undefined || open.quotes.length === 0) {
      runs.push({ nodes: [{ node, index }], quotes: quoted ? [node] : [] });
      return;
    }
    if (quoted) {
      open.nodes.push({ node, index });
      open.quotes.push(node);
      blanks = [];
      return;
    }
    if (isBlank(node)) {
      blanks.push({ node, index });
      return;
    }
    if (
      open.nodes.at(-1)?.node.type === "sourcedQuote" &&
      blanks.length === 0 &&
      holdsOnlyItsSource(node)
    ) {
      open.nodes.push({ node, index });
      return;
    }
    endBlanks();
    runs.push({ nodes: [{ node, index }], quotes: [] });
  });
  endBlanks();
  return runs;
}

function isQuote(node: JsonContent): boolean {
  return node.type === "blockquote" || node.type === "sourcedQuote";
}

function isBlank(node: JsonContent): boolean {
  return node.type === "paragraph" && (node.content ?? []).length === 0;
}

function holdsOnlyItsSource(node: JsonContent): boolean {
  const words = (node.content ?? []).filter(
    (child) => child.type !== "text" || (child.text ?? "").trim().length > 0,
  );
  return (
    node.type === "paragraph" &&
    words.length === 1 &&
    words[0].type === "mention"
  );
}

export const ComposerContentRenderer = memo(ComposerContentRendererBase);
