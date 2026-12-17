import { createContext } from "react";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";

/** The substituted banner observes the copy's existing, qualified head read. */
export const PublishedCloneListingContext = createContext<
  ((listing: CloudChatSummary | null) => void) | null
>(null);
