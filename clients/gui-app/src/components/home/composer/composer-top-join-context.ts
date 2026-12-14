import { createContext } from "react";

/**
 * What stands on the box's top edge: the chat dock's frame, which is as wide
 * as the box (both top corners square under it), or nothing (`null`), which
 * is every composer outside a chat's lower surfaces and one under a notice or
 * a card.
 */
export type ComposerTopJoin = "frame" | null;

export const ComposerTopJoinContext = createContext<ComposerTopJoin>(null);
