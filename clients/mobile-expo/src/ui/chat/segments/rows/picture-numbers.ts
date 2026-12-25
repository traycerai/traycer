import type { JsonContent } from "@traycer/protocol/common/registry";

export type PictureNumbers = ReadonlyMap<JsonContent, number>;

/**
 * The number of each picture of a message, from 1, when it has several and one
 * of them stands among words: "make Image#2 look like Image#1". `null`
 * otherwise, since the pictures above the message then say enough.
 */
export function pictureNumbers(content: JsonContent): PictureNumbers | null {
  const numbers = new Map<JsonContent, number>();
  let named = false;
  const visit = (node: JsonContent) => {
    const children = node.content ?? [];
    if (node.type === "imageAttachment") numbers.set(node, numbers.size + 1);
    else if (node.type === "paragraph")
      named ||=
        children.some((child) => child.type === "imageAttachment") &&
        children.some((child) =>
          child.type === "text"
            ? child.text?.trim()
            : child.type !== "imageAttachment" && child.type !== "hardBreak",
        );
    children.forEach(visit);
  };
  visit(content);
  return named && numbers.size > 1 ? numbers : null;
}
