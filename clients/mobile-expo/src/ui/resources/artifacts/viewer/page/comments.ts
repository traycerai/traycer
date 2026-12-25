import {
  commentAnchorForSelection,
  literalCommentSelection,
} from "@/lib/comments/frame-comment-anchor";
import type { ArtifactManifest } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type {
  CanvasElement,
  CanvasTextSelection,
} from "@/lib/sandbox/canvas-bridge";
import { HtmlSource } from "@traycer/html-source";
import { tell } from "./app";
import { readText } from "./files";

/**
 * Offers a comment on what was picked, and answers with the element it goes
 * on: a node the page's script made has no place in the file, so its nearest
 * parent that has one takes it.
 */
export async function pickForComment(
  bridge: SandboxBridgeHost,
  picked: {
    readonly artifactId: string;
    readonly manifest: ArtifactManifest;
    readonly page: string;
    readonly element: CanvasElement;
    readonly text: CanvasTextSelection | null;
  },
): Promise<CanvasElement | null> {
  const { artifactId, manifest, page } = picked;
  if (!Object.hasOwn(manifest.files, page)) return null;
  const file = manifest.files[page];
  const target = await literalCommentSelection(
    {
      artifactId,
      boardPath: page,
      page: null,
      servedSha256: file.sha256,
      element: picked.element,
      textRange: picked.text,
    },
    bridge,
  );
  if (target === null) return null;
  const { selection } = target;
  const { element } = selection;
  const inText = selection.textRange !== null;
  const locator =
    element.tid === null
      ? element.marker === null
        ? null
        : { marker: element.marker }
      : { tid: element.tid };
  const [described, source] = await Promise.all([
    inText && locator !== null ? bridge.describeElement(locator) : null,
    inText ? readText(file).then((text) => new HtmlSource(text)) : null,
  ]);
  const { anchor, quotedText } = commentAnchorForSelection(
    selection,
    described?.textSnapshot?.content ?? null,
    source,
  );
  if (anchor.kind !== "element" && anchor.kind !== "text") return null;
  if (anchor.elementId !== null)
    tell({
      type: "pick",
      anchor: { ...anchor, elementId: anchor.elementId },
      quote: quotedText,
    });
  else if (element.marker !== null)
    tell({
      type: "pick",
      anchor: {
        ...anchor,
        elementId: crypto.randomUUID(),
        insert: {
          boardPath: page,
          servedSha256: file.sha256,
          startTagOffset: element.marker,
          tagName: element.tagName,
        },
      },
      quote: quotedText,
    });
  else return null;
  return element;
}
