import { cn } from "@/lib/utils";
import {
  MarkdownBlock,
  remarkDisableIndentedCode,
  useMarkdownBlocks,
} from "@tailmark/react";
import type { Element, Root } from "hast";
import { defaultSchema, type Schema } from "hast-util-sanitize";
import { useMemo, type ComponentType } from "react";
import type { Components } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import type { Pluggable, PluggableList } from "unified";
import { CodeBlock, PreBlock } from "./components/code-block";
import { MarkdownAnchor } from "./components/markdown-anchor";
import { MermaidBlock } from "./components/mermaid-block";
import { WireframeBlock } from "./components/wireframe-block";
import { TraycerChatReference } from "./components/traycer-chat-reference";
import { TraycerEpicReference } from "./components/traycer-epic-reference";
import { TraycerSpecReference } from "./components/traycer-spec-reference";
import { TraycerTicketReference } from "./components/traycer-ticket-reference";
import {
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableWrapper,
} from "./components/table-wrapper";
import {
  assistantMarkdownUrlTransform,
  markdownUrlTransform,
} from "./links/markdown-url-transform";
import { TraycerMarkdownStreamingContext } from "./markdown-streaming-context";
import {
  TRAYCER_CHAT_TAG,
  TRAYCER_EPIC_TAG,
  TRAYCER_MERMAID_TAG,
  TRAYCER_SPEC_TAG,
  TRAYCER_TICKET_TAG,
  TRAYCER_WIREFRAME_TAG,
} from "./plugins/const";
import {
  markdownRehypePlugins,
  withStreamingArtifactTailCarry,
} from "./plugins/product-rehype-plugins";
import {
  markdownSanitizeSchema,
  type MarkdownImageRendering,
} from "./plugins/rehype-sanitize-schema";
import { computeStreamingTailCarry } from "./plugins/rehype-traycer-artifact-references";

const BASE_REMARK_PLUGINS: PluggableList = [
  remarkGfm,
  remarkDisableIndentedCode,
];

const BASE_SANITIZE_SCHEMA: Schema = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.href ?? []), "streamdown"],
  },
};

const RESERVED_TAILMARK_PROPERTIES = [
  "dataMdWord",
  "dataMdNew",
  "dataMdCaret",
  "dataMdStreaming",
  "dataMdStable",
] as const;

function stripForgedTailmarkMarkers(parent: Root | Element): void {
  for (const child of parent.children) {
    if (child.type !== "element") continue;
    for (const property of RESERVED_TAILMARK_PROPERTIES) {
      delete child.properties[property];
    }
    stripForgedTailmarkMarkers(child);
  }
}

function rehypeTailmarkMarkerPolicy() {
  return (tree: Root) => {
    stripForgedTailmarkMarkers(tree);
  };
}

// Product custom tags (mermaid + traycer references) are not on react-markdown's
// `Components` keyof surface; cast after building the map so MarkdownBlock
// still receives a single stable components object.
const DEFAULT_COMPONENTS = {
  a: MarkdownAnchor as Components["a"],
  code: CodeBlock as Components["code"],
  pre: PreBlock as Components["pre"],
  table: TableWrapper as Components["table"],
  thead: TableHead as Components["thead"],
  th: TableHeader as Components["th"],
  td: TableCell as Components["td"],
  tr: TableRow as Components["tr"],
  [TRAYCER_MERMAID_TAG]: MermaidBlock as ComponentType<Record<string, unknown>>,
  [TRAYCER_WIREFRAME_TAG]: WireframeBlock as ComponentType<
    Record<string, unknown>
  >,
  [TRAYCER_SPEC_TAG]: TraycerSpecReference as ComponentType<
    Record<string, unknown>
  >,
  [TRAYCER_TICKET_TAG]: TraycerTicketReference as ComponentType<
    Record<string, unknown>
  >,
  [TRAYCER_CHAT_TAG]: TraycerChatReference as ComponentType<
    Record<string, unknown>
  >,
  [TRAYCER_EPIC_TAG]: TraycerEpicReference as ComponentType<
    Record<string, unknown>
  >,
} as Components;

