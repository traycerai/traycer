import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import {
  formatEnvironmentReachLine,
  useEnvironmentReachLine,
} from "@/components/settings/environment/environment-reach-line";
import type { HostsRunningConfiguration } from "@/components/settings/environment/hosts-running-configuration-model";

const membershipState = vi.hoisted(() =>
  vi.fn<() => HostsRunningConfiguration["state"]>(),
);

vi.mock("@/components/settings/environment/team-pick-label", () => ({
  useConfigurationName: () => "Acme Eng",
}));
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningConfiguration: () => ({
      state: membershipState(),
      hosts: [],
      thisComputerUnread: false,
    }),
  }),
);

afterEach(() => {
  cleanup();
  membershipState.mockReset();
});

it("waits for an answered membership before claiming an empty team", () => {
  membershipState.mockReturnValue("loading");
  const { result, rerender } = renderHook(
    () =>
      useEnvironmentReachLine({ localHostName: null, usedOnHostName: null }),
    {
      wrapper: ({ children }) => (
        <ConfigurationSourceContext.Provider
          value={{
            kind: "pool",
            configuration: "team",
            environmentId: "env-acme",
            roomId: "room-acme",
            providerHandle: null,
            effectiveRole: "viewer",
          }}
        >
          {children}
        </ConfigurationSourceContext.Provider>
      ),
    },
  );
  expect(result.current).toBe("in Acme Eng · View only");
  membershipState.mockReturnValue("failed");
  rerender();
  expect(result.current).toBe("in Acme Eng · View only");
  membershipState.mockReturnValue("ready");
  rerender();
  expect(result.current).toBe("in Acme Eng · no hosts yet · View only");
});

const LINUX_BOX = { name: "Linux box", kind: "personal" } as const;
const SANDBOX = { name: "build", kind: "sandbox" } as const;
const OUTSIDE = "Ada's MacBook";

it.each([
  { hosts: null, usedOnHostName: null, line: "in Personal" },
  { hosts: [], usedOnHostName: null, line: "in Personal · no hosts yet" },
  {
    hosts: [LINUX_BOX, SANDBOX],
    usedOnHostName: null,
    line: "in Personal · Linux box and 1 sandbox",
  },
  {
    hosts: [SANDBOX, SANDBOX],
    usedOnHostName: null,
    line: "in Personal · 2 hosts",
  },
  {
    hosts: null,
    usedOnHostName: OUTSIDE,
    line: "in Personal · used on Ada's MacBook",
  },
  {
    hosts: [],
    usedOnHostName: OUTSIDE,
    line: "in Personal · used on Ada's MacBook",
  },
  {
    hosts: [LINUX_BOX],
    usedOnHostName: OUTSIDE,
    line: "in Personal · Linux box · also used on Ada's MacBook",
  },
])("reads $line", ({ hosts, usedOnHostName, line }) => {
  expect(
    formatEnvironmentReachLine({
      localHostName: null,
      usedOnHostName,
      environmentName: "Personal",
      hosts,
      canEdit: true,
    }),
  ).toBe(line);
});
