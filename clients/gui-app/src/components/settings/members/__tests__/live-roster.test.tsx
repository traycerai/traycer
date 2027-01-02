import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import {
  discoveryActionSchema,
  environmentAcceptRequestSchema,
  requestAnswerSchema,
  rosterChangeSchema,
  rosterConfirmationSchema,
  statusRequestSchema,
} from "@traycer/protocol/environment/operation-codecs";
import {
  fakeEnvironmentCloud,
  type FakeEnvironmentCloudResponder,
  type FakeEnvironmentCloudAnswer,
} from "../../host-scope/__tests__/host-access-test-support";
import { version } from "@/hooks/environment/environment-version";
import { useAuthStore } from "@/stores/auth/auth-store";
import { UNRESOLVED_PICK } from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NamedSettingsProvider } from "../../environments/named-settings-provider";
import { SettingsEnvironmentPicker } from "../../environments/environment-picker";
import { SettingsPickerContext } from "../../environments/settings-picker-context";
import { LiveEnvironmentDirectory } from "../../environments/live-environment-directory";
import { use } from "react";
import { ScopedMembersPanel } from "../scoped-members";
import { PendingEnvironmentInvitations } from "../pending-environment-invitations";
import { usePeopleIdentity } from "../people-service";

const auth = {
  environmentCloud: vi.fn<() => EnvironmentCloud>(),
  revalidateCurrentContextAfterInvalidation: vi.fn(() => Promise.resolve(null)),
};
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth }),
  useAuthService: () => auth,
}));
vi.mock("../../host-scope/use-dashboard-page-opener", () => ({
  useDashboardPageOpener: () => null,
}));

const initialAuth = useAuthStore.getState();
const initialPick = useSettingsEnvironmentPickStore.getState();
afterEach(() => {
  cleanup();
  useAuthStore.setState(initialAuth, true);
  useSettingsEnvironmentPickStore.setState(initialPick, true);
  auth.revalidateCurrentContextAfterInvalidation.mockReset();
  auth.environmentCloud.mockReset();
});

const entry = directory.authorized[0];
const { environmentId } = entry;
const path = "https://authn.test/api/v3/environments/" + environmentId;
const teamPath = "https://authn.test/api/v3/teams/team/environments";
const rights = ["read", "readPeople", "managePeople", "answerRequests"];
const membership = {
  name: "Meera",
  seatId: "seat",
  memberId: "person",
  teamRole: "editor",
  role: "editor",
  provenance: "explicit",
};
const members = "scoped.environment.members";
const request = "scoped.environment.request";
const discover = "scoped.directory.discovery";

function Surface({
  mode,
}: {
  mode: "roster" | "manage" | "invitation" | "unresolved";
}) {
  const identity = usePeopleIdentity();
  const picker = use(SettingsPickerContext);
  if (!identity) throw new Error("Missing identity");
  if (mode === "invitation")
    return <PendingEnvironmentInvitations identity={identity} />;
  if (mode === "manage" && picker)
    return (
      <>
        <SettingsEnvironmentPicker {...picker} />
        <LiveEnvironmentDirectory
          computer={null}
          controls={{
            query: "",
            preview: vi.fn(),
            localRow: null,
            remainingLocal: () => null,
          }}
        />
      </>
    );
  return (
    <ScopedMembersPanel identity={identity} environmentId={environmentId} />
  );
}
function open(
  mode: "roster" | "manage" | "invitation" | "unresolved",
  methods: string[],
  capabilities: string[],
  answer: FakeEnvironmentCloudResponder,
) {
  const service = fakeEnvironmentCloud(answer);
  auth.environmentCloud.mockReturnValue(service.cloud);
  const page = directoryPageSchema.parse({
    ...directory,
    owners: [{ ...directory.owners[0], total: 1, capabilities: [] }],
    authorized: [
      {
        ...entry,
        name: "Engineering",
        isDefault: false,
        audience: "chosen",
        role: mode === "invitation" ? "viewer" : "editor",
        capabilities,
      },
    ],
  });
  const signedIn = {
    status: "signed-in" as const,
    contextMetadata: {
      userId: "person",
      username: "Meera",
      directory: page,
      scopedMethods: new Map<string, { major: number; minor: number }>(
        methods.map((method) => [method, { major: 1, minor: 0 }]),
      ),
    },
    shareableTeams: [{ teamId: "team", slug: "Acme", avatarUrl: null }],
  };
  if (mode === "invitation") {
    useAuthStore.setState({
      ...signedIn,
      shareableTeams: [],
      contextMetadata: {
        ...signedIn.contextMetadata,
        directory: { authorized: [], owners: [], nextCursor: null },
      },
    });
    auth.revalidateCurrentContextAfterInvalidation.mockImplementationOnce(
      () => {
        useAuthStore.setState(signedIn);
        return Promise.resolve(null);
      },
    );
  } else useAuthStore.setState(signedIn);
  useSettingsEnvironmentPickStore.setState({
    defaultPick: UNRESOLVED_PICK,
    pick: mode === "unresolved" ? null : { kind: "team", environmentId },
  });
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: 0, retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <NamedSettingsProvider>
          <Surface mode={mode} />
        </NamedSettingsProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { requests: service.requests, target: version(page.authorized[0]) };
}

