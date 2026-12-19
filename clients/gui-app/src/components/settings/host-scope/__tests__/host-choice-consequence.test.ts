import { describe, expect, it } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  hostChoiceConsequence,
  hostChoiceOwner,
  hostChoiceWakeTermsKey,
} from "@/components/settings/host-scope/host-choice-consequence";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  sandboxHostEntryFixture,
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

function sandboxOption(input: {
  readonly state?: "awake" | "suspended" | "stopped" | "released";
  readonly frozen?: boolean;
  readonly summary?: SandboxSummary | null;
  readonly owner?: NonNullable<HostListItem["owner"]>;
  readonly entry?: HostDirectoryEntry | null;
}): HostScopeOption {
  const hostId = "sandbox-host";
  const state = input.state ?? "suspended";
  const summary =
    input.summary === undefined
      ? sandboxSummaryFixture({ hostId, state })
      : input.summary;
  const item = sandboxHostListItemFixture(hostId, state, input.frozen ?? false);
  return hostScopeOptionFixture({
    hostId,
    name: "Build box",
    connectable: false,
    kind: "sandbox",
    entry: input.entry ?? null,
    item: input.owner === undefined ? item : { ...item, owner: input.owner },
    sandbox: {
      state,
      registryState: state,
      frozen: input.frozen ?? false,
      summary,
      teamOwned: input.owner?.kind === "team",
      ownerKind: input.owner?.kind ?? "unknown",
    },
  });
}

describe("hostChoiceConsequence", () => {
  it("says view and staging do not wake, while a transfer or wake pays on selection", () => {
    const option = sandboxOption({
      owner: { kind: "team", id: "team-a", name: "Acme" },
      summary: sandboxSummaryFixture({
        hostId: "sandbox-host",
        state: "suspended",
        priceMcPerHour: {
          awakeMc: 120,
          suspendedMc: 4,
          stoppedMc: 2,
          offer: { startAwakeMc: 120, ceilingAwakeMc: 500 },
        },
      }),
    });

    expect(hostChoiceConsequence(option, "view")).toBe("View without waking");
    expect(hostChoiceConsequence(option, "stage")).toBe(
      "Selecting won’t wake it",
    );
    expect(hostChoiceConsequence(option, "transfer")).toBe(
      "Wakes on selection · $0.12–$0.50 an hour while awake · uses Acme's credits",
    );
    expect(hostChoiceConsequence(option, "wake")).toBe(
      "Wakes on selection · $0.12–$0.50 an hour while awake · uses Acme's credits",
    );
    expect(hostChoiceConsequence(option, "sweep")).toBe(
      "Wakes on switch · $0.12–$0.50 an hour while awake · uses Acme's credits",
    );
  });

  it("leaves frozen, awake and unavailable rows without a wake consequence", () => {
    const frozen = sandboxOption({ frozen: true });
    const awake = sandboxOption({ state: "awake" });
    const unavailable = hostScopeOptionFixture({
      hostId: "unavailable-host",
      connectable: false,
      kind: null,
      sandbox: null,
    });

    for (const mode of [
      "view",
      "stage",
      "transfer",
      "wake",
      "sweep",
    ] as const) {
      expect(hostChoiceConsequence(frozen, mode)).toBeNull();
      expect(hostChoiceConsequence(awake, mode)).toBeNull();
      expect(hostChoiceConsequence(unavailable, mode)).toBeNull();
    }
    expect(hostChoiceWakeTermsKey(frozen)).toBeNull();
    expect(hostChoiceWakeTermsKey(awake)).toBeNull();
    expect(hostChoiceWakeTermsKey(unavailable)).toBeNull();
  });

  it("shows an unpriced wake with unknown ownership, and treats an unpriced user automation as free", () => {
    const unknown = sandboxOption({
      summary: sandboxSummaryFixture({
        hostId: "sandbox-host",
        state: "stopped",
        priceMcPerHour: null,
        kind: "agent",
      }),
    });
    const automation = sandboxOption({
      summary: sandboxSummaryFixture({
        hostId: "sandbox-host",
        state: "suspended",
        kind: "automation",
        priceMcPerHour: null,
      }),
      owner: { kind: "user", id: "user-a" },
    });

    expect(hostChoiceConsequence(unknown, "wake")).toBe(
      "Wakes on selection · Billed by the hour while awake · Payer unknown",
    );
    expect(hostChoiceConsequence(automation, "transfer")).toBe(
      "Wakes on selection · No charge",
    );
  });

  it("names the person as payer of a priced personal automation", () => {
    const priced = sandboxOption({
      summary: sandboxSummaryFixture({
        hostId: "sandbox-host",
        state: "suspended",
        kind: "automation",
      }),
      owner: { kind: "user", id: "user-a" },
    });

    expect(hostChoiceConsequence(priced, "transfer")).toBe(
      "Wakes on selection · $0.12 an hour while awake · uses your credits",
    );
  });

  it("keeps staging unavailable without a summary", () => {
    const option = sandboxOption({ summary: null });

    expect(hostChoiceConsequence(option, "stage")).toBeNull();
    expect(hostChoiceConsequence(option, "view")).toBe("View without waking");
  });
});

