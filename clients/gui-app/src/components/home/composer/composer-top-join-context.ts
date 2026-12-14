import { createContext } from "react";

/**
 * What stands on the box's top edge: the chat dock's frame, which is as wide
 * as the box (both top corners square under it); the dock's pill alone, a tab
 * on its top-right corner (that corner square); or nothing (`null`), which is
 * every composer outside a chat's lower surfaces.
 */
export type ComposerTopJoin = "frame" | "tab" | null;

export const ComposerTopJoinContext = createContext<ComposerTopJoin>(null);