it("does not open a roster from an unresolved Manage directory even when its row has Editor rights", () => {
  const { requests } = open("unresolved", [members, request], rights, () => ({
    status: 200,
    body: [membership],
  }));
  expect(screen.getByRole("alert")).not.toBeNull();
  expect(requests).toHaveLength(0);
});

it("requires readPeople for the selected environment before opening the roster", () => {
  const { requests } = open("roster", [members], ["read"], () => ({
    status: 200,
    body: [membership],
  }));
  expect(screen.getByRole("alert")).not.toBeNull();
  expect(requests).toHaveLength(0);
});

it("answers a pending request using the selected home's version and the signed-in seat", async () => {
  let answered = false;
  const { requests, target } = open(
    "roster",
    [members, request],
    rights,
    ({ url, body }) => {
      if (url === path + "/roster") return { status: 200, body: [membership] };
      if (url === path + "/requests")
        return {
          status: 200,
          body: answered
            ? []
            : [
                {
                  name: "Ravi",
                  requestId: "join",
                  environmentId,
                  seatId: "other",
                  state: "pending",
                },
              ],
        };
      const action = requestAnswerSchema.parse(body);
      answered = true;
      return {
        status: 200,
        body: {
          operationId: action.operationId,
          kind: "applied",
          effectIds: [environmentId],
          receiptId: "receipt",
        },
      };
    },
  );
  await screen.findByText("Ravi asked to join");
  expect(screen.queryByRole("button", { name: "Add people" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() =>
    expect(screen.queryByText("Ravi asked to join")).toBeNull(),
  );
  expect(requests.filter((row) => row.method === "POST")).toMatchObject([
    {
      url: path + "/requests/join",
      body: {
        answer: "approve",
        requestId: "join",
        role: "viewer",
        target,
        actor: { personId: "person", seatId: "seat", actingAs: null },
      },
    },
  ]);
});

it("confirms last Editor leave once and recovers a lost confirmation reply by status", async () => {
  const { requests } = open(
    "roster",
    [members, "scoped.environment.previewMembers", "scoped.operation.status"],
    rights,
    ({ method, url, body }) => {
      if (method === "GET") return { status: 200, body: [membership] };
      if (url === path + "/roster/preview") {
        const { operationId, fingerprint, actor, target } =
          rosterChangeSchema.parse(body);
        return {
          status: 200,
          body: {
            operation: { operationId, fingerprint, actor, target },
            audience: "chosen",
            members: [],
            peopleCount: 0,
            computerCount: 0,
            roleCounts: {},
            futureSeats: false,
            previewRef: "review",
            lastEditorConfirmationRequired: true,
            joiningRoleCounts: {},
            changedSeatIds: ["seat"],
            affectedInviteIds: [],
            capabilities: rights,
          },
        };
      }
      if (url === path + "/roster") {
        rosterConfirmationSchema.parse(body);
        return { status: 503, body: null };
      }
      const { operationId } = statusRequestSchema.parse(body);
      return {
        status: 200,
        body: {
          operationId,
          kind: "applied",
          receiptId: "ok",
          effectIds: [environmentId],
        },
      };
    },
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Leave Engineering" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Leave Engineering without an Editor?",
  });
  expect(requests.filter((row) => row.method === "POST")).toHaveLength(1);
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Leave Engineering" }),
  );
  await waitFor(() =>
    expect(
      auth.revalidateCurrentContextAfterInvalidation,
    ).toHaveBeenCalledOnce(),
  );
  const writes = requests.filter((row) => row.method === "POST");
  expect(writes.map((row) => row.url)).toEqual([
    path + "/roster/preview",
    path + "/roster",
    "https://authn.test/api/v3/environments/operations/status",
  ]);
  const { actor, fingerprint, operationId } = rosterChangeSchema.parse(
    writes[0].body,
  );
  expect(writes[2].body).toEqual({ actor, fingerprint, operationId });
  expect(writes[1].body).toEqual({
    change: writes[0].body,
    previewRef: "review",
    lastEditorConfirmed: true,
  });
});

