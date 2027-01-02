import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import { discoveryActionSchema } from "@traycer/protocol/environment/operation-codecs";
import { NamedSettingsProvider } from "@/components/settings/environments/named-settings-provider";
import {
  fakeEnvironmentCloud,
  type FakeEnvironmentCloudResponder,
} from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { LiveEnvironmentSpend } from "../live-environment-spend";

const auth = { environmentCloud: vi.fn<() => EnvironmentCloud>() };
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth }),
  useAuthService: () => auth,
}));

const initialAuth = useAuthStore.getState();
const initialPick = useSettingsEnvironmentPickStore.getState();
afterEach(() => {
  cleanup();
  useAuthStore.setState(initialAuth, true);
  useSettingsEnvironmentPickStore.setState(initialPick, true);
  auth.environmentCloud.mockReset();
});

const entry = directory.authorized[0];
const {
  owner,
  environmentId,
  generation,
  directoryRevision,
  rosterRevision,
  audienceRevision,
  accessRevision,
} = entry;
const path = `https://authn.test/api/environments/${environmentId}/spend`;
const read = ["read", "readSpendSummary", "readSpendDetails"];
const edit = [...read, "setSpendLimit"];
const usage = "scoped.credit.usage";
const policy = "scoped.credit.policy";
const totals = {
  monthUtc: "2027-01",
  countedFromUtc: "2027-01-02",
  resetAtMs: Date.UTC(2027, 1, 1),
  total: "412000001",
  sandboxes: "300000000",
  models: "110000001",
  storage: "2000000",
  limit: "500000000",
  postingRevision: "5",
  spendPolicyRevision: "4",
};
const view = {
  target: {
    owner,
    environmentId,
    generation,
    directoryRevision,
    rosterRevision,
    audienceRevision,
    accessRevision,
  },
  payerId: "payer",
  totals,
  remaining: "87999999",
  overshoot: "0",
  contacts: [],
  capabilities: edit,
  thresholds: [80],
  state: "warned",
  schedulesWaiting: false,
};
function openSpend(
  methods: string[],
  capabilities: string[],
  answer: FakeEnvironmentCloudResponder,
) {
  const service = fakeEnvironmentCloud(answer);
  auth.environmentCloud.mockReturnValue(service.cloud);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: {
      userId: "person",
      username: "Meera",
      directory: directoryPageSchema.parse({
        ...directory,
        owners: [
          { ...directory.owners[0], total: 1, capabilities: ["manageBilling"] },
        ],
        authorized: [{ ...entry, capabilities }],
      }),
      scopedMethods: new Map(
        ["scoped.directory.list", ...methods].map((method) => [
          method,
          { major: 1, minor: 0 },
        ]),
      ),
    },
    shareableTeams: [{ teamId: "team", slug: "Acme", avatarUrl: null }],
  });
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId },
  });
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: 0, retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <NamedSettingsProvider>
          <LiveEnvironmentSpend />
        </NamedSettingsProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return service.requests;
}

it("shows the actual UTC period and exact category amounts without a negotiated write", async () => {
  const requests = openSpend([usage], edit, () => ({
    status: 200,
    body: view,
  }));
  await screen.findByText("Spend since 2 January (UTC)");
  for (const text of [
    "412.000001",
    "300",
    "110.000001",
    "2",
    "82% used",
    "Resets 1 February (UTC)",
  ]) {
    expect(screen.getByText(text)).toBeTruthy();
  }
  expect(
    screen.getByLabelText<HTMLInputElement>("Monthly spend limit").disabled,
  ).toBe(true);
  expect(screen.queryByRole("button", { name: "Save limit" })).toBeNull();
  expect(requests).toMatchObject([{ method: "GET", url: path }]);
});

