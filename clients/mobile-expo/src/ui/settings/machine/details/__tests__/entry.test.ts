import type { EnvironmentHistoryResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DetailsSubject } from "@/lib/settings-details-entry";
import { createAccountReads, type AccountReads } from "../../../accountReads";
import { readEvidence, shareDiagnostics } from "../entry";

const shareText = vi.hoisted(() =>
  vi.fn(async (_file: { readonly name: string; readonly text: string }) => {}),
);
vi.mock("../../../../../native/files", () => ({ shareText }));
vi.mock("../../../../../native/iap", () => ({
  readIapKey: null,
  iapProxyToken: async () => null,
}));

const subject: DetailsSubject = {
  environmentId: "env-sample",
  kind: "host_settings",
  key: "sample",
};

type HostState = EnvironmentHistoryResponse["hostStates"][number];

function computer(
  hostName: string,
  state: string,
  reason: string | null,
): HostState {
  return {
    hostId: hostName,
    hostName,
    state,
    reason,
    at: 2_000,
    lastReportedAt: 2_000,
  };
}

function history(
  readerScope: EnvironmentHistoryResponse["readerScope"],
  hostStates: HostState[],
): EnvironmentHistoryResponse {
  return {
    readerScope,
    hostStates,
    entries: [
      {
        at: 1_000,
        actor: { label: "Sample Person", tombstoned: false },
        operation: "sample_change",
        outcome: "saved",
      },
    ],
  };
}

/** An account whose service gives these answers in turn. */
function account(
  ...answers: readonly (EnvironmentHistoryResponse | 403)[]
): AccountReads {
  const reads = createAccountReads(
    "https://authn.example.test",
    () => "sample",
    new AbortController().signal,
  );
  const waiting = [...answers];
  return {
    ...reads,
    cloud: {
      ...reads.cloud,
      transport: async () => {
        const answer = waiting.shift();
        if (answer === undefined) throw new Error("No answer left");
        return answer === 403
          ? { status: 403, text: "" }
          : { status: 200, text: JSON.stringify(answer) };
      },
    },
  };
}

function sharedText(): string {
  return shareText.mock.calls[0][0].text;
}

beforeEach(() => {
  shareText.mockClear();
});

describe("settings evidence", () => {
  it("shows and shares no history for a status_only reader", async () => {
    const answer = history("status_only", [
      computer("Studio", "applied", null),
    ]);
    const reads = account(answer, answer);

    const shown = await readEvidence(reads, subject);
    expect(shown.history.entries).toEqual([]);
    expect(shown.status.changedBy).toBeNull();
    expect(shown.status.changedAt).toBeNull();

    await shareDiagnostics(reads, subject, "Sample setting");
    expect(sharedText()).not.toContain("Sample Person");
    expect(sharedText()).not.toContain("sample_change");
  });

  it("keeps a raw failure code off the page and puts it in the shared file", async () => {
    const answer = history("full", [
      computer("Studio", "not_applied", "sample_raw_code"),
    ]);
    const reads = account(answer, answer);

    const shown = await readEvidence(reads, subject);
    expect(JSON.stringify(shown)).not.toContain("sample_raw_code");

    await shareDiagnostics(reads, subject, "Sample setting");
    expect(sharedText()).toContain("sample_raw_code");
  });

  it.each([
    {
      hosts: [
        computer("Studio", "applied", null),
        computer("Laptop", "failed", null),
        computer("Spare", "not_used", null),
      ],
      summary: "1 not applied on Laptop",
    },
    {
      hosts: [
        computer("Studio", "applied", null),
        computer("Laptop", "applied", null),
        computer("Spare", "not_used", null),
      ],
      summary: "Applied on 2 hosts",
    },
  ])("summarises as $summary", async ({ hosts, summary }) => {
    const shown = await readEvidence(account(history("full", hosts)), subject);
    expect(shown.status.summary).toBe(summary);
  });

  it("shares nothing when the read before sharing is refused", async () => {
    const reads = account(history("full", []), 403);
    await readEvidence(reads, subject);

    await expect(
      shareDiagnostics(reads, subject, "Sample setting"),
    ).rejects.toThrow("This change needs permission.");
    expect(shareText).not.toHaveBeenCalled();
  });
});
