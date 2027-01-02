import "../../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@uiw/react-codemirror";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentSecretV12 } from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  grantedEnvironmentRole,
  type EnvironmentMembersResponseV12,
} from "@traycer/protocol/host/environment/contracts";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
  invalidateEnvironmentReads,
} from "@/hooks/environment/use-environment-cloud";
import { hostQueryKeys } from "@/lib/query-keys";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { EnvironmentPolicy } from "@/components/settings/environment/team-permissions";
import { SecretsSettingsPanel } from "@/components/settings/panels/secrets-settings-panel";
import { SecretsPage } from "@/components/settings/secrets/secrets-page";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  answerTeamHostList,
  authnAnswer,
  configurationItem,
  mountTeamPage,
  mountTeamPageNegotiating,
  personalPoolSource,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import { SECRETS_EMPTY_TEXT } from "@/lib/sandboxes/secrets-page-copy";
import {
  RETIRED_PROVIDER_VARIABLES,
  RETIRED_SECRET_ROW_FIELDS,
} from "@traycer/protocol/host/released-wire-rows";

vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => ({
      hosts: [],
      state: "ready",
      collisions: [],
      retry: () => undefined,
    }),
  }),
);
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

// Resolving a client for the picked viewing host needs the app's host directory.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireTeamHostClient(),
}));

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

function secret(name: string, revoked: boolean): EnvironmentSecretV12 {
  return {
    ...RETIRED_SECRET_ROW_FIELDS,
    providerVariables: [...RETIRED_PROVIDER_VARIABLES],
    secretId: `sec-${name}`,
    name,
    kind: "api_key",
    protocol: "https",
    destinations: ["api.example.com"],
    currentVersionId: "ver-1",
    revoked,
    updatedAt: 1,
    variables: [],
  };
}

function removedSecret(id: string, name: string) {
  return {
    id,
    name,
    removal: {
      outcome: "revoked" as const,
      revokedAt: 1,
      destroyedAt: null,
      targets: [],
    },
  };
}

const environments = {
  environments: [
    {
      environmentId: "env-personal",
      ownerKind: "user" as const,
      ownerId: "user-me",
      roomId: "room-personal",
      label: "Personal",
      effectiveRole: "owner" as const,
      kind: "personal" as const,
      hostCount: 1,
      providerHandle: null,
    },
  ],
};

function renderSecrets(harness: TeamPageHarness): void {
  // The list and its error banner subscribe separately, sometimes a render apart.
  // Use the app's freshness window so the second subscriber joins the first answer.
  harness.queryClient.setQueryDefaults(
    hostQueryKeys.methodScope(
      ENVIRONMENT_CLOUD_QUERY_SCOPE,
      "environment.secrets.list",
    ),
    { staleTime: 60_000 },
  );
  const client = requireTeamHostClient();
  render(
    <SecretsPage
      client={client}
      hostId={client.getActiveHostId()}
      emptyText={SECRETS_EMPTY_TEXT}
      hostName={(hostId) => hostId}
      onHeaderActionChange={() => undefined}
    />,
    { wrapper: harness.Wrapper },
  );
}

