import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { sandboxOperationFailureReason } from "@/hooks/sandboxes/use-sandbox-operation-failure";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
  sandboxHostEntryWithoutOwner,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import type { IAppStorefrontHost } from "@traycer-clients/shared/platform/runner-host";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

const HOST_ID = "sandbox-host-failed";

const list = vi.hoisted(() => ({
  row: undefined as SandboxSummary | undefined,
}));
const opened = vi.hoisted<string[]>(() => []);

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => (url: string) => {
    opened.push(url);
    return Promise.resolve();
  },
}));

// The sandbox list, which says who pays for a sandbox, is a server read.
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-list-query")
  >()),
  useSandboxRow: () => list.row,
}));

afterEach(() => {
  cleanup();
  leaveBuyingCase();
  opened.length = 0;
  list.row = undefined;
  resetHostDirectoryRows();
});

function renderCreditFailureOn(
  rows: ReadonlyArray<HostDirectoryEntry>,
  words: string | null,
  appStorefront: IAppStorefrontHost | null,
): void {
  installHostDirectoryRows(rows);
  render(
    <RunnerHostProvider runnerHost={createFakeRunnerHost({ appStorefront })}>
      <QueryClientProvider client={new QueryClient()}>
        <SandboxOperationFailure
          sandboxId="sbx-frozen"
          name="e2e-sbx"
          hostId={HOST_ID}
          operation={{
            kind: "failed",
            verb: "resume",
            error: new SandboxOperationError({
              kind: "refused",
              status: 402,
              code: SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
              reason: "denied",
              shortfallMc: 1_250,
              creditSource: "personal",
              newRateMcPerHour: null,
              currentAwakeBurnMcPerHour: null,
              message: words,
            }),
            code: SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
            reference: "SBX-0901",
            record: 1,
          }}
          busy={false}
          onDetails={null}
          onRetry={null}
        />
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
}

describe("a failed operation's credit line reads whose sandbox it is from the directory, and who pays from its row", () => {
  it("names the person's own credits and offers the top-up when no team pays for their own sandbox", () => {
    list.row = sandboxSummaryFixture({ hostId: HOST_ID });
    renderCreditFailureOn([sandboxHostEntry(HOST_ID, null)], null, null);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "Couldn't resume e2e-sbx · your credits are short $1.25. $1.25 more wakes it for an hour.",
    );
    expect(screen.getByRole("button", { name: "Add credits ↗" })).toBeTruthy();
  });

  it("keeps the top-up for a refusal the server words itself", () => {
    list.row = sandboxSummaryFixture({ hostId: HOST_ID });
    renderCreditFailureOn(
      [sandboxHostEntry(HOST_ID, null)],
      "Your seat on this team is waiting on payment.",
      null,
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "Your seat on this team is waiting on payment.",
    );
    expect(alert.textContent).not.toMatch(
      /not enough credits|credits are short/i,
    );
    expect(screen.getByRole("button", { name: "Add credits ↗" })).toBeTruthy();
  });

  it.each([
    ["no directory row for the host", [] as const],
    [
      "their own sandbox before the list says who pays",
      [sandboxHostEntry(HOST_ID, null)] as const,
    ],
    [
      "a directory row with no owner",
      [sandboxHostEntryWithoutOwner(HOST_ID)] as const,
    ],
  ])(
    "tells nothing as the person's own and offers no top-up with %s",
    (_state, rows) => {
      renderCreditFailureOn(rows, null, null);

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

describe.each(BUYING_CASES)(
  "a credit failure's line on $name",
  (buyingCase) => {
    it("offers the top-up only where there is a link", () => {
      const appStorefront = enterBuyingCase(buyingCase);
      list.row = sandboxSummaryFixture({ hostId: HOST_ID });
      renderCreditFailureOn(
        [sandboxHostEntry(HOST_ID, null)],
        null,
        appStorefront,
      );

      const short =
        "Couldn't resume e2e-sbx · your credits are short $1.25. $1.25 more wakes it for an hour.";
      const reference = "Support reference: SBX-0901";
      expect(screen.getByRole("alert").textContent).toBe(
        {
          link: `${short}${reference}Add credits ↗`,
          words: `${short}${reference}You can add credit on our website.`,
          nothing: `Couldn't resume e2e-sbx · your credits don't cover an hour of this sandbox.${reference}`,
        }[buyingCase.offer],
      );
      const button = screen.queryByRole("button", { name: "Add credits ↗" });
      if (button !== null) fireEvent.click(button);
      expect(opened).toHaveLength(buyingCase.offer === "link" ? 1 : 0);
    });
  },
);

describe.each(BUYING_CASES)("a row's failure reason on $name", (buyingCase) => {
  const error = new SandboxOperationError({
    kind: "refused",
    status: 402,
    code: SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
    reason: "denied",
    shortfallMc: 1_250,
    creditSource: "personal",
    newRateMcPerHour: null,
    currentAwakeBurnMcPerHour: null,
    message: null,
  });
  const short =
    "Your credits are short $1.25. $1.25 more wakes it for an hour.";
  const unpriced = "Your credits don't cover an hour of this sandbox.";

  it.each([
    {
      reader: "a person who may buy",
      offersAddCredits: true,
      said: {
        link: short,
        words: `${short} You can add credit on our website.`,
        nothing: unpriced,
      },
    },
    {
      reader: "a person who may not",
      offersAddCredits: false,
      said: { link: short, words: short, nothing: unpriced },
    },
  ])("tells $reader", ({ offersAddCredits, said }) => {
    expect(
      sandboxOperationFailureReason(
        error,
        { kind: "personal" },
        offersAddCredits,
        buyingCase.offer,
      ),
    ).toBe(said[buyingCase.offer]);
  });
});
