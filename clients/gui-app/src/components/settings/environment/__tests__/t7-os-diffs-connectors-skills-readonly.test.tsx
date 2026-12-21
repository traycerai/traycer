import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { UsedByHostsLabel } from "@/components/settings/environment/environment-host-controls";
import {
  EnvironmentHostsCompleteContext,
  type EnvironmentOverrideHost,
  type OsRow,
} from "@/components/settings/environment/environment-host-controls-model";
import { poolSource } from "./team-configuration-test-support";

function host(
  hostId: string,
  os: EnvironmentOverrideHost["os"],
): EnvironmentOverrideHost {
  return {
    hostId,
    name: hostId,
    shortId: hostId,
    duplicateName: false,
    displayName: hostId,
    kind: "computer",
    isThisComputer: false,
    os,
    statusLabel: "Online",
  };
}

function label(props: {
  readonly complete: boolean;
  readonly hosts: readonly EnvironmentOverrideHost[];
  readonly diffingHostIds: readonly string[] | null;
  readonly row: OsRow | null;
}): ReactNode {
  const source: ConfigurationSource = poolSource("editor");
  return (
    <ConfigurationSourceContext.Provider value={source}>
      <EnvironmentHostsCompleteContext.Provider value={props.complete}>
        <UsedByHostsLabel
          hosts={props.hosts}
          diffingHostIds={props.diffingHostIds}
          row={props.row}
          className={undefined}
        />
      </EnvironmentHostsCompleteContext.Provider>
    </ConfigurationSourceContext.Provider>
  );
}

describe("UsedByHostsLabel", () => {
  const hosts = [
    host("mac-a", "macos"),
    host("mac-b", "macos"),
    host("linux-a", "linux"),
    host("linux-b", "linux"),
  ];

  it("stays hidden until membership is complete, then describes all and both", () => {
    const view = render(
      label({ complete: false, hosts, diffingHostIds: [], row: null }),
    );
    expect(screen.queryByTestId("used-by-hosts-label")).toBeNull();

    view.rerender(
      label({
        complete: true,
        hosts: hosts.slice(0, 2),
        diffingHostIds: [],
        row: null,
      }),
    );
    expect(screen.getByText("Used by both hosts")).toBeTruthy();
    view.rerender(
      label({ complete: true, hosts, diffingHostIds: [], row: null }),
    );
    expect(screen.getByText("Used by all 4 hosts")).toBeTruthy();
  });

  it("counts a Linux row only among Linux hosts", () => {
    render(
      label({
        complete: true,
        hosts,
        diffingHostIds: ["linux-a", "mac-a"],
        row: { os: "linux", specificOses: new Set() },
      }),
    );
    expect(screen.getByText("Used by 1 of 2 hosts")).toBeTruthy();
  });

  it("skips hosts with their own OS row when counting an any row", () => {
    render(
      label({
        complete: true,
        hosts: [...hosts, host("unknown", null)],
        diffingHostIds: ["linux-a", "mac-a"],
        row: { os: "any", specificOses: new Set(["linux"]) },
      }),
    );
    expect(screen.getByText("Used by 2 of 3 hosts")).toBeTruthy();
  });
});