describe("SecretsPage on a team", () => {
  function teamHandlers() {
    return {
      "environment.secrets.list": () => ({
        secrets: [secret("OPENAI_API_KEY", false)],
        removed: [removedSecret("sec-OLD_TOKEN", "OLD_TOKEN")],
      }),
      "environment.list": () => environments,
    } as const;
  }

  it("reads a team's secret names without a computer's version in the way", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    const harness = mountTeamPageNegotiating(
      poolSource("viewer"),
      teamHandlers(),
      { "environment.secrets.list": { major: 1, minor: 0 } },
    );
    renderSecrets(harness);

    expect(await screen.findByText("OPENAI_API_KEY")).toBeTruthy();
    expect(harness.paramsOf("environment.secrets.list")).toEqual([
      { environmentId: "env-a" },
    ]);
    expect(
      screen.queryByText("These secrets need an updated host."),
    ).toBeNull();
    expect(
      harness.messenger.calls.some(
        (entry) => entry.method === "environment.secrets.list",
      ),
    ).toBe(false);
  });

  it("gives a viewer the names but no secret verbs or credential fields", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    const harness = mountTeamPage(poolSource("viewer"), teamHandlers());
    renderSecrets(harness);

    expect(await screen.findByText("OPENAI_API_KEY")).toBeTruthy();
    expect(screen.getByText("Removing · no longer usable")).toBeTruthy();
    for (const verb of ["Add a secret", "Verify", "Replace", "Remove"]) {
      expect(screen.queryByRole("button", { name: verb })).toBeNull();
    }
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    expect(screen.queryByTestId("secrets-add")).toBeNull();
  });

  it("gives an editor the secret verbs", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    const harness = mountTeamPage(poolSource("editor"), teamHandlers());
    renderSecrets(harness);

    const list = await screen.findByTestId("secrets-list");
    expect(within(list).getByText("OPENAI_API_KEY")).toBeTruthy();
    expect(
      within(list)
        .getAllByTestId("secret-row-line")
        .map((line) => line.textContent),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "OPENAI_API_KEY · Set · sent to api.example.com",
        ),
      ]),
    );
    const removed = within(list).getByTestId("removed-secret-row");
    expect(removed.getAttribute("data-secret-name")).toBe("OLD_TOKEN");
    expect(removed.textContent).toContain("Removing · no longer usable");
    expect(screen.getByRole("button", { name: "Add a secret" })).toBeTruthy();
    // Verify lives in a secret's Details, with Replace and Remove on the row.
    expect(
      within(list)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(expect.arrayContaining(["Replace", "Remove", "Details"]));
    expect(within(list).queryByRole("button", { name: "Verify" })).toBeNull();
  });

  it("names the team in the page description, and keeps Personal's shared one", async () => {
    const harness = mountTeamPage(poolSource("viewer"), {
      ...teamHandlers(),
      "environment.list": () => ({
        environments: [
          ...environments.environments,
          {
            environmentId: "env-a",
            ownerKind: "organization" as const,
            ownerId: "team-a",
            roomId: "room-a",
            label: "Acme",
            effectiveRole: "viewer" as const,
            kind: "team" as const,
            hostCount: 1,
            providerHandle: "handle-a",
          },
        ],
      }),
      "environment.host.list": () => ({ hosts: [] }),
    });
    render(<SecretsSettingsPanel />, { wrapper: harness.Wrapper });
    expect(
      await screen.findByText(
        "Values and logins Acme's agents use, on its sandboxes without being seen.",
      ),
    ).toBeTruthy();
    cleanup();
    resetTeamPageHarness();

    const personal = mountTeamPage(personalPoolSource(), {
      ...teamHandlers(),
      "environment.host.list": () => ({ hosts: [] }),
    });
    render(<SecretsSettingsPanel />, { wrapper: personal.Wrapper });
    await screen.findByTestId("secrets-list");
    expect(screen.getByText("Values and logins your agents use.")).toBeTruthy();
    expect(screen.queryByText(/Acme/)).toBeNull();
  });

  it("reads Personal's secrets without a computer's version in the way, and waits for its id", async () => {
    useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
    const harness = mountTeamPageNegotiating({ kind: "host" }, teamHandlers(), {
      "environment.secrets.list": { major: 1, minor: 0 },
    });
    renderSecrets(harness);

    expect(await screen.findByTestId("secrets-list")).toBeTruthy();
    expect(harness.paramsOf("environment.secrets.list")).toEqual([
      { environmentId: "env-personal" },
    ]);
    expect(
      screen.queryByText("These secrets need an updated host."),
    ).toBeNull();
    expect(
      harness.messenger.calls.some(
        (entry) => entry.method === "environment.secrets.list",
      ),
    ).toBe(false);
  });

  it("resolves a Local pick to the host's Personal environment through authn", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "host-local", hostName: "dev-box" },
    });
    const harness = mountTeamPage(
      { kind: "host" },
      {
        ...teamHandlers(),
        "environment.status": () =>
          environmentStatusFixture({ principal: { kind: "personal" } }),
      },
    );
    const hostId = requireTeamHostClient().getActiveHostId();
    if (hostId === null) {
      throw new Error("the host Secrets page has no selected host");
    }
    recordNegotiatedHostMethods(hostId, ["environment.status"]);
    renderSecrets(harness);

    expect(await screen.findByTestId("secrets-list")).toBeTruthy();
    expect(harness.paramsOf("environment.secrets.list")).toEqual([
      { environmentId: "env-personal" },
    ]);
    expect(
      harness.messenger.calls.some(
        (entry) => entry.method === "environment.secrets.list",
      ),
    ).toBe(false);
  });
});

