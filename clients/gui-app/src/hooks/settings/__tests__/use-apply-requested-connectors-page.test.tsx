import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useApplyRequestedConnectorsPage } from "@/hooks/settings/use-apply-requested-connectors-page";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import {
  requestConnectorsPage,
  useConnectorsPageStore,
} from "@/stores/settings/connectors-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

const reads = vi.hoisted(
  (): {
    personal: {
      readonly environmentId: string | null;
      readonly resolved: boolean;
    };
  } => ({
    personal: { environmentId: "env-me", resolved: true },
  }),
);
vi.mock("@/hooks/environment/use-addressed-environment", () => ({
  usePersonalEnvironment: () => reads.personal,
}));

afterEach(() => {
  cleanup();
  reads.personal = { environmentId: "env-me", resolved: true };
  useConnectorsPageStore.setState({ requested: null });
  useSettingsSearchStore.setState({ pendingReveal: null });
  useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
});

describe("useApplyRequestedConnectorsPage", () => {
  it.each([
    {
      where: "Personal",
      environmentId: "env-me",
      catalogueId: "sentry",
      pick: PERSONAL_PICK,
      anchor: "connector-sentry",
    },
    {
      where: "a team",
      environmentId: "env-team",
      catalogueId: "linear",
      pick: { kind: "team" as const, environmentId: "env-team" },
      anchor: "connector-linear",
    },
  ])(
    "moves the pick to $where, asks for $anchor and clears the request",
    ({ environmentId, catalogueId, pick, anchor }) => {
      renderHook(() => useApplyRequestedConnectorsPage());

      act(() => {
        requestConnectorsPage({ environmentId, catalogueId });
      });

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(pick);
      expect(useSettingsSearchStore.getState().pendingReveal).toMatchObject({
        section: "mcp-servers",
        anchor,
      });
      expect(useConnectorsPageStore.getState().requested).toBeNull();
    },
  );

  it("waits until Personal's environment id is known before choosing", () => {
    reads.personal = { environmentId: null, resolved: false };
    const view = renderHook(() => useApplyRequestedConnectorsPage());

    act(() => {
      requestConnectorsPage({ environmentId: "env-me", catalogueId: "sentry" });
    });

    expect(useConnectorsPageStore.getState().requested).not.toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();

    reads.personal = { environmentId: "env-me", resolved: true };
    view.rerender();

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(useSettingsSearchStore.getState().pendingReveal).toMatchObject({
      section: "mcp-servers",
      anchor: "connector-sentry",
    });
    expect(useConnectorsPageStore.getState().requested).toBeNull();
  });

  it("keeps a pick the person makes meanwhile and ends the request without revealing", () => {
    reads.personal = { environmentId: null, resolved: false };
    const view = renderHook(() => useApplyRequestedConnectorsPage());
    const chosen = { kind: "team" as const, environmentId: "env-chosen" };

    act(() => {
      requestConnectorsPage({ environmentId: "env-me", catalogueId: "sentry" });
    });
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(chosen);
    });

    reads.personal = { environmentId: "env-me", resolved: true };
    view.rerender();

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(chosen);
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
    expect(useConnectorsPageStore.getState().requested).toBeNull();
  });
});
