import { createContext, use, useEffect, type RefObject } from "react";
import {
  takeChannelOpening,
  type ChannelOpening,
} from "../bot-settings-dialog-store";
import type { ChannelService } from "./channel-row";

/** Only the Channels list supplies this, after its permissions arrive. */
export const ChannelDestination = createContext<ChannelOpening | undefined>(
  undefined,
);

export function useChannelDestination(
  provider: ChannelService,
  installKey: string | null,
  opener: RefObject<HTMLElement | null>,
  ask: ((button: HTMLElement | null) => void) | undefined,
): void {
  const opening = use(ChannelDestination);
  useEffect(() => {
    if (opening?.provider !== provider || opening.installKey !== installKey)
      return;
    if (!opener.current || !takeChannelOpening(opening)) return;
    // Shared handles and Linear change a draft. Leave that choice to the person.
    opener.current.focus();
    ask?.(opener.current);
  }, [opening, provider, installKey, opener, ask]);
}