describe("EnvironmentPolicy", () => {
  const policy = (revision: number, body: string) =>
    configurationItem({
      kind: "auto_policy",
      key: "policy",
      value: { body },
      revision,
    });
  const members: EnvironmentMembersResponseV12 = {
    members: [
      {
        userId: "u-1",
        displayName: "Ada",
        email: "ada@acme.test",
        avatarUrl: null,
        effectiveRole: "admin",
        linkedPlan: false,
        inviteState: "accepted",
        invitedAddress: null,
      },
    ],
    nextCursor: null,
    legacyRoleNoticeSeenAt: null,
    legacyMembers: [],
  };
  // The roster is read only once the list has a row for the team.
  const listsTheTeam = () => ({
    environments: [
      {
        environmentId: "env-a",
        ownerKind: "organization" as const,
        ownerId: "team-a",
        roomId: "room-a",
        label: "Acme",
        effectiveRole: "viewer" as const,
        kind: "team" as const,
        hostCount: 1,
        providerHandle: "handle-a",
      },
    ],
  });

  it.each([
    { role: "an Admin", source: poolSource("admin"), canChange: true },
    { role: "an Editor", source: poolSource("editor"), canChange: true },
    { role: "a Viewer", source: poolSource("viewer"), canChange: false },
    {
      role: "a role not known",
      source: {
        ...poolSource("editor"),
        effectiveRole: grantedEnvironmentRole("auditor"),
      },
      canChange: false,
    },
  ])(
    "lets $role change the policy: $canChange",
    async ({ source, canChange }) => {
      const harness = mountTeamPage(source, {
        "environment.configuration.items": () => ({
          items: [policy(3, "Allow reads")],
        }),
        "environment.members": () => members,
      });
      render(<EnvironmentPolicy />, {
        wrapper: harness.Wrapper,
      });

      await screen.findByRole("textbox", { name: "Approval policy" });
      expect(screen.queryByRole("button", { name: "Save" }) !== null).toBe(
        canChange,
      );
    },
  );

  it("shows a viewer the policy read-only and names the admins and editors who change it", async () => {
    const ada = members.members[0];
    const harness = mountTeamPage(poolSource("viewer"), {
      "environment.list": listsTheTeam,
      "environment.configuration.items": () => ({
        items: [policy(3, "Allow reads")],
      }),
      "environment.members": () => ({
        ...members,
        members: [
          ada,
          {
            ...ada,
            userId: "u-2",
            displayName: "Sam",
            effectiveRole: "editor",
          },
          { ...ada, userId: "u-3", displayName: "Kit", inviteState: "pending" },
        ],
      }),
    });
    render(<EnvironmentPolicy />, {
      wrapper: harness.Wrapper,
    });

    expect(await screen.findByText("Ada, Sam can change this.")).toBeTruthy();
    expect(
      screen.getByRole("textbox", { name: "Approval policy" }).textContent,
    ).toContain("Allow reads");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Reset to default" }),
    ).toBeNull();
    expect(harness.paramsOf("environment.configuration.items")[0]).toEqual({
      environmentId: "env-a",
    });
  });

  it.each(["admin", "editor"] as const)(
    "lets a team %s edit and save the approval policy",
    async (role) => {
      const harness = mountTeamPage(poolSource(role), {
        "environment.configuration.items": () => ({
          items: [policy(3, "Allow reads")],
        }),
        "environment.members": () => members,
        "environment.configuration.policy.put": () => ({
          outcome: "saved",
          reason: null,
        }),
      });
      render(<EnvironmentPolicy />, {
        wrapper: harness.Wrapper,
      });

      const editor = await screen.findByRole("textbox", {
        name: "Approval policy",
      });
      const initialView = EditorView.findFromDOM(editor);
      if (initialView === null) throw new Error("no approval policy editor");
      expect(initialView.state.readOnly).toBe(false);
      expect(
        screen.getByRole("button", { name: "Reset to default" }),
      ).toBeTruthy();
      await userEvent.click(screen.getByRole("tab", { name: "Preview" }));
      expect(
        await within(
          screen.getByTestId("team-approval-policy-preview"),
        ).findByText("Allow reads"),
      ).toBeTruthy();
      await userEvent.click(screen.getByRole("tab", { name: "Edit" }));

      const activeEditor = await screen.findByRole("textbox", {
        name: "Approval policy",
      });
      const activeView = EditorView.findFromDOM(activeEditor);
      if (activeView === null)
        throw new Error("no active approval policy editor");
      act(() => {
        activeView.dispatch({
          changes: {
            from: 0,
            to: activeView.state.doc.length,
            insert: "Ask first",
          },
        });
      });
      const save = screen.getByRole("button", { name: "Save" });
      expect(save.hasAttribute("disabled")).toBe(false);
      await userEvent.click(save);

      expect(harness.paramsOf("environment.configuration.policy.put")).toEqual([
        { environmentId: "env-a", body: "Ask first", policyVersion: "3" },
      ]);
    },
  );

  it("keeps the policy editor read-only until the saved revision is reread", async () => {
    const reread = Promise.withResolvers<{
      items: EnvironmentConfigurationItem[];
    }>();
    let reads = 0;
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => {
        reads += 1;
        if (reads > 1) return reread.promise;
        return { items: [policy(3, "Allow reads")] };
      },
      "environment.members": () => members,
      "environment.configuration.policy.put": () => ({
        outcome: "saved",
        reason: null,
      }),
    });
    const view = render(<EnvironmentPolicy />, { wrapper: harness.Wrapper });

    const editor = await screen.findByRole("textbox", {
      name: "Approval policy",
    });
    const initialView = EditorView.findFromDOM(editor);
    if (initialView === null) throw new Error("no approval policy editor");
    act(() => {
      initialView.dispatch({
        changes: {
          from: 0,
          to: initialView.state.doc.length,
          insert: "Ask first",
        },
      });
    });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(reads).toBeGreaterThan(1);
      expect(harness.queryClient.isMutating()).toBe(0);
    });

    expect(initialView.state.readOnly).toBe(true);
    view.unmount();
    render(<EnvironmentPolicy />, { wrapper: harness.Wrapper });
    const remountedEditor = await screen.findByRole("textbox", {
      name: "Approval policy",
    });
    const remountedView = EditorView.findFromDOM(remountedEditor);
    if (remountedView === null) throw new Error("no remounted policy editor");
    expect(remountedView.state.readOnly).toBe(true);
    await act(async () => {
      reread.resolve({ items: [policy(4, "Ask first")] });
      await reread.promise;
    });
    await waitFor(() => {
      const currentEditor = screen.getByRole("textbox", {
        name: "Approval policy",
      });
      const currentView = EditorView.findFromDOM(currentEditor);
      expect(currentView?.state.doc.toString()).toBe("Ask first");
      expect(currentView?.state.readOnly).toBe(false);
    });
    expect(harness.paramsOf("environment.configuration.policy.put")).toEqual([
      { environmentId: "env-a", body: "Ask first", policyVersion: "3" },
    ]);
  });

  it("names nobody when the only admin has no name", async () => {
    const harness = mountTeamPage(poolSource("viewer"), {
      "environment.list": listsTheTeam,
      "environment.configuration.items": () => ({
        items: [policy(3, "Allow reads")],
      }),
      "environment.members": () => ({
        ...members,
        members: [{ ...members.members[0], displayName: null }],
      }),
    });
    render(<EnvironmentPolicy />, {
      wrapper: harness.Wrapper,
    });
    // Until the roster answers, nobody is named whoever is in it.
    await screen.findByRole("textbox", { name: "Approval policy" });
    await waitFor(() =>
      expect(harness.paramsOf("environment.members")).not.toEqual([]),
    );
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

    expect(
      screen.getByText("Editors and admins can change this."),
    ).toBeTruthy();
    expect(screen.queryByText(/Member can change/)).toBeNull();
  });

  it("keeps an unrecognized team role read-only", async () => {
    const viewerSource = poolSource("viewer");
    if (viewerSource.kind !== "pool")
      throw new Error("the team source was not a pool configuration");
    const harness = mountTeamPage(
      { ...viewerSource, effectiveRole: null },
      {
        "environment.list": listsTheTeam,
        "environment.configuration.items": () => ({
          items: [policy(3, "Allow reads")],
        }),
        "environment.members": () => members,
      },
    );
    render(<EnvironmentPolicy />, {
      wrapper: harness.Wrapper,
    });

    expect(await screen.findByText("Ada can change this.")).toBeTruthy();
    expect(
      screen.getByRole("textbox", { name: "Approval policy" }).textContent,
    ).toContain("Allow reads");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Reset to default" }),
    ).toBeNull();
    expect(harness.paramsOf("environment.configuration.policy.put")).toEqual(
      [],
    );
  });

  it("shows a failed policy read with a Retry that reads again", async () => {
    let fail = true;
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => {
        if (fail) throw new Error("host unavailable");
        return { items: [policy(3, "Allow reads")] };
      },
      "environment.members": () => members,
      "environment.list": () => ({
        environments: [
          {
            environmentId: "env-a",
            ownerKind: "organization" as const,
            ownerId: "team-a",
            roomId: "room-a",
            label: "Acme",
            effectiveRole: "editor" as const,
            kind: "team" as const,
            hostCount: 1,
            providerHandle: "handle-a",
          },
        ],
      }),
    });
    render(<EnvironmentPolicy />, {
      wrapper: harness.Wrapper,
    });

    const failure = await screen.findByText(
      "Couldn't read Acme's permissions.",
    );
    const reads = harness.paramsOf("environment.configuration.items").length;

    fail = false;
    await userEvent.click(
      within(failure.closest("p") ?? failure).getByRole("button", {
        name: "Retry",
      }),
    );

    expect(
      (await screen.findByRole("textbox", { name: "Approval policy" }))
        .textContent,
    ).toContain("Allow reads");
    expect(
      harness.paramsOf("environment.configuration.items").length,
    ).toBeGreaterThan(reads);
  });

  it.each([
    [
      "a team",
      poolSource("admin"),
      "This removes Acme's custom rules and goes back to the default approval policy for every member's agents.",
    ],
    [
      "Personal",
      personalPoolSource(),
      "This removes your custom rules and goes back to the default approval policy on every computer and sandbox running Personal.",
    ],
  ])(
    "confirms a reset for %s in that configuration's words",
    async (_name, source, sentence) => {
      const harness = mountTeamPage(source, {
        "environment.configuration.items": () => ({
          items: [policy(3, "Allow reads")],
        }),
        "environment.members": () => members,
        "environment.list": () => ({
          environments: [
            {
              environmentId: "env-a",
              ownerKind: "organization" as const,
              ownerId: "team-a",
              roomId: "room-a",
              label: "Acme",
              effectiveRole: "admin" as const,
              kind: "team" as const,
              hostCount: 1,
              providerHandle: "handle-a",
            },
            {
              environmentId: "env-personal",
              ownerKind: "user" as const,
              ownerId: "user-me",
              roomId: "room-personal",
              label: "Me",
              effectiveRole: "owner" as const,
              kind: "personal" as const,
              hostCount: 1,
              providerHandle: null,
            },
          ],
        }),
      });
      render(<EnvironmentPolicy />, {
        wrapper: harness.Wrapper,
      });

      await userEvent.click(
        await screen.findByRole("button", { name: "Reset to default" }),
      );
      const dialog = await screen.findByRole("dialog");
      await waitFor(() => {
        expect(within(dialog).getByText(sentence)).toBeTruthy();
      });
      expect(
        within(dialog).getByRole("button", { name: "Cancel" }),
      ).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: "Reset to default" }),
      ).toBeTruthy();
    },
  );

  it("names Personal when its policy cannot be read, and Retry reads again", async () => {
    const harness = mountTeamPage(personalPoolSource(), {
      "environment.configuration.items": () => {
        throw new Error("host unavailable");
      },
      "environment.members": () => members,
      "environment.list": () => ({
        environments: [
          {
            environmentId: "env-personal",
            ownerKind: "user" as const,
            ownerId: "user-me",
            roomId: "room-personal",
            label: "Me",
            effectiveRole: "owner" as const,
            kind: "personal" as const,
            hostCount: 1,
            providerHandle: null,
          },
        ],
      }),
    });
    render(<EnvironmentPolicy />, {
      wrapper: harness.Wrapper,
    });

    const failure = await screen.findByText(
      "Couldn't read Personal's permissions.",
    );
    const reads = harness.paramsOf("environment.configuration.items").length;
    await userEvent.click(
      within(failure.closest("p") ?? failure).getByRole("button", {
        name: "Retry",
      }),
    );
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items").length,
      ).toBeGreaterThan(reads);
    });
  });

  it("still shows the policy when the member roster fails to load", async () => {
    const harness = mountTeamPage(poolSource("viewer"), {
      "environment.configuration.items": () => ({
        items: [policy(3, "Allow reads")],
      }),
      "environment.members": () => Promise.reject(new Error("roster down")),
    });
    render(<EnvironmentPolicy />, {
      wrapper: harness.Wrapper,
    });

    expect(
      await screen.findByText("Editors and admins can change this."),
    ).toBeTruthy();
    expect(
      screen.getByRole("textbox", { name: "Approval policy" }).textContent,
    ).toContain("Allow reads");
  });

  const changed = "Changed by another member a moment ago";
  const editor = () => screen.getByRole("textbox", { name: "Approval policy" });
  async function editPolicy(text: string) {
    const view = EditorView.findFromDOM(
      await screen.findByRole("textbox", { name: "Approval policy" }),
    );
    if (!view) throw new Error("no approval policy editor");
    act(() =>
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
      }),
    );
  }

  function conflictingPolicy() {
    const source = poolSource("admin");
    if (source.kind !== "pool") throw new Error("no environment");
    let current = policy(3, "First");
    const harness = mountTeamPage(source, {
      "environment.configuration.items": ({ environmentId }) => ({
        items: [environmentId === "env-a" ? current : policy(5, "Other team")],
      }),
      "environment.members": () => members,
    });
    const writes: unknown[] = [];
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/policy",
      ({ body }) => {
        writes.push(body);
        if (writes.length <= 2) {
          current = policy(5, "Third");
          return authnAnswer(409, {
            code: "policy_stale",
            current:
              writes.length === 1
                ? { policyVersion: "4", body: "Second" }
                : { policyVersion: "5", body: "Third" },
          });
        }
        current = policy(6, "Mine");
        return authnAnswer(200, { policyVersion: "6" });
      },
    );
    const page = render(
      <ConfigurationSourceContext.Provider value={source}>
        <EnvironmentPolicy />
      </ConfigurationSourceContext.Provider>,
      { wrapper: harness.Wrapper },
    );
    return { harness, source, page, writes };
  }

  async function savePolicy(harness: TeamPageHarness) {
    const save = screen.getByRole("button", { name: "Save" });
    await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
    await userEvent.click(save);
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
      expect(harness.queryClient.isFetching()).toBe(0);
    });
  }

  it("quotes the text actually visible when a reread follows a quickly undone edit", async () => {
    let current = policy(3, "First");
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.configuration.items": () => ({ items: [current] }),
      "environment.members": () => members,
    });
    const writes: unknown[] = [];
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/policy",
      ({ body }) => {
        writes.push(body);
        return authnAnswer(200, { policyVersion: "5" });
      },
    );
    const page = render(<EnvironmentPolicy />, { wrapper: harness.Wrapper });
    await editPolicy("First!");
    await editPolicy("First");
    current = policy(4, "Second");
    await act(async () => {
      await harness.queryClient.invalidateQueries();
    });
    // Render the new query result while CodeMirror is still coalescing keys.
    page.rerender(<EnvironmentPolicy />);
    const view = EditorView.findFromDOM(editor());
    if (!view) throw new Error("no approval policy editor");
    const visible = view.state.doc.toString();
    act(() =>
      view.dispatch({ changes: { from: view.state.doc.length, insert: "?" } }),
    );
    await savePolicy(harness);
    expect({ visible, writes }).toEqual({
      visible: "Second",
      writes: [{ body: "Second?", policyVersion: "4" }],
    });
  });

  it("keeps a confirmed policy after a failed reread and a refused reset", async () => {
    let saved = false;
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.configuration.items": () => {
        if (saved) throw new Error("unavailable");
        return { items: [policy(3, "First")] };
      },
      "environment.members": () => members,
    });
    harness.cloudResponses.set("PUT /api/v3/environments/env-a/policy", () => {
      if (saved)
        return authnAnswer(409, {
          code: "policy_stale",
          current: { policyVersion: "5" },
        });
      saved = true;
      return authnAnswer(200, { policyVersion: "4" });
    });
    render(<EnvironmentPolicy />, { wrapper: harness.Wrapper });
    await editPolicy("Saved");
    await savePolicy(harness);
    const reset = { name: "Reset to default" };
    await userEvent.click(await screen.findByRole("button", reset));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", reset));
    await screen.findByText(changed);
    await userEvent.click(screen.getByRole("tab", { name: "Preview" }));
    expect(
      screen.getByTestId("team-approval-policy-preview").textContent,
    ).toContain("Saved");
  });

  it("keeps the edit and retries against each refused revision even when the first read is ahead", async () => {
    const { harness, writes } = conflictingPolicy();
    await editPolicy("Mine");
    const view = EditorView.findFromDOM(editor());
    if (!view) throw new Error("no approval policy editor");
    act(() => view.dispatch({ selection: { anchor: 2 } }));
    await savePolicy(harness);
    await screen.findByText(changed);
    expect(EditorView.findFromDOM(editor())?.state.selection.main.head).toBe(2);
    expect(editor().textContent).toContain("Mine");
    await savePolicy(harness);
    expect(writes).toEqual([
      { body: "Mine", policyVersion: "3" },
      { body: "Mine", policyVersion: "4" },
    ]);
    expect(screen.getByText(changed)).toBeTruthy();
    expect(editor().textContent).toContain("Mine");
    await savePolicy(harness);
    expect(writes[2]).toEqual({ body: "Mine", policyVersion: "5" });
    await waitFor(() => expect(screen.queryByText(changed)).toBeNull());
    expect(editor().textContent).toContain("Mine");
  });

  it("keeps the edit and the warning after another save fails", async () => {
    const { harness } = conflictingPolicy();
    await editPolicy("Mine");
    await savePolicy(harness);
    await screen.findByText(changed);
    harness.cloudResponses.set("PUT /api/v3/environments/env-a/policy", () =>
      authnAnswer(400, { code: "policy_invalid" }),
    );
    await savePolicy(harness);
    await screen.findByText("This policy could not be saved.");
    expect(editor().textContent).toContain("Mine");
    expect(screen.getByText(changed)).toBeTruthy();
  });

  it("immediately adopts the latest read when Use their version is pressed while typing", async () => {
    const { harness, writes } = conflictingPolicy();
    await editPolicy("Mine");
    await savePolicy(harness);
    await savePolicy(harness);
    await editPolicy("Mine!");
    await userEvent.click(
      await screen.findByRole("button", { name: "Use their version" }),
    );
    expect(editor().textContent).toContain("Third");
    expect(screen.queryByText(changed)).toBeNull();
    expect(writes).toHaveLength(2);
  });

  it("dismisses just the warning and leaves the edit behind when changing teams", async () => {
    const { harness, writes, source, page } = conflictingPolicy();
    await editPolicy("Mine");
    await savePolicy(harness);
    await userEvent.click(
      await screen.findByRole("button", { name: "Dismiss conflict" }),
    );
    expect(screen.queryByText(changed)).toBeNull();
    expect(editor().textContent).toContain("Mine");
    await savePolicy(harness);
    expect(writes[1]).toEqual({ body: "Mine", policyVersion: "4" });
    await screen.findByText(changed);
    page.rerender(
      <ConfigurationSourceContext.Provider
        value={{ ...source, environmentId: "env-b" }}
      >
        <EnvironmentPolicy />
      </ConfigurationSourceContext.Provider>,
    );
    await waitFor(() => expect(editor().textContent).toContain("Other team"));
    expect(screen.queryByText(changed)).toBeNull();
  });

  it("resets against the revision seen at confirmation and clears the warning on success", async () => {
    let current = policy(3, "First");
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.configuration.items": () => ({ items: [current] }),
      "environment.members": () => members,
    });
    const writes: unknown[] = [];
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/policy",
      ({ body }) => {
        writes.push(body);
        if (writes.length === 1)
          return authnAnswer(409, {
            code: "policy_stale",
            current: { policyVersion: "4", body: "Second" },
          });
        current = policy(5, "");
        return authnAnswer(200, { policyVersion: "5" });
      },
    );
    render(<EnvironmentPolicy />, { wrapper: harness.Wrapper });
    const reset = { name: "Reset to default" };
    await userEvent.click(await screen.findByRole("button", reset));
    const dialog = await screen.findByRole("dialog");
    current = policy(4, "Second");
    await act(async () => {
      await harness.queryClient.invalidateQueries();
    });
    await userEvent.click(within(dialog).getByRole("button", reset));
    await screen.findByText(changed);
    expect(writes).toEqual([{ body: "", policyVersion: "3" }]);
    await userEvent.click(screen.getByRole("button", reset));
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", reset),
    );
    await waitFor(() => expect(screen.queryByText(changed)).toBeNull());
    expect(writes[1]).toEqual({ body: "", policyVersion: "4" });
    await waitFor(() => expect(editor().textContent).not.toContain("Second"));
  });

  it("quotes the displayed policy version, and a stale refusal rereads the current policy", async () => {
    let current = policy(3, "Allow reads");
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.configuration.items": () => ({ items: [current] }),
      "environment.members": () => members,
      "environment.configuration.policy.put": () => {
        current = policy(4, "Ask before writes");
        return { outcome: "refused", reason: "policy_stale" };
      },
    });
    render(<EnvironmentPolicy />, {
      wrapper: harness.Wrapper,
    });

    await userEvent.click(
      await screen.findByRole("button", { name: "Reset to default" }),
    );
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Reset to default" }),
    );

    expect(harness.paramsOf("environment.configuration.policy.put")).toEqual([
      { environmentId: "env-a", body: "", policyVersion: "3" },
    ]);
    await waitFor(() => {
      expect(
        screen.getByRole("textbox", { name: "Approval policy" }).textContent,
      ).toContain("Ask before writes");
    });
    expect(
      screen.getByText("Changed by another member a moment ago"),
    ).toBeTruthy();
  });

  it("shows the policy-specific permission line when authn answers 403", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.configuration.items": () => ({
        items: [policy(3, "Allow reads")],
      }),
      "environment.members": () => members,
      "environment.configuration.policy.put": () => ({
        outcome: "forbidden",
        reason: null,
      }),
    });
    render(<EnvironmentPolicy />, {
      wrapper: harness.Wrapper,
    });

    await userEvent.click(
      await screen.findByRole("button", { name: "Reset to default" }),
    );
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Reset to default" }),
    );

    expect((await screen.findByRole("status")).textContent).toBe(
      "You no longer have access to change this policy.",
    );
    expect(harness.paramsOf("environment.configuration.policy.put")).toEqual([
      { environmentId: "env-a", body: "", policyVersion: "3" },
    ]);
  });
});

