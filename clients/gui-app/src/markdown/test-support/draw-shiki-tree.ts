import type { Root } from "hast";
import {
  shikiRunsToReact,
  shikiRunToReact,
  type ShikiReactRender,
} from "@/markdown/shiki-hast-to-react";

/** A whole Shiki tree drawn through the production path: one run, drawn alone. */
export function drawShikiTree(tree: Root): ShikiReactRender {
  const run = shikiRunToReact(tree);
  if (run === null) throw new Error("Shiki's tree is not a pre > code");
  return shikiRunsToReact([run]);
}
