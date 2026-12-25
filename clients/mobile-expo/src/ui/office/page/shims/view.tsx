import type { ReactNode } from "react";
import type { TileFindAdapter } from "@/stores/tile-find";
import { useEffect } from "react";
import { useValue, visible } from "../../../tools/page/host";
import { find } from "../find";

export const useTabBodySelected = () => useValue(visible);

export function useRegisterTileFindAdapter(adapter: TileFindAdapter) {
  useEffect(() => find.attach(adapter), [adapter]);
}

/** A finger does not hover. */
export const AgentHoverTooltip = ({ trigger }: { trigger: ReactNode }) =>
  trigger;
export const TooltipWrapper = ({ children }: { children: ReactNode }) =>
  children;
