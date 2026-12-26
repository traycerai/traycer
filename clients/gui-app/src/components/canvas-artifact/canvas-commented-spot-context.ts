import { createContext } from "react";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";

/** What the comment being written on a canvas is about. */
export type CanvasCommentedSpot = Pick<
  AnchoredCommentDraft,
  "anchor" | "selection"
>;

/**
 * The spot of the open comment where its box stands under the canvas and takes
 * height from it, as on a phone: the canvas then keeps that spot in view.
 */
export const CanvasCommentedSpotContext =
  createContext<CanvasCommentedSpot | null>(null);