describe("the team's secrets panel when authn answers the host list again", () => {
  async function mountWaitingOnMacMini() {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.secrets.list": () => ({
        secrets: [],
        removed: [
          {
            ...removedSecret("sec-OLD_TOKEN", "OLD_TOKEN"),
            removal: {
              outcome: "revoked" as const,
              revokedAt: 1,
              destroyedAt: null,
              targets: [
                {
                  target: "host" as const,
                  hostId: "host-a",
                  hostName: null,
                  state: "requested" as const,
                  at: 1,
                  failedAt: null,
                },
              ],
            },
          },
        ],
      }),
      "environment.list": () => ({
        environments: [
          ...environments.environments,
          {
            environmentId: "env-a",
            ownerKind: "organization" as const,
            ownerId: "team-a",
            roomId: "room-a",
            label: "Acme",
            effectiveRole: "editor" as const,
            kind: "team" as const,
            hostCount: 1,
            providerHandle: "handle-a",
          },
        ],
      }),
      "environment.host.list": () => ({
        hosts: [
          {
            hostId: "host-a",
            hostLabel: "Mac mini",
            hostPlatform: "darwin",
            enrolledByUserId: "u-1",
            kind: "personal",
            boundAt: 1,
            reachable: true,
            lastReportedAt: 1,
            applied: [],
            hasLocalRow: false,
          },
        ],
      }),
    });
    render(<SecretsSettingsPanel />, { wrapper: harness.Wrapper });
    expect(
      await screen.findByText(/waiting for Mac mini to delete its copy/),
    ).toBeTruthy();
    return harness;
  }

  it.each([
    ["a 403 environment_action_forbidden", 403, "environment_action_forbidden"],
    ["a 404 environment_not_found", 404, "environment_not_found"],
  ])(
    'names a secret\'s host "a host" after %s',
    async (_label, status, code) => {
      const harness = await mountWaitingOnMacMini();

      answerTeamHostList(harness, "env-a", authnAnswer(status, { code }));
      await act(() =>
        invalidateEnvironmentReads(harness.queryClient, [
          "environment.host.list",
        ]),
      );

      expect(
        await screen.findByText(/waiting for a host to delete its copy/),
      ).toBeTruthy();
      expect(screen.queryByText(/Mac mini/)).toBeNull();
    },
  );

  it("still names the secret's host through a 503", async () => {
    const harness = await mountWaitingOnMacMini();

    answerTeamHostList(
      harness,
      "env-a",
      authnAnswer(503, { error: "temporarily unavailable" }),
    );
    await act(() =>
      invalidateEnvironmentReads(harness.queryClient, [
        "environment.host.list",
      ]),
    );

    expect(
      screen.getByText(/waiting for Mac mini to delete its copy/),
    ).toBeTruthy();
  });
});