describe("hostChoiceWakeTermsKey", () => {
  it("guards owner identity and raw price changes even when the displayed terms round the same", () => {
    const baseSummary = sandboxSummaryFixture({
      hostId: "sandbox-host",
      state: "suspended",
      priceMcPerHour: { awakeMc: 120, suspendedMc: 4, stoppedMc: 2 },
    });
    const firstOwner = sandboxOption({
      owner: { kind: "team", id: "team-a", name: "Acme" },
      summary: baseSummary,
    });
    const otherOwner = sandboxOption({
      owner: { kind: "team", id: "team-b", name: "Acme" },
      summary: baseSummary,
    });
    const otherRawPrice = sandboxOption({
      owner: { kind: "team", id: "team-a", name: "Acme" },
      summary: sandboxSummaryFixture({
        hostId: "sandbox-host",
        state: "suspended",
        priceMcPerHour: { awakeMc: 121, suspendedMc: 4, stoppedMc: 2 },
      }),
    });

    expect(hostChoiceConsequence(firstOwner, "wake")).toBe(
      hostChoiceConsequence(otherOwner, "wake"),
    );
    expect(hostChoiceConsequence(firstOwner, "wake")).toBe(
      hostChoiceConsequence(otherRawPrice, "wake"),
    );
    expect(hostChoiceWakeTermsKey(firstOwner)).not.toBe(
      hostChoiceWakeTermsKey(otherOwner),
    );
    expect(hostChoiceWakeTermsKey(firstOwner)).not.toBe(
      hostChoiceWakeTermsKey(otherRawPrice),
    );
  });

  it("includes offer bounds and leaves an unpriced sleeping row guarded", () => {
    const offered = sandboxOption({
      summary: sandboxSummaryFixture({
        hostId: "sandbox-host",
        state: "suspended",
        priceMcPerHour: {
          awakeMc: 120,
          suspendedMc: 4,
          stoppedMc: 2,
          offer: { startAwakeMc: 120, ceilingAwakeMc: 500 },
        },
      }),
    });
    const changedOffer = sandboxOption({
      summary: sandboxSummaryFixture({
        hostId: "sandbox-host",
        state: "suspended",
        priceMcPerHour: {
          awakeMc: 120,
          suspendedMc: 4,
          stoppedMc: 2,
          offer: { startAwakeMc: 120, ceilingAwakeMc: 501 },
        },
      }),
    });
    const unpriced = sandboxOption({
      summary: sandboxSummaryFixture({
        hostId: "sandbox-host",
        state: "suspended",
        priceMcPerHour: null,
      }),
    });

    expect(hostChoiceWakeTermsKey(offered)).not.toBe(
      hostChoiceWakeTermsKey(changedOffer),
    );
    expect(hostChoiceWakeTermsKey(unpriced)).not.toBeNull();
    expect(hostChoiceConsequence(unpriced, "wake")).toContain("Payer unknown");
  });
});

describe("hostChoiceOwner", () => {
  it("uses registry ownership first, then local or sandbox directory team facts without showing an ID as a name", () => {
    const hostId = "sandbox-host";
    const localDirectoryOwner: HostDirectoryEntry = {
      hostId,
      label: "Build box",
      kind: "local",
      websocketUrl: "ws://127.0.0.1:3000",
      version: null,
      transportDialability: "dialable",
      owner: { kind: "team", id: "team-private-id", name: "team-private-id" },
    };
    const registryOwned = sandboxOption({
      owner: { kind: "team", id: "team-registry", name: "Registry team" },
      entry: localDirectoryOwner,
    });
    const directoryOwned = sandboxOption({ entry: localDirectoryOwner });
    const remoteEntry = sandboxHostEntryFixture(hostId, "suspended", false);
    if (
      !isRemoteHostDirectoryEntry(remoteEntry) ||
      remoteEntry.sandbox === null
    ) {
      throw new Error(
        "Expected the sandbox fixture to produce a remote sandbox row",
      );
    }
    const remoteTeamEntry: RemoteHostDirectoryEntry = {
      ...remoteEntry,
      owner: null,
      sandbox: {
        ...remoteEntry.sandbox,
        ownerTeamId: "team-remote",
        ownerTeamName: "Remote team",
      },
    };
    const remoteSandboxOwned = sandboxOption({
      entry: remoteTeamEntry,
    });
    const personalComputer = hostScopeOptionFixture({
      hostId: "personal-computer",
      kind: "personal",
      sandbox: null,
    });

    expect(hostChoiceOwner(registryOwned)).toEqual({
      kind: "team",
      id: "team-registry",
      name: "Registry team",
    });
    expect(hostChoiceOwner(directoryOwned)).toEqual({
      kind: "team",
      id: "team-private-id",
      name: null,
    });
    expect(hostChoiceConsequence(directoryOwned, "wake")).toBe(
      "Wakes on selection · $0.12 an hour while awake · uses your team's credits",
    );
    expect(hostChoiceOwner(remoteSandboxOwned)).toEqual({
      kind: "team",
      id: "team-remote",
      name: "Remote team",
    });
    expect(hostChoiceOwner(personalComputer)).toEqual({
      kind: "user",
      id: null,
      name: null,
    });
  });
});
