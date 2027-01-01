import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAwayComputerNotice } from "@/hooks/composer/use-away-computer-notice";
import type { ComposerPlacement } from "@/hooks/host/use-composer-placement";
import { fleetHost } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { setWebApp } from "@/lib/mobile-app";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

vi.mock("@/hooks/host/use-open-connect-computer", () => ({
  useOpenConnectComputer: () => () => undefined,
}));
vi.mock("@/lib/bots-in-tasks/older-computer", () => ({
  useOlderTraycerHostIds: () => new Set<string>(),
}));

const TARGET: ComposerPlacement["target"] = {
  resolvedHostId: null,
  client: null,
  hostLabel: "No host",
  isPinned: false,
  namedHostDead: false,
};
const PLACEMENT: ComposerPlacement = {
  pin: {
    selection: null,
    honoredSelection: null,
    setSelection: () => undefined,
    resolvedHostId: null,
    readResolvedHostId: () => null,
    followingHostId: null,
    isPinned: false,
    latchOnFirstUse: () => undefined,
    computerNeeded: false,
  },
  target: TARGET,
  submitTarget: TARGET,
  hostLabelFor: () => "No host",
  followsEffective: true,
};

afterEach(() => {
  useSelectionAuthorityStore.getState().reset();
  setWebApp(false);
});

describe("useAwayComputerNotice", () => {
  it.each([
    { shell: "outside the website", web: false, redraws: false },
    { shell: "on the website", web: true, redraws: true },
  ])(
    "redraws the box for a change of computers $shell: $redraws",
    ({ web, redraws }) => {
      setWebApp(web);
      const computers = mountTestSelectionAuthority({ hosts: [] });
      let renders = 0;
      renderHook(() => {
        renders += 1;
        return useAwayComputerNotice(
          { shown: null, dismiss: null, anotherSpeaks: false },
          PLACEMENT,
          { id: null, namedHostId: null },
          [],
        );
      });
      const before = renders;

      act(() => {
        computers.publishFleet([fleetHost("host-1", "remote")], null);
      });

      expect(renders > before).toBe(redraws);
    },
  );
});
