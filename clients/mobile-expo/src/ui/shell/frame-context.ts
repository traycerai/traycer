import { createContext, type Dispatch, use } from "react";
import type { ComputerClient } from "../../client";
import type { Frame, FrameAction } from "./frame";

/** Why the app has no computer to work through. */
export interface Trouble {
  kind:
    | "no-computer"
    | "unreachable"
    | "offline"
    | "app-too-old"
    | "host-too-old"
    | "refused";
  reason: string | null;
}

export interface FrameState {
  frame: Frame;
  dispatch: Dispatch<FrameAction>;
  /** Null until the first computer answers. */
  computer: ComputerClient | null;
  hostId: string | null;
  /** Why no computer answers. `computer` can be Traycer cloud meanwhile. */
  trouble: Trouble | null;
  retry: () => void;
  userId: string | null;
  sample: boolean;
}
export const FrameContext = createContext<FrameState | null>(null);
export function useFrame(): FrameState {
  const value = use(FrameContext);
  if (!value) throw new Error("useFrame needs the frame around it.");
  return value;
}
