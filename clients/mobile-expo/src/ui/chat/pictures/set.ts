import { createContext, use } from "react";
import type { ChatAttachment } from "../../../client";

const Pictures = createContext<readonly ChatAttachment[] | null>(null);
/** Pictures inside it open full screen as one set the person can swipe through. */
export const PictureSet = Pictures.Provider;

export function usePictureSet(): readonly ChatAttachment[] | null {
  return use(Pictures);
}
