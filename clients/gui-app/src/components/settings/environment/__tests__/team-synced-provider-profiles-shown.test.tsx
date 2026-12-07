import "../../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import {
  TeamProviderRecordsContext,
  type TeamProviderRecords,
} from "@/components/settings/environment/team-provider-records";
import { TeamSyncedProviderProfiles } from "@/components/settings/environment/team-synced-provider-profiles";
import { personalPoolSource } from "@/components/settings/environment/__tests__/team-configuration-test-support";

vi.mock("@/hooks/environment/team/use-team-viewing-host", () => ({
  useTeamViewingHost: () => ({ viewingHost: null }),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => ({}),
}));

/**
 * Settings → Providers on cloud-backed Personal lists the environment's accounts in the cloud's
 * order and, with nothing picked, shows one. An account that arrives ahead of it never takes the
 * page, and with it the Use switch, Manage and Sign in, from under the person.
 */

function account(profileId: string, label: string): ProviderProfile {
  return {
    profileId,
    kind: "managed",
    label,
    accentColor: null,
    enabled: true,
    authType: "oauth",
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
    personNotice: null,
    otherNames: [],
    aliases: [],
  };
}

const COMPANY = account("7e7f75f1-8360-43ac-80e3-37369fb74b15", "Company");
const PRANSHU = account("89b17a8a-58b7-4554-9dfc-d14a997ac7b6", "Pranshu");
const ARRIVAL = account("04d1acb2-97d2-442f-9ef6-260f1ddbe0f1", "Arrival");

function recordsOf(profiles: readonly ProviderProfile[]): TeamProviderRecords {
  return {
    providers: [{ providerId: "codex", profiles }],
    removedProfiles: [],
    entryHash: "records",
    answers: 1,
    failures: 0,
    readPending: false,
    readFetching: false,
    readFailed: false,
    reread: () => Promise.resolve(null),
    current: () => null,
    ask: () =>
      Promise.resolve({ entryHash: "records", answers: 1, failures: 0 }),
  };
}

function page(records: TeamProviderRecords): ReactNode {
  return (
    <ConfigurationSourceContext.Provider value={personalPoolSource()}>
      <TeamProviderRecordsContext.Provider value={records}>
        <TeamSyncedProviderProfiles
          providerId="codex"
          fallback={null}
          signInRequest={null}
          onSignInHandled={() => undefined}
          onOutcome={() => undefined}
        />
      </TeamProviderRecordsContext.Provider>
    </ConfigurationSourceContext.Provider>
  );
}

function shownAccount(): string | null {
  return screen
    .getByRole("button", { name: /^Codex profile: / })
    .getAttribute("aria-label");
}

afterEach(() => {
  cleanup();
});

describe("Settings' Personal profile picker", () => {
  it("keeps the account it first showed when an account arrives ahead of it", () => {
    const queryClient = new QueryClient();
    const view = render(
      <QueryClientProvider client={queryClient}>
        {page(recordsOf([COMPANY, PRANSHU]))}
      </QueryClientProvider>,
    );
    expect(shownAccount()).toBe("Codex profile: Company");

    view.rerender(
      <QueryClientProvider client={queryClient}>
        {page(recordsOf([ARRIVAL, COMPANY, PRANSHU]))}
      </QueryClientProvider>,
    );

    expect(shownAccount()).toBe("Codex profile: Company");
  });

  it("shows the first account once the one it showed is gone", () => {
    const queryClient = new QueryClient();
    const view = render(
      <QueryClientProvider client={queryClient}>
        {page(recordsOf([COMPANY, PRANSHU]))}
      </QueryClientProvider>,
    );

    view.rerender(
      <QueryClientProvider client={queryClient}>
        {page(recordsOf([ARRIVAL, PRANSHU]))}
      </QueryClientProvider>,
    );

    expect(shownAccount()).toBe("Codex profile: Arrival");
  });
});