export interface TraycerMarkdownProps {
  children: string;
  className: string | null;
  proseSize: "compact" | "normal";
  components: Record<string, ComponentType<Record<string, unknown>>> | null;
  /** Relaxed image sources are reserved for assistant-owned markdown. */
  imageRendering?: MarkdownImageRendering;
  remarkPlugins: PluggableList | null;
  rehypePlugins: PluggableList | null;
  quotable: boolean;
  /**
   * Whether `children` is still growing (a streaming turn). Drives per-block
   * open-tail memoization, streaming code-highlight throttling, and open
   * trailing artifact-path suppression on the final streaming block.
   */
  isStreaming: boolean;
}

export function TraycerMarkdown({
  children,
  className,
  proseSize,
  components,
  imageRendering = "standard",
  remarkPlugins,
  rehypePlugins,
  quotable,
  isStreaming,
}: TraycerMarkdownProps) {
  const mergedComponents = useMemo((): Components => {
    if (!components) return DEFAULT_COMPONENTS;
    return {
      ...DEFAULT_COMPONENTS,
      ...(components as Components),
    };
  }, [components]);

  const effectiveRemarkPlugins = useMemo<PluggableList>(
    () =>
      remarkPlugins && remarkPlugins.length > 0
        ? [...BASE_REMARK_PLUGINS, ...remarkPlugins]
        : BASE_REMARK_PLUGINS,
    [remarkPlugins],
  );

  const productPlugins = useMemo(
    () => markdownRehypePlugins(rehypePlugins),
    [rehypePlugins],
  );

  const sanitizeEntry = useMemo<Pluggable>(
    () => [
      rehypeSanitize,
      markdownSanitizeSchema(imageRendering)(
        structuredClone(BASE_SANITIZE_SCHEMA),
      ),
    ],
    [imageRendering],
  );

  const settledRehypePlugins = useMemo<PluggableList>(
    () => [
      rehypeRaw,
      ...productPlugins,
      sanitizeEntry,
      rehypeTailmarkMarkerPolicy,
    ],
    [productPlugins, sanitizeEntry],
  );

  const markdownText = String(children || "");
  const { blocks, stableCount, openFence } = useMarkdownBlocks(markdownText);
  const lastBlock = blocks.at(-1);
  const tailCarry =
    isStreaming && openFence === null && lastBlock !== undefined
      ? computeStreamingTailCarry(markdownText, lastBlock.raw)
      : null;
  const hasTrailingWhitespace = tailCarry?.hasTrailingWhitespace ?? false;
  const syntheticCount = tailCarry?.syntheticCount ?? -1;
  const closingRun = tailCarry?.closingRun ?? -1;

  const lastBlockRehypePlugins = useMemo<PluggableList>(() => {
    if (syntheticCount < 0 || closingRun < 0) return settledRehypePlugins;
    const withTail = withStreamingArtifactTailCarry(productPlugins, {
      hasTrailingWhitespace,
      syntheticCount,
      closingRun,
    });
    if (withTail === productPlugins) return settledRehypePlugins;
    return [rehypeRaw, ...withTail, sanitizeEntry, rehypeTailmarkMarkerPolicy];
  }, [
    closingRun,
    hasTrailingWhitespace,
    productPlugins,
    sanitizeEntry,
    settledRehypePlugins,
    syntheticCount,
  ]);

  const urlTransform =
    imageRendering === "assistant"
      ? assistantMarkdownUrlTransform
      : markdownUrlTransform;

  return (
    <div
      data-quotable={quotable ? "true" : undefined}
      className={cn(
        "prose dark:prose-invert md-prose max-w-none",
        proseSize === "normal" ? "prose-base" : "prose-sm",
        className,
      )}
    >
      <TraycerMarkdownStreamingContext value={isStreaming}>
        <div data-tailmark="" data-md-stable={isStreaming ? undefined : ""}>
          {blocks.map((block, index) => {
            const isUnstable = isStreaming && block.id >= stableCount;
            const isLastStreaming = isStreaming && index === blocks.length - 1;
            return (
              <div
                key={block.id}
                className="contents"
                data-md-streaming={isUnstable ? "" : undefined}
              >
                <MarkdownBlock
                  raw={block.raw}
                  components={mergedComponents}
                  remarkPlugins={effectiveRemarkPlugins}
                  rehypePlugins={
                    isLastStreaming
                      ? lastBlockRehypePlugins
                      : settledRehypePlugins
                  }
                  urlTransform={urlTransform}
                />
              </div>
            );
          })}
        </div>
      </TraycerMarkdownStreamingContext>
    </div>
  );
}
