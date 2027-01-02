import type { Root } from "hast";
import { visit } from "unist-util-visit";
import { LINE_SUFFIX_PATTERN } from "../links/classify-href";

/**
 * A file name on its own: no folder, and a dot, which tells it from a real
 * scheme (`tel:112`) and from `localhost:3000`. Digits and dots alone are an
 * IP address. `example.org:3000` can't be told from a file and reads as one.
 */
const BARE_FILE_NAME = /^(?![\d.]+$)[^/?#:]*\.[^/?#:]*$/;

/**
 * A link to a file in the top folder with a line, such as `README.md:42`, reads
 * as a URL with the scheme `README.md`, which the sanitize pass drops. Writes
 * it as the relative path it is (`./README.md:42`) before that pass. The result
 * starts with `./`, so no link gains a scheme here.
 */
export function rehypeRootFileLinks() {
  return (tree: Root) => {
    visit(tree, "element", (node) => {
      const href = node.properties.href;
      if (node.tagName !== "a" || typeof href !== "string") return;
      const path = href.split("#", 1)[0];
      const line = LINE_SUFFIX_PATTERN.exec(path);
      if (line !== null && BARE_FILE_NAME.test(path.slice(0, line.index))) {
        node.properties.href = `./${href}`;
      }
    });
  };
}
