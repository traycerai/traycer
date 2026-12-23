import type { JsonContent } from "@traycer/protocol/common/registry";

import { ownValue } from "@/lib/own-value";

/**
 * The attribute that marks each chip's element in composer HTML. The prompt
 * box writes it when it copies a chip and parses it back into the chip on
 * paste, and a sent message's chip twin carries it so that a selection copied
 * out of the transcript pastes as the same chip.
 */
export const COMPOSER_CHIP_HTML_MARKERS = {
  mention: "data-composer-mention",
  slashCommand: "data-composer-slash-command",
  imageAttachment: "data-composer-image-attachment",
  fileAttachment: "data-composer-file-attachment",
} as const;

/**
 * The attributes the prompt box's parse rules read a chip node back from: its
 * marker, and every attribute as `data-<name>`. HTML attribute names are
 * case-insensitive, so they are written lowercased, the form `getAttribute`
 * reads them in anyway.
 */
export function composerChipHtmlAttributes(
  node: JsonContent,
): Record<string, string> {
  const marker = ownValue<string>(COMPOSER_CHIP_HTML_MARKERS, node.type ?? "");
  if (marker === undefined) return {};
  const attributes: Record<string, string> = { [marker]: "" };
  for (const [name, value] of Object.entries(node.attrs ?? {})) {
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      attributes[`data-${name.toLowerCase()}`] = String(value);
    }
  }
  return attributes;
}
