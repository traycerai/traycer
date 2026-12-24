import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  personalRemoteEntry,
  personalSandboxEntry,
  teamSandboxEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";

const windowHost = vi.hoisted((): { entry: HostDirectoryEntry | null } => ({
  entry: null,
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const client = { getActiveHost: () => windowHost.entry };
  return {
    ...(await importOriginal<typeof import("@/lib/host")>()),
    useHostClient: () => client,
  };
});

vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({ data: { hosts: [] } }),
}));

import { useWindowHostOwnership } from "@/hooks/environment/use-window-host-is-team-computer";

describe("useWindowHostOwnership on a remote window host", () => {
  it.each([
    ["a team's sandbox", teamSandboxEntry, "team"],
    ["a personal sandbox", personalSandboxEntry, "not-team"],
    ["a personal computer", personalRemoteEntry, "not-team"],
  ])("answers for %s", (_label, entry, ownership) => {
    windowHost.entry = entry;

    const { result } = renderHook(() => useWindowHostOwnership());

    expect(result.current).toBe(ownership);
  });
});
