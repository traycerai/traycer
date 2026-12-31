import { memo, useMemo, type ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { RenderedComposerNode } from "./render-node";
import { QuoteGroupCard } from "./quote-card";
import type { ComposerContentRenderVariant } from "./types";
import { composerContentRenderProfile } from "./render-profile";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import { buildImageAttachmentDisplayLabels } from "@/lib/composer/image-attachment-labels";
import { prQuoteParts, type PrQuoteParts } from "@/lib/pr/pr-quote";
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
      ? prQuoteRuns(topNodes).map((run) =>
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

interface PrQuoteRun {
  readonly nodes: { readonly node: JsonContent; readonly index: number }[];
  readonly quotes: PrQuoteParts[];
}

/**
 * The nodes in order, with pull request quotes that follow each other in one
 * run. Quoting leaves an empty line after each quote, which does not part them.
 */
function prQuoteRuns(
  nodes: ReadonlyArray<JsonContent>,
): ReadonlyArray<PrQuoteRun> {
  const runs: PrQuoteRun[] = [];
  let blanks: PrQuoteRun["nodes"] = [];
  nodes.forEach((node, index) => {
    const parts = prQuoteParts(node);
    const last = runs.at(-1);
    if (parts !== null && last !== undefined && last.quotes.length > 0) {
      last.nodes.push({ node, index });
      last.quotes.push(parts);
      blanks = [];
      return;
    }
    if (
      last !== undefined &&
      last.quotes.length > 0 &&
      node.type === "paragraph" &&
      (node.content ?? []).length === 0
    ) {
      blanks.push({ node, index });
      return;
    }
    runs.push(...blanks.map((blank) => ({ nodes: [blank], quotes: [] })), {
      nodes: [{ node, index }],
      quotes: parts === null ? [] : [parts],
    });
    blanks = [];
  });
  return [...runs, ...blanks.map((blank) => ({ nodes: [blank], quotes: [] }))];
}

export const ComposerContentRenderer = memo(ComposerContentRendererBase);