it.each([
  { source: "directory", directoryRights: read, liveRights: edit },
  { source: "spend response", directoryRights: edit, liveRights: read },
])(
  "blocks the limit write when the $source withholds it",
  async ({ directoryRights, liveRights }) => {
    const requests = openSpend([usage, policy], directoryRights, () => ({
      status: 200,
      body: { ...view, capabilities: liveRights },
    }));
    const input = await screen.findByLabelText<HTMLInputElement>(
      "Monthly spend limit",
    );
    expect(input.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save limit" })).toBeNull();
    expect(requests).toHaveLength(1);
  },
);

it.each([
  "pending recovery",
  "lost reply",
  "another operation",
  "another environment",
])(
  "replays the same zero-limit operation after %s and refreshes the policy",
  async (issue) => {
    let writes = 0;
    const requests = openSpend([usage, policy], edit, (request) => {
      if (request.method === "GET")
        return {
          status: 200,
          body:
            writes < 2
              ? view
              : {
                  ...view,
                  totals: { ...totals, limit: "0", spendPolicyRevision: "5" },
                  remaining: "0",
                  overshoot: totals.total,
                  thresholds: [100],
                  state: "reached",
                  schedulesWaiting: true,
                },
        };
      const { operationId } = discoveryActionSchema.parse(request.body);
      writes += 1;
      const applied = {
        kind: "applied",
        operationId,
        receiptId: "receipt",
        effectIds: [environmentId],
      };
      if (writes === 1) {
        if (issue === "lost reply") throw new TypeError("Lost reply");
        if (issue === "another operation")
          return { status: 200, body: { ...applied, operationId: "previous" } };
        if (issue === "another environment")
          return {
            status: 200,
            body: { ...applied, effectIds: ["env_00000000000000000000000002"] },
          };
        return { status: 200, body: { kind: "pendingRecovery", operationId } };
      }
      return { status: 200, body: applied };
    });
    const input = await screen.findByLabelText<HTMLInputElement>(
      "Monthly spend limit",
    );
    expect(input.value).toBe("500");
    fireEvent.change(input, { target: { value: "1.0000001" } });
    const save = screen.getByRole<HTMLButtonElement>("button", {
      name: "Save limit",
    });
    expect(save.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.click(save);
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(input.readOnly).toBe(true);
    expect(input.value).toBe("0");
    fireEvent.click(retry);
    await screen.findByText("Limit reached");
    expect(requests).toMatchObject([
      { method: "GET", url: path },
      {
        method: "POST",
        url: path + "/limit",
        body: {
          actor: { personId: "person", seatId: "seat", actingAs: null },
          kind: "setSpendLimit",
          environmentId,
          limit: "0",
          spendPolicyRevision: "4",
        },
      },
      { method: "POST", url: path + "/limit" },
      { method: "GET", url: path },
    ]);
    expect(requests[2].body).toEqual(requests[1].body);
  },
);

it.each(["discovery", "summary", "neither"])(
  "shows the outside summary when %s withholds the limit right",
  async (withheld) => {
    const rights = ["discover", "readSpendSummary"];
    const allowed = [...rights, "setSpendLimit"];
    let saved = false;
    const outside = {
      environmentId: "env_00000000000000000000000002",
      name: "Finance",
      ownRequest: "eligible",
      ownRequestId: null,
      capabilities: withheld === "discovery" ? rights : allowed,
    };
    const summaryUrl = `https://authn.test/api/environments/${outside.environmentId}/spend`;
    const requests = openSpend(
      [usage, policy, "scoped.directory.discovery"],
      edit,
      (request) => {
        if (
          request.url ===
          "https://authn.test/api/v3/teams/team/environments/discovery"
        )
          return { status: 200, body: [outside] };
        if (request.url === summaryUrl + "/limit") {
          const { operationId } = discoveryActionSchema.parse(request.body);
          saved = true;
          return {
            status: 200,
            body: {
              kind: "applied",
              operationId,
              receiptId: "receipt",
              effectIds: [outside.environmentId],
            },
          };
        }
        if (request.url === summaryUrl)
          return {
            status: 200,
            body: {
              ...outside,
              capabilities: withheld === "summary" ? rights : allowed,
              peopleCount: 3,
              spend: {
                ...totals,
                limit: saved ? "200000000" : null,
                spendPolicyRevision: saved ? "6" : "5",
                total: "112000001",
                sandboxes: "0",
              },
            },
          };
        return { status: 200, body: view };
      },
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "All Acme environments" }),
    );
    await screen.findByText("Not a member");
    expect(screen.getByText("112.000001")).toBeTruthy();
    const input = screen.getByLabelText<HTMLInputElement>(
      "Finance monthly limit",
    );
    expect(input.disabled).toBe(withheld !== "neither");
    expect(
      screen.getByLabelText<HTMLInputElement>("Default monthly limit").disabled,
    ).toBe(false);
    expect(screen.queryByText("payer")).toBeNull();
    expect(requests).toContainEqual(
      expect.objectContaining({ method: "GET", url: summaryUrl }),
    );
    if (withheld === "neither") {
      fireEvent.change(input, { target: { value: "200" } });
      const form = input.form;
      if (!form) throw new Error("Missing outside limit form");
      fireEvent.submit(form);
      await waitFor(() => expect(input.readOnly).toBe(false));
      expect(
        requests.filter((request) => request.method === "POST"),
      ).toMatchObject([
        {
          url: summaryUrl + "/limit",
          body: {
            environmentId: outside.environmentId,
            limit: "200000000",
            spendPolicyRevision: "5",
          },
        },
      ]);
      expect(input.value).toBe("200");
    }
  },
);

