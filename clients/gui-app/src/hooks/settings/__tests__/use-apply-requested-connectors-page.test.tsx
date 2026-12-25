import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import { useApplyRequestedConnectorsPage } from "@/hooks/settings/use-apply-requested-connectors-page";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import {
  requestConnectorsPage,
  useConnectorsPageStore,
} from "@/stores/settings/connectors-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

type EnvironmentListRead =
  | {
      readonly data: { readonly environments: readonly SettingsEnvironment[] };
      readonly isPending: false;
      readonly isError: false;
    }
  | {
      readonly data: undefined;
      readonly isPending: true;
      readonly isError: false;
    }
  | {
      readonly data: undefined;
      readonly isPending: false;
      readonly isError: true;
    };

const { READY_LIST, PENDING_LIST, FAILED_LIST, reads } = vi.hoisted(() => {
  const personal: SettingsEnvironment = {
    environmentId: "env-me",
    ownerKind: "user",
    ownerId: "user-me",
    roomId: "room-me",
    label: "Personal",
    effectiveRole: "owner",
    kind: "personal",
    hostCount: 1,
    providerHandle: null,
  };
  const team: SettingsEnvironment = {
    environmentId: "env-team",
    ownerKind: "organization",
    ownerId: "team-acme",
    roomId: "room-team",
    label: "Acme",
    effectiveRole: "admin",
    kind: "team",
    hostCount: 1,
    providerHandle: "acme",
  };
  const ready: EnvironmentListRead = {
    data: { environments: [personal, team] },
    isPending: false,
    isError: false,
  };
  const pending: EnvironmentListRead = {
    data: undefined,
    isPending: true,
    isError: false,
  };
  const failed: EnvironmentListRead = {
    data: undefined,
    isPending: false,
    isError: true,
  };
  const state: { list: EnvironmentListRead } = { list: ready };
  return {
    READY_LIST: ready,
    PENDING_LIST: pending,
    FAILED_LIST: failed,
    reads: state,
  };
});

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: (enabled: boolean) =>
    enabled ? reads.list : PENDING_LIST,
}));

afterEach(() => {
  cleanup();
  reads.list = READY_LIST;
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

  it("waits until environment.list settles before choosing", () => {
    reads.list = PENDING_LIST;
    const view = renderHook(() => useApplyRequestedConnectorsPage());

    act(() => {
      requestConnectorsPage({ environmentId: "env-me", catalogueId: "sentry" });
    });

    expect(useConnectorsPageStore.getState().requested).not.toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();

    reads.list = READY_LIST;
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
    reads.list = PENDING_LIST;
    const view = renderHook(() => useApplyRequestedConnectorsPage());
    const chosen = { kind: "team" as const, environmentId: "env-chosen" };

    act(() => {
      requestConnectorsPage({ environmentId: "env-me", catalogueId: "sentry" });
    });
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(chosen);
    });

    reads.list = READY_LIST;
    view.rerender();

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(chosen);
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
    expect(useConnectorsPageStore.getState().requested).toBeNull();
  });

  it.each([
    {
      why: "environment.list errors",
      list: FAILED_LIST,
      environmentId: "env-me",
    },
    {
      why: "the requested environment is not in environment.list",
      list: READY_LIST,
      environmentId: "env-left",
    },
  ])(
    "clears the request without changing the pick or revealing when $why",
    ({ list, environmentId }) => {
      reads.list = list;
      const existing = { kind: "team" as const, environmentId: "env-team" };
      useSettingsEnvironmentPickStore.getState().setPick(existing);
      renderHook(() => useApplyRequestedConnectorsPage());

      act(() => {
        requestConnectorsPage({ environmentId, catalogueId: "sentry" });
      });

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(existing);
      expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
      expect(useConnectorsPageStore.getState().requested).toBeNull();
    },
  );
});
