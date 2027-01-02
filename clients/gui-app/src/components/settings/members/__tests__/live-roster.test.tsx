import userEvent from "@testing-library/user-event";
import { ConfigurationSourceContext } from "../../environment/configuration-source";
import { MembersSettingsPanel } from "../../environment/members-settings-panel";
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
  environmentInviteRequestSchema,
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
  mintTeamComputerInstallToken: vi.fn(() =>
    Promise.resolve({ kind: "forbidden" }),
  ),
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

vi.mock("@/hooks/auth/use-team-computers", () => ({
  useTeamComputers: () => ({ read: { data: [] }, claim: { isPending: false } }),
}));
vi.mock("../../team/team-computer-claim-dialog", () => ({
  TeamComputerClaimDialog: () => null,
}));
vi.mock(
  "@/hooks/environment/use-environment-list-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-environment-list-query")
    >()),
    useEnvironmentListQuery: () => ({
      data: {
        environments: [
          {
            environmentId,
            ownerKind: "organization",
            providerHandle: "acme-team",
            label: "Acme",
          },
        ],
      },
    }),
  }),
);
vi.mock("../members-page", () => ({
  MembersPage: ({ environmentId: id }: { environmentId: string }) => (
    <div data-testid="team-members">{id}</div>
  ),
}));

