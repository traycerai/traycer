import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import * as Y from "yjs";
import { replaceEqualDeep } from "@tanstack/react-query";
import {
  bodyChildIdentity,
  type BodyBlockTargets,
} from "@/lib/editor/place-uncovered-body-changes";
import type { SequentialRendererCut } from "./renderer-body-cut";

function paragraphWithText(element: Y.XmlElement | Y.XmlText | Y.XmlHook) {
  if (
    !(element instanceof Y.XmlElement) ||
    element.nodeName !== "paragraph" ||
    element.length !== 1
  )
    return null;
  const text = element.get(0);
  if (
    !(text instanceof Y.XmlText) ||
    Y.getTypeChildren(text).some(
      (item) => !item.deleted && !(item.content instanceof Y.ContentString),
    )
  )
    return null;
  return { element, text };
}

function insertion(update: Uint8Array) {
  const { structs, ds } = Y.decodeUpdate(update);
  const item = structs[0];
  if (
    structs.length !== 1 ||
    ds.clients.size !== 0 ||
    !(item instanceof Y.Item) ||
    !(item.content instanceof Y.ContentString) ||
    item.origin === null ||
    item.rightOrigin !== null
  )
    return null;
  return { origin: item.origin, last: item.lastId, text: item.content.str };
}

/** The text the leading cuts append, up to the first cut that is not an append at the end. */
function appendSequence(
  text: Y.XmlText,
  sources: readonly SequentialRendererCut[],
) {
  let anchor = Y.createRelativePositionFromTypeIndex(
    text,
    text.length,
    -1,
  ).item;
  const suffixes: string[] = [];
  for (const source of sources) {
    const add = insertion(source.rawUpdate);
    if (
      !anchor ||
      !add ||
      anchor.client !== add.origin.client ||
      anchor.clock !== add.origin.clock
    )
      break;
    suffixes.push(add.text);
    anchor = add.last;
  }
  return suffixes.length === 0 ? null : suffixes;
}

/** An existing write maps the paragraph. Consecutive insertions referencing its
 * last character then map to the same destination cursor without re-aligning it. */
export function translatedTextRun(
  artifactId: string,
  destination: Y.Doc,
  blocks: BodyBlockTargets,
  sources: readonly SequentialRendererCut[],
) {
  const base = new Y.Doc();
  try {
    Y.applyUpdate(base, sources[0].baseUpdate);
    const root = artifactBodyFragmentName(artifactId);
    if (base.share.size !== 1 || !base.share.has(root)) return null;
    const targets = destination.getXmlFragment(root).toArray();
    for (const element of base.getXmlFragment(root).toArray()) {
      const from = paragraphWithText(element);
      if (from === null) continue;
      const id = bodyChildIdentity(from.element);
      const mapped = blocks.get(id);
      if (mapped?.kind !== "write") continue;
      const other = targets.find(
        (child) =>
          child instanceof Y.XmlElement &&
          bodyChildIdentity(child) === mapped.id,
      );
      const into = other && paragraphWithText(other);
      if (!into || from.text.toJSON() !== into.text.toJSON()) continue;
      const attributes = from.element.getAttributes();
      if (
        replaceEqualDeep(attributes, into.element.getAttributes()) !==
        attributes
      )
        continue;
      const suffixes = appendSequence(from.text, sources);
      if (suffixes !== null)
        return { text: into.text, suffixes, blocks: new Map([[id, mapped]]) };
    }
    return null;
  } finally {
    base.destroy();
  }
}
