import { createContext, type ReactNode } from "react";
import type { BrowserReopenTabHereOutcome } from "@/lib/browser-view/sessions/browser-sessions-coordinator";

export const BrowserNativeHandoffContext = createContext<
  ((outcome: BrowserReopenTabHereOutcome) => void) | null
>(null);

export const BrowserCrashRetryPendingContext = createContext<
  ((pending: boolean) => void) | null
>(null);

export const BrowserNativeRecoveryContext = createContext<ReactNode>(null);