it.each([
  { value: "9007199254.740993", limit: "9007199254740993" },
  { value: "", limit: null },
])(
  "sends the exact policy for a decimal or cleared limit ($value)",
  async ({ value, limit }) => {
    let saved = false;
    const requests = openSpend([usage, policy], edit, (request) => {
      if (request.method === "GET")
        return {
          status: 200,
          body: saved
            ? {
                ...view,
                totals: { ...totals, limit, spendPolicyRevision: "5" },
                state: "below",
                thresholds: [],
                remaining:
                  limit === null
                    ? null
                    : String(BigInt(limit) - BigInt(totals.total)),
              }
            : view,
        };
      const { operationId } = discoveryActionSchema.parse(request.body);
      saved = true;
      return {
        status: 200,
        body: {
          kind: "applied",
          operationId,
          receiptId: "receipt",
          effectIds: [environmentId],
        },
      };
    });
    const input = await screen.findByLabelText("Monthly spend limit");
    fireEvent.change(input, { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
    await waitFor(() => expect(screen.queryByText("82% used")).toBeNull());
    expect(requests[1]).toMatchObject({
      method: "POST",
      url: path + "/limit",
      body: { limit },
    });
  },
);

it.each([
  {
    issue: "a replacement generation",
    body: { ...view, target: { ...view.target, generation: "2" } },
  },
  {
    issue: "inconsistent category amounts",
    body: { ...view, totals: { ...totals, total: "412000002" } },
  },
])("withholds the spend and the editor for $issue", async ({ body }) => {
  openSpend([usage, policy], edit, () => ({ status: 200, body }));
  await screen.findByRole("button", { name: "Try again" });
  expect(screen.queryByLabelText("Monthly spend limit")).toBeNull();
  expect(screen.queryByText("110.000001")).toBeNull();
});

it.each(["Use new limit", "Save my limit"])(
  "preserves a stale draft and waits for the explicit choice %s",
  async (choice) => {
    let writes = 0;
    const requests = openSpend([usage, policy], edit, (request) => {
      if (request.method === "GET") {
        if (!writes) return { status: 200, body: view };
        const limit = writes === 1 ? "90000000" : "29500001";
        return {
          status: 200,
          body: {
            ...view,
            totals: {
              ...totals,
              limit,
              spendPolicyRevision: writes === 1 ? "5" : "6",
            },
            remaining: "0",
            overshoot: String(BigInt(totals.total) - BigInt(limit)),
            thresholds: [80, 100],
            state: "reached",
          },
        };
      }
      const { operationId } = discoveryActionSchema.parse(request.body);
      writes++;
      return {
        status: 200,
        body:
          writes === 1
            ? {
                kind: "stalePreview",
                operationId,
                changed: ["spendPolicyRevision"],
              }
            : {
                kind: "applied",
                operationId,
                receiptId: "receipt",
                effectIds: [environmentId],
              },
      };
    });
    const input = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "Monthly spend limit",
    });
    fireEvent.change(input, { target: { value: "29.500001" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
    await screen.findByText("The limit changed while you were editing.");
    expect(input.value).toBe("29.500001");
    expect(screen.getByText(/of 90 credits/u)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save limit" })).toBeNull();
    expect(requests[1].body).toMatchObject({
      limit: "29500001",
      spendPolicyRevision: "4",
    });
    fireEvent.click(screen.getByRole("button", { name: choice }));
    if (choice === "Use new limit") {
      expect(input.value).toBe("90");
      expect(writes).toBe(1);
    } else {
      await screen.findByText(/of 29\.500001 credits/u);
      const original = discoveryActionSchema.parse(requests[1].body);
      const replacement = discoveryActionSchema.parse(requests[3].body);
      expect(replacement.operationId).not.toBe(original.operationId);
      expect(replacement).toMatchObject({
        limit: "29500001",
        spendPolicyRevision: "5",
      });
    }
  },
);
