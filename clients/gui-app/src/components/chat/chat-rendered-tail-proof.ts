import type { ActivityItem } from "@/components/courier/outside-activity";
import type { LegendListState } from "@legendapp/list/react";
import { inHiddenChatRecord } from "@/components/epic-canvas/surface-host/hosted-tile-dom";

type RenderedTailState = Pick<
  LegendListState,
  "data" | "indexByKey" | "keyAtIndex" | "elementAtIndex" | "sizeAtIndex"
>;
interface RenderedTailList {
  readonly getScrollableNode: () => HTMLElement | null;
  readonly getState: () => RenderedTailState;
}

const renderedRowStamps = new WeakMap<object, string>();
let nextRenderedRowStamp = 0;

/** Names the particular body drawn, even when a later body has the same key and height. */
export function renderedRowStamp(body: object): string {
  const existing = renderedRowStamps.get(body);
  if (existing !== undefined) return existing;
  const stamp = String(++nextRenderedRowStamp);
  renderedRowStamps.set(body, stamp);
  return stamp;
}

function renderedBoxMatches(
  element: HTMLElement,
  measured: number | undefined,
): boolean {
  const style = getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden") return false;
  const height = element.getBoundingClientRect().height;
  return (
    measured !== undefined && height > 0 && Math.abs(height - measured) <= 0.5
  );
}

function isPendingPlaceholder(row: { readonly kind: string }): boolean {
  return (
    row.kind === "placeholder" &&
    (!("unavailable" in row) || row.unavailable !== true)
  );
}

function renderedRowIsCurrent<
  T extends { readonly key: string; readonly kind: string },
>(
  state: RenderedTailState,
  node: HTMLElement,
  row: T,
  check: {
    readonly index: number;
    readonly isCurrent: (row: T, element: HTMLElement) => boolean;
  },
): boolean {
  const { index, isCurrent } = check;
  if (
    isPendingPlaceholder(row) ||
    state.data[index] !== row ||
    state.keyAtIndex(index) !== row.key
  )
    return false;
  const element: unknown = state.elementAtIndex(index);
  if (
    !(element instanceof HTMLElement) ||
    !element.isConnected ||
    !node.contains(element)
  )
    return false;
  if (!isCurrent(row, element)) return false;
  if (!renderedBoxMatches(element, state.sizeAtIndex(index))) return false;
  return renderedImagesHaveSize(element);
}

export function renderedImagesHaveSize(element: HTMLElement): boolean {
  // An unreserved loading placeholder also stands for an image before the
  // blob or sanitized SVG is ready to mount.
  for (const image of element.querySelectorAll(
    "img, [data-chat-image-unreserved]",
  )) {
    if (!(image instanceof HTMLImageElement)) return false;
    if (
      !image.complete &&
      (image.hasAttribute("data-chat-image-unreserved") ||
        image.width <= 0 ||
        image.height <= 0)
    )
      return false;
  }
  return true;
}

interface PositionalRow {
  readonly activity?: ActivityItem;
  readonly ordinal?: number | null;
}

type RenderedTailProof<T> =
  | ((row: T, element: HTMLElement) => boolean)
  | (IndexedSuffixCoverage & {
      readonly isCurrent: (row: T, element: HTMLElement) => boolean;
      readonly indexedRowCount: number | undefined;
      readonly onProven?: (() => void) | undefined;
    });

function firstRequiredOrdinal(
  rows: readonly PositionalRow[],
  start: number,
): number {
  const anchor = rows[start]?.ordinal;
  if (typeof anchor === "number") return anchor;
  // A locally placed item can sit between indexed rows. Begin after the last
  // ordinal preceding it so a missing indexed row cannot hide behind it.
  for (let index = start - 1; index >= 0; index -= 1) {
    const before = rows[index].ordinal;
    if (typeof before === "number") return before + 1;
  }
  const activity = rows[start]?.activity;
  if (!activity || activity.content.kind === "thread") return 0;
  // A slice may begin with a line or its cards. Conversations are ordered
  // by priority, so the first one need not contain the oldest source.
  let first: number | null = null;
  for (const group of activity.line.conversations) {
    for (const { row } of group.parts) {
      if (row.ordinal !== null && (first === null || row.ordinal < first))
        first = row.ordinal;
    }
  }
  return first ?? 0;
}

function gapIsOmitted(
  fromOrdinal: number,
  toOrdinal: number,
  coverage: IndexedSuffixCoverage,
): boolean {
  for (let ordinal = fromOrdinal; ordinal < toOrdinal; ordinal += 1) {
    if (
      !coverage.omittedOrdinals?.has(ordinal) &&
      coverage.isIndexedGapOmitted?.(ordinal) !== true
    )
      return false;
  }
  return true;
}

interface IndexedSuffixCoverage {
  readonly omittedOrdinals?: ReadonlySet<number> | undefined;
  readonly isIndexedGapOmitted?: ((ordinal: number) => boolean) | undefined;
}

function accountsForIndexedSuffix(
  rows: readonly PositionalRow[],
  start: number,
  rowCount: number,
  coverage: IndexedSuffixCoverage,
): boolean {
  let next = firstRequiredOrdinal(rows, start);
  for (let index = start; index < rows.length; index += 1) {
    const ordinal = rows[index].ordinal;
    if (typeof ordinal !== "number" || ordinal < next) continue;
    if (!gapIsOmitted(next, ordinal, coverage)) return false;
    next = ordinal + 1;
  }
  return next <= rowCount && gapIsOmitted(next, rowCount, coverage);
}

/** Check only mounted rows between the held reader and the actual list tail. */
export function renderedTailIsCurrent<
  T extends PositionalRow & { readonly key: string; readonly kind: string },
>(
  list: RenderedTailList,
  rows: readonly T[],
  anchorKey: string,
  proof: RenderedTailProof<T>,
): boolean {
  const node = list.getScrollableNode();
  // The rows of a hidden chat that rests compute as visible.
  if (!node || !node.isConnected || inHiddenChatRecord(node)) return false;
  const state = list.getState();
  const start = state.indexByKey(anchorKey);
  if (start === undefined || start < 0 || rows.length !== state.data.length)
    return false;
  if (
    typeof proof !== "function" &&
    proof.indexedRowCount !== undefined &&
    !accountsForIndexedSuffix(rows, start, proof.indexedRowCount, proof)
  )
    return false;
  const isCurrent = typeof proof === "function" ? proof : proof.isCurrent;
  for (let index = start; index < rows.length; index += 1) {
    const row = rows[index];
    if (!renderedRowIsCurrent(state, node, row, { index, isCurrent }))
      return false;
  }
  if (start >= rows.length) return false;
  if (typeof proof !== "function") proof.onProven?.();
  return true;
}