const initialAuth = useAuthStore.getState();
const initialPick = useSettingsEnvironmentPickStore.getState();
afterEach(() => {
  cleanup();
  useAuthStore.setState(initialAuth, true);
  useSettingsEnvironmentPickStore.setState(initialPick, true);
  auth.revalidateCurrentContextAfterInvalidation.mockReset();
  auth.environmentCloud.mockReset();
  auth.mintTeamComputerInstallToken.mockClear();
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

type Mode =
  | "roster"
  | "manage"
  | "invitation"
  | "unresolved"
  | "default"
  | "production";
function Surface({ mode }: { mode: Mode }) {
  const identity = usePeopleIdentity();
  const picker = use(SettingsPickerContext);
  if (!identity) throw new Error("Missing identity");
  if (mode === "default" || mode === "production")
    return (
      <ConfigurationSourceContext.Provider
        value={{
          kind: "pool",
          configuration: "team",
          environmentId,
          roomId: null,
          providerHandle: "acme-team",
          effectiveRole: mode === "default" ? "editor" : "admin",
        }}
      >
        <MembersSettingsPanel />
      </ConfigurationSourceContext.Provider>
    );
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
  mode: Mode,
  methods: string[],
  capabilities: string[],
  answer: FakeEnvironmentCloudResponder,
) {
  const service = fakeEnvironmentCloud(answer);
  const named = mode === "production" ? "Production" : "Engineering";
  auth.environmentCloud.mockReturnValue(service.cloud);
  const page = directoryPageSchema.parse({
    ...directory,
    owners: [
      {
        ...directory.owners[0],
        total: 1,
        capabilities: methods.includes("scoped.environment.invite")
          ? ["inviteToTeam"]
          : [],
      },
    ],
    authorized: [
      {
        ...entry,
        name: mode === "default" ? "Default" : named,
        isDefault: mode === "default",
        audience: mode === "default" ? "everyone" : "chosen",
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
  function revise() {
    const next = directoryPageSchema.parse({
      ...page,
      owners: page.owners.map((row) => ({ ...row, directoryRevision: "5" })),
      authorized: page.authorized.map((row) => ({
        ...row,
        directoryRevision: "5",
        rosterRevision: "4",
      })),
    });
    useAuthStore.setState({
      contextMetadata: { ...signedIn.contextMetadata, directory: next },
    });
    return Promise.resolve(null);
  }
  return {
    requests: service.requests,
    target: version(page.authorized[0]),
    revise,
  };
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

function preview(body: unknown, lastEditorConfirmationRequired: boolean) {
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
      previewRef: "review-" + target.rosterRevision,
      lastEditorConfirmationRequired,
      joiningRoleCounts: {},
      changedSeatIds: ["seat"],
      affectedInviteIds: [],
      capabilities: rights,
    },
  };
}

it("confirms last Editor leave once and recovers a lost confirmation reply by status", async () => {
  const { requests } = open(
    "roster",
    [members, "scoped.environment.previewMembers", "scoped.operation.status"],
    rights,
    ({ method, url, body }) => {
      if (method === "GET") return { status: 200, body: [membership] };
      if (url === path + "/roster/preview") {
        return preview(body, true);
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
    previewRef: "review-3",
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
  const terms = await screen.findByTestId("invite-accept-grant");
  expect(terms.textContent).toContain("Your team role is Editor.");
  expect(terms.textContent).toContain("Uses the team's credits.");
  expect(terms.textContent).not.toContain("sandbox");
  fireEvent.click(screen.getByTestId("invite-accept"));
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

const reviewer = {
  ...membership,
  memberId: "ravi",
  seatId: "seat-ravi",
  name: "Ravi",
};
const editMethods = [members, "scoped.environment.previewMembers"];
function stale(operationId: string) {
  return {
    status: 200,
    body: { operationId, kind: "stalePreview", changed: [environmentId] },
  };
}
async function chooseRole(name: string, role: string) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole("combobox", { name }));
  await user.click(await screen.findByRole("option", { name: role }));
}

it("reloads a refused role preview with the proposed seat and role on the new revision", async () => {
  const { requests, revise } = open(
    "roster",
    editMethods,
    rights,
    ({ method, body }) => {
      if (method === "GET")
        return { status: 200, body: [membership, reviewer] };
      const change = rosterChangeSchema.parse(body);
      return change.target.rosterRevision === "3"
        ? { status: 409, body: null }
        : preview(body, false);
    },
  );
  auth.revalidateCurrentContextAfterInvalidation.mockImplementationOnce(revise);
  await chooseRole("Role for Ravi", "Viewer");
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  const review = await screen.findByRole("dialog", { name: "Ravi" });
  expect(within(review).getByText("Viewer")).toBeTruthy();
  const posts = requests
    .filter((r) => r.method === "POST")
    .map((r) => rosterChangeSchema.parse(r.body));
  expect(posts.map((p) => p.target.rosterRevision)).toEqual(["3", "4"]);
  expect(posts[1]).toMatchObject({
    kind: "role",
    role: "viewer",
    seatId: "seat-ravi",
  });
  expect(posts[1].operationId).not.toBe(posts[0].operationId);
});

it("keeps a stale removal open and requires confirmation of the reloaded preview", async () => {
  const { requests, revise } = open(
    "roster",
    editMethods,
    rights,
    ({ method, body, url }) => {
      if (method === "GET")
        return { status: 200, body: [membership, reviewer] };
      if (url.endsWith("/preview")) return preview(body, false);
      const { change } = rosterConfirmationSchema.parse(body);
      return stale(change.operationId);
    },
  );
  auth.revalidateCurrentContextAfterInvalidation.mockImplementationOnce(revise);
  const remove = { name: "Remove from Engineering" };
  fireEvent.click(await screen.findByRole("button", remove));
  const dialog = await screen.findByRole("dialog", {
    name: "Remove Ravi from Engineering",
  });
  fireEvent.click(within(dialog).getByRole("button", remove));
  const retry = await within(dialog).findByRole("button", {
    name: "Try again",
  });
  expect(
    within(dialog).getByRole("button", remove).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(retry);
  const confirmations = () =>
    requests.filter((r) => r.method === "POST" && r.url === path + "/roster");
  await waitFor(() =>
    expect(requests.filter((r) => r.url.endsWith("/preview"))).toHaveLength(2),
  );
  expect(confirmations()).toHaveLength(1);
  const next = await screen.findByRole("dialog", {
    name: "Remove Ravi from Engineering",
  });
  fireEvent.click(within(next).getByRole("button", remove));
  await waitFor(() =>
    expect(confirmations()[1]?.body).toMatchObject({
      previewRef: "review-4",
      change: {
        kind: "remove",
        seatId: "seat-ravi",
        target: { rosterRevision: "4" },
      },
    }),
  );
});

it("preserves the invite draft and shows seat cost to an Admin in Production only", async () => {
  let revision = "4";
  const { requests, revise } = open(
    "production",
    [members, "scoped.environment.invite"],
    rights,
    ({ url, body, method }) => {
      if (url === path + "/roster")
        return { status: 200, body: [{ ...membership, teamRole: "admin" }] };
      if (url === path + "/members/seats")
        return { status: 200, body: { seats: { used: 4, total: 4 } } };
      if (method === "GET") {
        const destination = {
          ...version(directoryPageSchema.parse(directory).authorized[0]),
          directoryRevision: revision,
          rosterRevision: revision === "4" ? "3" : "4",
        };
        return {
          status: 200,
          body: {
            teamId: "team",
            directoryRevision: revision,
            options: [
              {
                name: "Production",
                destination,
                editable: true,
                automatic: false,
              },
              {
                name: "Lab",
                destination: {
                  ...destination,
                  environmentId: "env_00000000000000000000000002",
                },
                editable: revision === "4",
                automatic: false,
              },
            ],
          },
        };
      }
      const invite = environmentInviteRequestSchema.parse(body);
      if (revision === "4") return stale(invite.operationId);
      return {
        status: 200,
        body: {
          operationId: invite.operationId,
          kind: "applied",
          receiptId: "receipt",
          effectIds: ["invite"],
        },
      };
    },
  );
  auth.revalidateCurrentContextAfterInvalidation.mockImplementationOnce(() => {
    revision = "5";
    return revise();
  });
  fireEvent.click(await screen.findByRole("button", { name: "Invite" }));
  expect(
    (await screen.findByTestId("members-invite-seat-copy")).textContent,
  ).toContain("it will use 5 of 5 seats");
  expect(screen.getByRole("dialog").textContent).not.toContain(
    "every team sandbox",
  );
  const email = "ravi@example.test";
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: email },
  });
  await chooseRole("Role", "Admin");
  fireEvent.click(await screen.findByRole("checkbox", { name: "Production" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Lab" }));
  await chooseRole("Role for Production", "Viewer");
  fireEvent.click(screen.getByTestId("members-invite-submit"));
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.queryByText("Done")).toBeNull();
  fireEvent.click(retry);
  await screen.findByText("Only Lab Editors can add people.");
  expect(screen.getByLabelText("Email")).toHaveProperty("value", email);
  expect(screen.getByRole("combobox", { name: "Role" }).textContent).toContain(
    "Admin",
  );
  expect(
    screen.getByRole("combobox", { name: "Role for Production" }).textContent,
  ).toContain("Viewer");
  fireEvent.click(screen.getByTestId("members-invite-submit"));
  await screen.findByText("Invitation sent");
  const writes = requests
    .filter((r) => r.method === "POST")
    .map((r) => environmentInviteRequestSchema.parse(r.body));
  expect(writes).toHaveLength(2);
  expect(writes[0].recipients[0].choices).toHaveLength(2);
  expect(writes[1].operationId).not.toBe(writes[0].operationId);
  expect(writes[1]).toMatchObject({
    expectedDirectoryRevision: "5",
    recipients: [
      {
        email,
        role: "ADMIN",
        choices: [
          {
            destination: { environmentId, directoryRevision: "5" },
            role: "viewer",
          },
        ],
      },
    ],
  });
});

it.each(["production", "default"] as const)(
  "keeps Add a computer and unattended installation on the selected %s team",
  async (mode) => {
    open(
      mode,
      [members, "scoped.host.install"],
      [...rights, "installComputer"],
      () => ({
        status: 200,
        body: [
          {
            ...membership,
            teamRole: mode === "production" ? "admin" : "editor",
          },
        ],
      }),
    );
    await screen.findByText("Meera · you");
    fireEvent.click(screen.getByRole("button", { name: "Add a computer" }));
    expect(screen.getByTestId("team-computers-add-command").textContent).toBe(
      `traycer host install --environment ${environmentId}`,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Create install token" }),
    );
    await waitFor(() =>
      expect(auth.mintTeamComputerInstallToken).toHaveBeenCalledExactlyOnceWith(
        environmentId,
      ),
    );
  },
);

it("retains team Members only on a single Default without people methods", () => {
  const { requests } = open(
    "default",
    ["scoped.directory.list"],
    rights,
    () => ({ status: 403, body: null }),
  );
  expect(screen.getByTestId("team-members").textContent).toBe(environmentId);
  expect(requests).toHaveLength(0);
});

it("never substitutes legacy Members for a named sibling", () => {
  open("production", ["scoped.directory.list"], rights, () => ({
    status: 403,
    body: null,
  }));
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(screen.queryByTestId("team-members")).toBeNull();
});
