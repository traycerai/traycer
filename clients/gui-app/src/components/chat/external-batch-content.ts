import type { JsonContent } from "@traycer/protocol/common/registry";
import { parseHttpUrl } from "@/lib/browser-view/browser-tab-display";

/** Where the services that tell several events in one message have their items. */
const ITEM_ORIGINS = [
  /^https:\/\/(?:[a-z0-9-]+\.)?sentry\.io$/,
  /^https:\/\/(?:[a-z0-9-]+\.)*pagerduty\.com$/,
];

/**
 * The text of several events as it is drawn: a paragraph for each line, which
 * the computer sends as one text with line breaks, and the address a line ends
 * on as a link, where it leads to Sentry or PagerDuty. The service adds that
 * one. Any other address is part of the item's title, which whoever can raise
 * an error writes, and stays plain text.
 */
export function externalBatchContent(
  content: JsonContent | null,
): JsonContent | null {
  return content === null
    ? null
    : { ...content, content: (content.content ?? []).flatMap(blockLines) };
}

function blockLines(block: JsonContent): JsonContent[] {
  const inline = block.content ?? [];
  if (block.type !== "paragraph" || inline.some(({ type }) => type !== "text"))
    return [block];
  return inline
    .map(({ text }) => text ?? "")
    .join("")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => ({ type: "paragraph", content: lineContent(line) }));
}

function lineContent(line: string): JsonContent[] {
  const start = line.lastIndexOf(" ") + 1;
  const address = line.slice(start);
  const origin = parseHttpUrl(address)?.origin ?? "";
  return ITEM_ORIGINS.some((service) => service.test(origin))
    ? [
        { type: "text", text: line.slice(0, start) },
        {
          type: "text",
          text: address,
          marks: [{ type: "link", attrs: { href: address } }],
        },
      ]
    : [{ type: "text", text: line }];
}
