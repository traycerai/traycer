import { findNodeAtLocation, parseTree, type Node } from "jsonc-parser";

/** Recover complete properties from a damaged object, including nested siblings. */
export function recoverJsonProperties(
  text: string,
  path: readonly string[],
): Record<string, unknown> {
  const root = parseTree(text);
  if (root === undefined) return {};
  const node = findNodeAtLocation(root, [...path]);
  return node?.type === "object" ? readObject(text, node) : {};
}

function readObject(text: string, node: Node): Record<string, unknown> {
  const properties = new Map<string, unknown>();
  for (const property of node.children ?? []) {
    const [keyNode, valueNode] = property.children ?? [];
    if (keyNode === undefined || valueNode === undefined) continue;
    const key = readNode(text, keyNode);
    if (typeof key !== "string") continue;
    const value = readNode(text, valueNode);
    if (value !== undefined) properties.set(key, value);
  }
  return Object.fromEntries(properties);
}

function readNode(text: string, node: Node): unknown {
  try {
    return JSON.parse(text.slice(node.offset, node.offset + node.length));
  } catch {
    return node.type === "object" ? readObject(text, node) : undefined;
  }
}
