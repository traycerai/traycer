import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EnvironmentItemStatus } from "@traycer/protocol/host/environment-schemas";
import { useAppliedProviderItemDetailsSubject } from "@/components/settings/details/use-provider-row-details-subject";
import {
  NO_NOTICES,
  PersonalPageContext,
  type PersonalPageContextValue,
} from "@/components/settings/personal/personal-page-context";
import {
  environmentStatusFixture,
  itemStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

const TEAM_PICK: EnvironmentPick = { kind: "team", environmentId: "env-a" };

function subjectOf(items: readonly EnvironmentItemStatus[], itemKey: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const value: PersonalPageContextValue = {
    section: "providers",
    pick: TEAM_PICK,
    state: {
      kind: "ready",
      status: environmentStatusFixture({ items: [...items] }),
    },
    hostName: "dev-box",
    hostId: "host-a",
    client: null,
    notices: NO_NOTICES,
  };
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <PersonalPageContext.Provider value={value}>
        {props.children}
      </PersonalPageContext.Provider>
    </QueryClientProvider>
  );
  return renderHook(
    () => useAppliedProviderItemDetailsSubject("env_override", itemKey),
    { wrapper },
  ).result.current;
}

describe("useAppliedProviderItemDetailsSubject", () => {
  beforeEach(() => {
    useSettingsEnvironmentPickStore.setState({ pick: TEAM_PICK });
  });

  afterEach(() => {
    cleanup();
    useSettingsEnvironmentPickStore.setState({ pick: null });
  });

  it("picks a concrete OS over any when both key forms are present and the losing row is first", () => {
    const items = [
      itemStatusFixture({
        kind: "env_override",
        key: "claude:ANTHROPIC_BASE_URL",
        os: "any",
        desiredRevision: 9,
      }),
      itemStatusFixture({
        kind: "env_override",
        key: "claude-code:ANTHROPIC_BASE_URL",
        os: "macos",
        desiredRevision: 1,
      }),
    ];

    expect(subjectOf(items, "claude:ANTHROPIC_BASE_URL")).toEqual({
      environmentId: "env-a",
      kind: "env_override",
      key: "claude-code:ANTHROPIC_BASE_URL",
    });
  });

  it("picks the higher desiredRevision at the same OS when the losing row is first", () => {
    const items = [
      itemStatusFixture({
        kind: "env_override",
        key: "claude:ANTHROPIC_BASE_URL",
        os: "any",
        desiredRevision: 2,
      }),
      itemStatusFixture({
        kind: "env_override",
        key: "claude-code:ANTHROPIC_BASE_URL",
        os: "any",
        desiredRevision: 7,
      }),
    ];

    expect(subjectOf(items, "claude:ANTHROPIC_BASE_URL")).toEqual({
      environmentId: "env-a",
      kind: "env_override",
      key: "claude-code:ANTHROPIC_BASE_URL",
    });
  });

  it("breaks an OS and desiredRevision tie in favor of the canonical claude: key when the legacy row is first", () => {
    const items = [
      itemStatusFixture({
        kind: "env_override",
        key: "claude-code:ANTHROPIC_BASE_URL",
        os: "any",
        desiredRevision: 5,
      }),
      itemStatusFixture({
        kind: "env_override",
        key: "claude:ANTHROPIC_BASE_URL",
        os: "any",
        desiredRevision: 5,
      }),
    ];

    expect(subjectOf(items, "claude-code:ANTHROPIC_BASE_URL")).toEqual({
      environmentId: "env-a",
      kind: "env_override",
      key: "claude:ANTHROPIC_BASE_URL",
    });
  });

  it("returns null when neither key form is recorded in status items", () => {
    const items = [
      itemStatusFixture({
        kind: "env_override",
        key: "claude:OTHER_VAR",
        os: "any",
        desiredRevision: 3,
      }),
    ];

    expect(subjectOf(items, "claude:ANTHROPIC_BASE_URL")).toBeNull();
  });
});
