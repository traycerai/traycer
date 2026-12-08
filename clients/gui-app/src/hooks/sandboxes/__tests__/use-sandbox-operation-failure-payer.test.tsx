import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  type SandboxAmountDue,
} from "@traycer/protocol/host/sandbox-control";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import type { SandboxRowOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import { SandboxBillingRuntime } from "@/hooks/sandboxes/__tests__/sandbox-billing-runtime-fixture";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
  sandboxHostEntryWithoutOwner,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

const HOST_ID = "sandbox-host-failed";

afterEach(() => {
  cleanup();
  resetHostDirectoryRows();
});

function creditFailure(
  amountDue: SandboxAmountDue | null,
): SandboxRowOperation {
  return {
    kind: "failed",
    verb: "resume",
    error: new SandboxOperationError({
      kind: "refused",
      status: 402,
      code: SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
      reason: amountDue === null ? "denied" : "amount-due",
      shortfallMc: amountDue === null ? 1_250 : null,
      creditSource: amountDue?.payerScope.kind ?? "personal",
      newRateMcPerHour: null,
      currentAwakeBurnMcPerHour: null,
      amountDue,
      message: null,
    }),
    code: SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
    reference: "SBX-0901",
    destroyRequest: undefined,
  };
}

function renderCreditFailureOn(
  rows: ReadonlyArray<HostDirectoryEntry>,
  amountDue: SandboxAmountDue | null,
): void {
  installHostDirectoryRows(rows);
  render(
    <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
      <QueryClientProvider client={new QueryClient()}>
        <SandboxOperationFailure
          sandboxId="sbx-frozen"
          name="e2e-sbx"
          hostId={HOST_ID}
          operation={creditFailure(amountDue)}
          busy={false}
          onRetry={null}
        />
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
}

const TEAM_DUE: SandboxAmountDue = {
  payerScope: { kind: "team", environmentId: "env-acme" },
  payerDueMillicredits: 370,
};

describe("a failed operation's credit line reads whose sandbox it is from the directory", () => {
  it("names the person's own credits and offers the top-up when the row names them as the owner", () => {
    renderCreditFailureOn([sandboxHostEntry(HOST_ID, null)], null);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "Couldn't resume e2e-sbx · your credits are short $1.25. $1.25 more wakes it for an hour.",
    );
    expect(screen.getByRole("button", { name: "Add credits ↗" })).toBeTruthy();
  });

  it.each([
    ["no directory row for the host", [] as const],
    [
      "a directory row with no owner",
      [sandboxHostEntryWithoutOwner(HOST_ID)] as const,
    ],
  ])(
    "tells nothing as the person's own and offers no top-up with %s",
    (_state, rows) => {
      renderCreditFailureOn(rows, null);

      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain(
        "Couldn't resume e2e-sbx · not enough credits to wake this sandbox for an hour.",
      );
      expect(alert.textContent).not.toContain("your credits");
      expect(
        screen.queryByRole("button", { name: "Add credits ↗" }),
      ).toBeNull();
    },
  );
});

describe("a failed operation's line for unpaid sandbox usage", () => {
  it("says what the person owes and offers the top-up", () => {
    renderCreditFailureOn([sandboxHostEntry(HOST_ID, null)], {
      payerScope: { kind: "personal" },
      payerDueMillicredits: 370,
    });

    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn't resume e2e-sbx · you owe $0.37 for sandbox usage.",
    );
    expect(screen.getByRole("button", { name: "Add credits ↗" })).toBeTruthy();
  });

  it("tells a team member what the team owes and offers no top-up", () => {
    renderCreditFailureOn(
      [sandboxHostEntry(HOST_ID, { id: "team-acme", name: "Acme" })],
      TEAM_DUE,
    );

    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn't resume e2e-sbx · Acme owes $0.37 for sandbox usage.",
    );
    expect(screen.queryByRole("button", { name: "Add credits ↗" })).toBeNull();
  });

  it("names no team amount while it is not known whose sandbox it is", () => {
    renderCreditFailureOn([], TEAM_DUE);

    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn't resume e2e-sbx · your team's credits don't cover an hour of this sandbox.",
    );
    expect(screen.getByRole("alert").textContent).not.toContain("owes");
  });

  it("offers the team's billing Admin the top-up", async () => {
    render(
      <SandboxBillingRuntime
        answer={{ kind: "ready", role: "admin" }}
        hostId="billing-host"
        environmentId="env-acme"
        queryClient={undefined}
        onBinding={(binding) => {
          vi.spyOn(binding.auth, "getTeamEnvironment").mockResolvedValue({
            kind: "ok",
            environmentId: "env-acme",
          });
        }}
        onEnvironmentListRead={null}
      >
        <SandboxOperationFailure
          sandboxId="sbx-frozen"
          name="e2e-sbx"
          configuration={{
            kind: "team",
            teamId: "team-acme",
            teamName: "Acme",
          }}
          operation={creditFailure(TEAM_DUE)}
          busy={false}
          onRetry={null}
        />
      </SandboxBillingRuntime>,
    );

    expect(
      await screen.findByRole("button", { name: "Add credits ↗" }),
    ).toBeTruthy();
  });
});
