import type { UsageOwnerScope } from "@traycer/protocol/host/usage-analytics/schemas";
import { create } from "zustand";
import type { UsageSummaryWindowDays } from "@/hooks/usage-analytics/use-usage-summary-query";

export interface UsageSandboxesNavigationRequest {
  /** Whose sandbox `sandboxId` is. The page shows the Environment picker's account. */
  readonly owner: UsageOwnerScope;
  readonly windowDays: UsageSummaryWindowDays;
  readonly sandboxId: string | null;
}

interface UsagePageRequestStore {
  readonly request: UsageSandboxesNavigationRequest | null;
}

export const useUsagePageRequestStore = create<UsagePageRequestStore>(() => ({
  request: null,
}));

/**
 * Hands Settings › Usage an initial Sandboxes-pane target (period and
 * optional selected sandbox) before opening the Usage settings section.
 * Stores a fresh copy each call so repeated requests carry distinct identity.
 */
export function requestUsageSandboxesPage(
  request: UsageSandboxesNavigationRequest,
): void {
  useUsagePageRequestStore.setState({ request: { ...request } });
}

export function clearUsagePageRequest(): void {
  useUsagePageRequestStore.setState({ request: null });
}
