import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ListedSecretRemoval } from "@traycer-clients/shared/environment/configuration-secrets";
import { pendingRemovalSummary } from "@/components/settings/details/secret-details-status";
import { SecretRemovalStatus } from "@/components/settings/secrets/secret-removal-status";

const AT = Date.UTC(2026, 9, 20, 9, 30);

afterEach(() => {
  cleanup();
});

function waitingOn(name: string): ListedSecretRemoval["targets"][number] {
  return {
    target: "host",
    hostId: `id-${name}`,
    hostName: name,
    state: "requested",
    at: AT,
    failedAt: null,
  };
}

function removal(
  targets: ListedSecretRemoval["targets"],
  targetCounts: ListedSecretRemoval["targetCounts"],
): ListedSecretRemoval {
  return {
    outcome: "cleanup_requested",
    revokedAt: AT,
    destroyedAt: null,
    targets,
    targetCounts,
  };
}

const CASES = [
  {
    from: "an older server's targets, two waited on",
    removal: removal([waitingOn("dev-box"), waitingOn("laptop")], undefined),
    summary: "waiting for 2 hosts",
    row: "waiting for 2 hosts to delete their copies",
  },
  {
    from: "counts that name none of the hosts",
    removal: removal([], { requested: 3, confirmed: 1 }),
    summary: "waiting for 3 hosts",
    row: "waiting for 3 hosts to delete their copies",
  },
  {
    from: "counts with the one waiting host among the targets",
    removal: removal([waitingOn("dev-box")], { requested: 1, confirmed: 4 }),
    summary: "waiting for dev-box",
    row: "waiting for dev-box to delete its copy",
  },
  {
    from: "counts whose one waiting host isn't among the targets",
    removal: removal([], { requested: 1, confirmed: 0 }),
    summary: "waiting for a host",
    row: "waiting for your host to delete its copy",
  },
];

describe("a removal under way", () => {
  it.each(CASES)("is counted from $from", (entry) => {
    expect(pendingRemovalSummary(entry.removal, [])).toBe(
      `Cleanup requested · ${entry.summary}`,
    );

    render(
      <SecretRemovalStatus
        removal={entry.removal}
        hostName={(hostId) => hostId}
        pending={false}
        onRetry={() => undefined}
      />,
    );
    expect(screen.getByTestId("secret-removal-status").textContent).toContain(
      `Removing · no longer usable · ${entry.row}`,
    );
  });
});
