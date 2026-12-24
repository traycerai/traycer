import type { JsonContent } from "@traycer/protocol/common/registry";
import { dashboardRequestIdsInContent } from "@traycer/protocol/common/dashboard-request-mention";
import type { FactoryDashboardRequest } from "@traycer/protocol/host/factory-dashboard";
import {
  buildQuoteBlockquote,
  normalizedQuoteLines,
  quoteParagraphNode,
} from "@/components/chat/quote/append-quote-to-draft";
import { mentionAttrsFromAttachment } from "@/lib/composer/tiptap-json-content";

/** The chip that carries a request, and the person's note after it. */
export function dashboardRequestBlocks(input: {
  readonly epicId: string;
  readonly request: FactoryDashboardRequest;
  /** What the request is about, as the chip reads. */
  readonly label: string;
}): readonly JsonContent[] {
  const { epicId, label, request } = input;
  const { about } = request;
  const chip: JsonContent = {
    type: "mention",
    attrs: mentionAttrsFromAttachment({
      kind: "mention",
      contextType: "dashboard-request",
      path: `dashboard-request:${request.requestId}`,
      pathKind: null,
      relPath: null,
      absolutePath: null,
      workspacePath: null,
      label,
      description: request.note,
      epicId,
      requestId: request.requestId,
      tabId: about.kind === "newTab" ? null : about.tabId,
      widgetId: about.kind === "widget" ? about.widgetId : null,
      copyOf: about.kind === "newTab" ? about.copyOf : null,
    }),
  };
  const [first, ...rest] = normalizedQuoteLines(request.note);
  return [
    {
      type: "paragraph",
      content: [chip, { type: "text", text: ` ${first}` }],
    },
    ...rest.map(quoteParagraphNode),
  ];
}

/**
 * The person's note for an agent whose computer keeps no requests, under a
 * quotation of what it is about. The title is an agent's own words, so it
 * stays inside the quotation.
 */
export function dashboardNoteBlocks(input: {
  /** `null` for the whole dashboard. */
  readonly chart: { readonly title: string; readonly widgetId: string } | null;
  readonly windowDays: number;
  readonly note: string;
}): readonly JsonContent[] {
  const { chart, note, windowDays } = input;
  const subject =
    chart === null
      ? "Task dashboard"
      : `Task dashboard · ${chart.title} (widget ID: ${chart.widgetId})`;
  return [
    buildQuoteBlockquote({
      text: `${subject} · ${String(windowDays)} days`,
      fenceLanguage: null,
    }),
    ...normalizedQuoteLines(note).map(quoteParagraphNode),
  ];
}

/**
 * The draft without a request's chip, and without its note while the person
 * has not changed it or put anything beside it.
 */
export function withoutDashboardRequest(
  content: JsonContent,
  requestId: string,
  note: string,
): JsonContent {
  const blocks = content.content ?? [];
  const at = blocks.findIndex((block) =>
    dashboardRequestIdsInContent(block).includes(requestId),
  );
  if (at === -1) return content;
  const lines = normalizedQuoteLines(note);
  const added = blocks.slice(at, at + lines.length);
  const untouched = lines.every(
    (line, index) =>
      index < added.length &&
      textBeside(added[index], requestId) === line.trim(),
  );
  return {
    ...content,
    content: untouched
      ? [...blocks.slice(0, at), ...blocks.slice(at + lines.length)]
      : blocks.map((block, index) =>
          index === at ? withoutChip(block, requestId) : block,
        ),
  };
}

/** A block's text; `null` when more than the request's chip is beside it. */
function textBeside(block: JsonContent, requestId: string): string | null {
  const rest = withoutChip(block, requestId).content ?? [];
  return rest.every((node) => node.type === "text")
    ? rest
        .map((node) => node.text ?? "")
        .join("")
        .trim()
    : null;
}

function withoutChip(node: JsonContent, requestId: string): JsonContent {
  return {
    ...node,
    content: (node.content ?? []).flatMap((child) =>
      child.type === "mention" &&
      dashboardRequestIdsInContent(child).includes(requestId)
        ? []
        : [child.content === undefined ? child : withoutChip(child, requestId)],
    ),
  };
}
