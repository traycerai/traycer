/**
 * Safe XML parsing and OOXML relationship helpers for `.pptx` parts.
 *
 * Rejects any XML part containing `<!DOCTYPE` or `<!ENTITY` before invoking
 * `DOMParser` (OOXML never uses DTDs, so this eliminates entity expansion),
 * unwraps `mc:AlternateContent` to its `Fallback` branch, and keeps external
 * relationships (`TargetMode="External"`) strictly separated from archive
 * asset paths so the renderer never fetches remote media.
 */
import { resolveArchiveTarget } from "./pptx-zip";

const DOCTYPE_OR_ENTITY_RE = /<!(?:DOCTYPE|ENTITY)\b/i;

const REL_NS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export interface OoxmlRelationship {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly external: boolean;
}

export type RelationshipMap = ReadonlyMap<string, OoxmlRelationship>;

export function parseOoxmlXml(xmlText: string): Document {
  if (DOCTYPE_OR_ENTITY_RE.test(xmlText)) {
    throw new Error("OOXML part contains disallowed DTD declaration");
  }
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  if (
    doc.documentElement.localName === "parsererror" ||
    doc.getElementsByTagName("parsererror").length > 0
  ) {
    throw new Error("Malformed XML in presentation part");
  }
  return doc;
}

/**
 * Direct child elements of `parent`, transparently replacing any
 * `mc:AlternateContent` node with the element children of its `mc:Fallback`
 * branch (or `mc:Choice` only when no `mc:Fallback` exists).
 */
export function childElements(parent: Element): readonly Element[] {
  const result: Element[] = [];
  for (
    let node = parent.firstElementChild;
    node !== null;
    node = node.nextElementSibling
  ) {
    if (node.localName === "AlternateContent") {
      const fallback = directChild(node, "Fallback");
      const branch = fallback ?? directChild(node, "Choice");
      if (branch !== null) {
        result.push(...childElements(branch));
      }
      continue;
    }
    result.push(node);
  }
  return result;
}

function directChild(parent: Element, localName: string): Element | null {
  for (
    let node = parent.firstElementChild;
    node !== null;
    node = node.nextElementSibling
  ) {
    if (node.localName === localName) return node;
  }
  return null;
}

export function firstChild(parent: Element, localName: string): Element | null {
  for (const child of childElements(parent)) {
    if (child.localName === localName) return child;
  }
  return null;
}

export function childrenByName(
  parent: Element,
  localName: string,
): readonly Element[] {
  return childElements(parent).filter((child) => child.localName === localName);
}

export function attr(element: Element, name: string): string | null {
  return element.getAttribute(name);
}

/** Reads an attribute in the OOXML relationships namespace (`r:id`, `r:embed`, `r:link`). */
export function relAttr(element: Element, localName: string): string | null {
  const namespaced = element.getAttributeNS(REL_NS, localName);
  if (namespaced !== null) return namespaced;
  return element.getAttribute(`r:${localName}`);
}

export function intAttr(element: Element, name: string): number | null {
  const raw = element.getAttribute(name);
  if (raw === null) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function boolAttr(element: Element, name: string): boolean | null {
  const raw = element.getAttribute(name);
  if (raw === null) return null;
  if (raw === "1" || raw === "true") return true;
  if (raw === "0" || raw === "false") return false;
  return null;
}

/** Returns the `.rels` path corresponding to an OOXML part path (e.g. `ppt/slides/slide1.xml` -> `ppt/slides/_rels/slide1.xml.rels`). */
export function relsPathForPart(partPath: string): string {
  const slash = partPath.lastIndexOf("/");
  if (slash === -1) return `_rels/${partPath}.rels`;
  const dir = partPath.slice(0, slash);
  const file = partPath.slice(slash + 1);
  return `${dir}/_rels/${file}.rels`;
}

export function parseRelationships(xmlText: string | null): RelationshipMap {
  const map = new Map<string, OoxmlRelationship>();
  if (xmlText === null) return map;
  const doc = parseOoxmlXml(xmlText);
  for (const element of childrenByName(doc.documentElement, "Relationship")) {
    const id = attr(element, "Id");
    const target = attr(element, "Target");
    if (id === null || target === null) continue;
    const type = attr(element, "Type") ?? "";
    const targetMode = attr(element, "TargetMode");
    const external =
      targetMode !== null && targetMode.toLowerCase() === "external";
    map.set(id, { id, type, target, external });
  }
  return map;
}

/**
 * Resolves an internal relationship target to a normalized archive path.
 * Returns `null` for `TargetMode="External"` relationships so external URLs
 * can never be mistaken for embedded assets.
 */
export function resolveInternalRel(
  rels: RelationshipMap,
  relId: string | null,
  basePartPath: string,
): string | null {
  if (relId === null) return null;
  const rel = rels.get(relId);
  if (rel === undefined || rel.external) return null;
  return resolveArchiveTarget(basePartPath, rel.target);
}

/**
 * Validates an external hyperlink target: only `http:`, `https:`, and `mailto:`
 * URLs are allowed to become clickable anchors.
 */
export function sanitizeExternalLinkUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "mailto:"
    ) {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}