it("withdraws a stale Editor in Manage and offers ask then cancel without selecting an outside row", async () => {
  const delayed = Promise.withResolvers<FakeEnvironmentCloudAnswer>();
  const outside = {
    environmentId,
    name: "Engineering",
    capabilities: ["discover", "askToJoin"],
  };
  let pending = false;
  const { requests } = open(
    "manage",
    [members, discover, request],
    rights,
    ({ method, body }) => {
      if (method === "GET")
        return pending
          ? {
              status: 200,
              body: [
                { ...outside, ownRequest: "pending", ownRequestId: "new" },
              ],
            }
          : delayed.promise;
      const action = discoveryActionSchema.parse(body);
      pending = action.kind === "askToJoin";
      return {
        status: 200,
        body: {
          kind: "applied",
          operationId: action.operationId,
          receiptId: "done",
          effectIds: [environmentId],
        },
      };
    },
  );
  const trigger = within(
    screen.getByRole("button", { name: "Switch environment" }),
  );
  expect(trigger.getByText("Editor")).not.toBeNull();
  expect(
    screen.getByRole("button", { name: "Engineering options" }),
  ).not.toBeNull();
  delayed.resolve({
    status: 200,
    body: [{ ...outside, ownRequest: "eligible", ownRequestId: null }],
  });
  const ask = await screen.findByRole("button", { name: "Ask to join" });
  expect(trigger.queryByText("Editor")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Engineering options" }),
  ).toBeNull();
  expect(screen.queryByTestId(environmentId)).toBeNull();
  expect(requests[0].url).toBe(teamPath + "/discovery");
  fireEvent.click(ask);
  const cancel = await screen.findByRole("button", { name: "Cancel request" });
  await waitFor(() => expect(cancel.hasAttribute("disabled")).toBe(false));
  fireEvent.click(cancel);
  await screen.findByRole("button", { name: "Ask to join" });
  expect(requests.filter((row) => row.method === "POST")).toMatchObject([
    { url: path + "/discovery", body: { kind: "askToJoin", environmentId } },
    {
      url: path + "/discovery",
      body: { kind: "cancelRequest", environmentId, requestId: "new" },
    },
  ]);
});

it("replays the reviewed invitation after a lost reply and shows only the returned landing", async () => {
  const grant = { invitationId: "invitation", seatId: "seat", teamId: "team" };
  const offer = { ...grant, teamName: "Acme", role: "editor", paidPlan: false };
  let attempts = 0;
  const { requests } = open(
    "invitation",
    ["scoped.environment.accept"],
    ["read"],
    ({ method, body }) => {
      if (method === "GET")
        return { status: 200, body: attempts === 2 ? [] : [offer] };
      environmentAcceptRequestSchema.parse(body);
      attempts += 1;
      if (attempts === 1) return { status: 503, body: null };
      return {
        status: 200,
        body: {
          ...grant,
          results: [
            {
              invitationId: "invitation",
              seatId: "seat",
              environmentId,
              kind: "landed",
              role: "viewer",
            },
            {
              invitationId: "invitation",
              seatId: "seat",
              environmentId: "env_00000000000000000000000002",
              kind: "omitted",
              reason: "authorizerLostAccess",
            },
          ],
        },
      };
    },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Review" }));
  fireEvent.click(await screen.findByTestId("invite-accept"));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByTestId("invite-accept"));
  await screen.findByText("You joined as a Viewer.");
  expect(
    screen.getByText("The invitation changed before you joined."),
  ).not.toBeNull();
  const writes = requests.filter((row) => row.method === "POST");
  expect(writes).toHaveLength(2);
  expect(writes[0]).toMatchObject({
    url: teamPath + "/accept",
    body: {
      ...grant,
      actor: { seatId: grant.seatId, personId: "person", actingAs: null },
    },
  });
  expect(writes[1].body).toEqual(writes[0].body);
});

it("withholds Editor controls when the returned roster already shows a demotion", async () => {
  const { requests } = open(
    "roster",
    [members, "scoped.environment.previewMembers", request],
    rights,
    () => ({ status: 200, body: [{ ...membership, role: "viewer" }] }),
  );
  await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: "Add people" })).toBeNull();
  expect(requests.map((row) => row.url)).toEqual([path + "/roster"]);
});

it("appoints the chosen team seat from outside without selecting the vacant home", async () => {
  const vacantId = "env_00000000000000000000000009";
  const { requests } = open(
    "manage",
    [members, discover, request],
    rights,
    ({ url, method, body }) => {
      if (url === teamPath + "/discovery")
        return {
          status: 200,
          body: [
            {
              environmentId: vacantId,
              name: "Lab",
              capabilities: ["discover", "appointEditor"],
              ownRequest: "eligible",
              ownRequestId: null,
            },
          ],
        };
      if (url === teamPath + "/candidates")
        return {
          status: 200,
          body: [
            {
              seatId: "ravi-seat",
              memberId: "ravi",
              name: "Ravi",
              teamRole: "viewer",
              environmentNames: [],
            },
          ],
        };
      if (method !== "POST") throw new Error("Unexpected roster read");
      const action = discoveryActionSchema.parse(body);
      return {
        status: 200,
        body: {
          kind: "applied",
          operationId: action.operationId,
          receiptId: "appointed",
          effectIds: [vacantId],
        },
      };
    },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add an Editor" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(await dialog.findByRole("radio", { name: "Ravi" }));
  expect(dialog.getByText(/Your own access won’t change/)).not.toBeNull();
  expect(requests.every((row) => row.method === "GET")).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "Add an Editor" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(requests.filter((row) => row.method === "POST")).toMatchObject([
    {
      url: "https://authn.test/api/v3/environments/" + vacantId + "/discovery",
      body: {
        kind: "appointEditor",
        seatId: "ravi-seat",
        environmentId: vacantId,
        actor: { personId: "person", seatId: "seat", actingAs: null },
      },
    },
  ]);
  expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
    kind: "team",
    environmentId,
  });
});
