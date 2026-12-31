import type { OpeningTarget } from "@/stores/chats/opening-stop";
import { createContext, type RefObject } from "react";
export const OpeningStopContext = createContext<{
  readonly confirm: (target: OpeningTarget) => void;
  readonly offerChildren: RefObject<((messageId: string) => boolean) | null>;
} | null>(null);
