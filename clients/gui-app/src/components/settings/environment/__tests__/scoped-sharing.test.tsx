import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Toaster } from "sonner";
import { ConfigurationVariableEditor } from "../configuration-variable-editor";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  settingCommitRequestSchema,
  settingPreviewRequestSchema,
} from "@traycer/protocol/environment/settings-codecs";
import { useAuthStore } from "@/stores/auth/auth-store";
import { ConfigurationSourceContext } from "../configuration-source";
import { VariableSharing } from "../scoped-variable";
import { ItemUndoProvider } from "../item-undo";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  configurationItemsQueryKey,
  type ConfigurationItem,
} from "@/hooks/environment/team/use-configuration-items-query";
import { useConfigurationItemWrites } from "../configuration-item-writes";
import { ScopedProviderSignIn } from "../scoped-provider-sign-in";
import { teamProviderProfile } from "./team-providers-test-support";
import type { Item } from "../scoped-item-intent";
import { useItemWrite, useItems } from "../scoped-items";
import {
  configurationItem,
  poolSource,
} from "./team-configuration-test-support";
import { HOME_ID, scopedSession } from "./scoped-session";

vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  useHostDirectory: () => ({ findById: () => null }),
}));
vi.mock("@/hooks/environment/use-environment-cloud", async (original) => ({
  ...(await original<
    typeof import("@/hooks/environment/use-environment-cloud")
  >()),
  useEnvironmentCloud: vi.fn(),
}));
vi.mock("../team-pick-label", () => ({ useConfigurationName: () => "Acme" }));
const sibling = "env_00000000000000000000000002";
const nativePut = vi
  .fn()
  .mockResolvedValue({ outcome: "saved", revision: 5, refusedAt: null });
vi.mock("@/hooks/environment/team/use-configuration-item-mutations", () => ({
  useConfigurationItemMutations: () => ({
    put: { mutateAsync: nativePut },
    armOrigin: vi.fn(),
  }),
}));
const previous = useAuthStore.getState();
afterEach(() => {
  cleanup();
  nativePut.mockClear();
  useAuthStore.setState(previous, true);
});

function setup(
  kind: "variable" | "managed_profile" | "secret",
  mode: "native" | "viewer" | "fixed" | "restricted" | "exception" | "here",
) {
  let material: string | null = "April";
  const shared = mode === "fixed" || mode === "restricted";
  const source = poolSource("editor");
  if (source.kind !== "pool") throw new Error("Expected a pool");
  const current = { ...source, environmentId: HOME_ID };
  const capabilities =
    mode === "viewer"
      ? ["read", "readSettings"]
      : [
          "read",
          "readSettings",
          "changeSettings",
          "disconnectHere",
          "shareFrom",
          "shareInto",
          "shareWithFuture",
        ];
  const item: Item = {
    kind,
    key: "stored",
    os: "any",
    itemRevision: "4",
    state: mode === "exception" ? "exception" : "following",
    source:
      mode === "native" || mode === "viewer"
        ? null
        : {
            sourceId: "source",
            kind: "variable",
            version: "1",
            scopeGeneration: "1",
            scope:
              mode === "here"
                ? { kind: "here", environmentId: HOME_ID }
                : { kind: "fixed", environmentIds: [HOME_ID, sibling] },
          },
  };
  const preview = (body: unknown) => {
    const { operation, scope, action, inverseOf } =
      settingPreviewRequestSchema.parse(body);
    const includeRows = shared || action === "retire";
    const destinations = action === "replace" ? [HOME_ID, sibling] : [HOME_ID];
    const after = destinations.map((environmentId) => ({
      target: { ...operation.target, environmentId },
      capabilities,
      key: item.key,
      os: null,
      state: action === "onlyHere" ? "exception" : "following",
      itemRevision: String(Number(item.itemRevision) + 1),
      sourceRevision: "1",
      environmentRevision: "5",
      secretVersion: null,
      grantRevision: "0",
      policyRevision: "1",
      rotationId: null,
      denyFloor: "0",
      computers: [],
      domains: [],
      sandboxes: [],
    }));
    if (action === "retire") after[0].state = "absent";
    return {
      previewRef: "bound",
      preview: {
        operation,
        source: item.source ?? {
          sourceId: "source",
          kind: kind === "managed_profile" ? "profile" : kind,
          version: "1",
          scopeGeneration: "1",
          scope,
        },
        previousScope: item.source?.scope ?? null,
        capabilities,
        before: includeRows
          ? after.map((row) => ({
              ...row,
              itemRevision: item.itemRevision,
              state: item.state,
            }))
          : [],
        after: includeRows ? after : [],
        conflicts: [],
        inverseOf: inverseOf ?? null,
      },
    };
  };
  const { ctx, requests } = scopedSession(
    capabilities,
    [
      "scoped.item.list",
      "scoped.item.preview",
      "scoped.item.commit",
      "scoped.item.status",
    ],
    (request) => {
      if (request.url.endsWith("/settings")) return { items: [item] };
      if (request.url.endsWith("/preview")) return preview(request.body);
      if (request.url.endsWith("/commit")) {
        if (!shared) return {};
        const commit = settingCommitRequestSchema.parse(request.body);
        material =
          "value" in commit && commit.value !== undefined
            ? commit.value
            : "April";
        item.state = commit.action === "onlyHere" ? "exception" : "following";
        item.itemRevision = String(Number(item.itemRevision) + 1);
        return {
          kind: "applied",
          operationId: commit.operation.operationId,
          receiptId: "applied",
          effectIds: [],
        };
      }
      const body = settingCommitRequestSchema.parse(
        requests.find((r) => r.url.endsWith("/commit"))?.body,
      );
      return {
        kind: "applied",
        operationId: body.operation.operationId,
        receiptId: "applied",
        effectIds: [],
      };
    },
  );
  if (shared) {
    const { directory } = ctx.identity;
    const home = directory.authorized[0];
    useAuthStore.setState({
      contextMetadata: {
        ...ctx.identity,
        directory: {
          ...directory,
          authorized: [
            { ...home, name: "Production", role: "editor", isDefault: false },
            {
              ...home,
              environmentId: sibling,
              role: mode === "restricted" ? "viewer" : "editor",
              isDefault: true,
              orderKey: "b",
              capabilities:
                mode === "restricted"
                  ? ["read", "readSettings"]
                  : home.capabilities,
            },
          ],
        },
      },
    });
  }
  useAuthStore.setState({
    shareableTeams: [{ teamId: "team", slug: "Acme", avatarUrl: null }],
  });
  const client = new QueryClient();
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <ConfigurationSourceContext value={current}>
          <ItemUndoProvider>{children}</ItemUndoProvider>
        </ConfigurationSourceContext>
      </QueryClientProvider>
    );
  }
  return { ctx, item, requests, Wrapper, value: () => material };
}

it("shares the stored provider variable after review and checks a lost commit without replaying its value", async () => {
  const { Wrapper, requests } = setup("variable", "native");
  const entry = configurationItem({
    kind: "variable",
    key: "DISPLAY",
    os: "any",
    value: { value: "private input" },
    revision: 4,
  });
  render(<VariableSharing entry={{ ...entry, storedKey: "stored" }} />, {
    wrapper: Wrapper,
  });
  fireEvent.click(await screen.findByRole("button", { name: "Who gets it" }));
  fireEvent.click(screen.getByRole("radio", { name: /Every environment/ }));
  fireEvent.click(screen.getByRole("button", { name: "Review" }));
  const apply = await screen.findByRole("button", { name: "Apply" });
  expect(requests.filter((r) => r.url.endsWith("/commit"))).toHaveLength(0);
  fireEvent.click(apply);
  await screen.findByRole("button", { name: "Who gets it" });
  const posts = requests.filter((r) => r.method === "POST");
  expect(
    posts.map((request) => new URL(request.url).pathname.split("/").at(-1)),
  ).toEqual(["preview", "commit", "status"]);
  const preview = settingPreviewRequestSchema.parse(posts[0].body);
  expect(preview).toMatchObject({
    key: "stored",
    kind: "variable",
    action: "share",
    scope: { kind: "includingFuture" },
  });
  expect(posts[1].body).toEqual({ ...preview, previewRef: "bound" });
  expect(posts[2].body).toEqual({ operationId: preview.operation.operationId });
  expect(JSON.stringify(posts)).not.toContain("private input");
});

it.each(["secret", "managed_profile"] as const)(
  "does not ask for an inverse after a %s replacement",
  async (kind) => {
    const { Wrapper, requests, ctx, item } = setup(kind, "native");
    const { result } = renderHook(() => useItemWrite(ctx, item), {
      wrapper: Wrapper,
    });
    const material =
      kind === "secret"
        ? "updated"
        : {
            attemptId: crypto.randomUUID(),
            authorizationId: crypto.randomUUID(),
          };
    await act(async () => {
      expect(
        await result.current.save(
          {
            action: "replace",
            scope: { kind: "here", environmentId: HOME_ID },
          },
          material,
        ),
      ).toBe(true);
    });
    expect(requests.map((r) => r.url.split("/").at(-1))).toEqual([
      "preview",
      "commit",
      "status",
    ]);
    expect(requests[0].body).not.toHaveProperty("value");
    expect(requests[0].body).not.toHaveProperty("signInAuthorization");
    expect(Object.values(requests[1].body ?? {})).toContainEqual(material);
  },
);

it.each([
  ["native", "put", "updated"],
  ["exception", "onlyHere", "updated"],
  ["here", "replace", "updated"],
  ["here", "replace", null],
] as const)(
  "saves a %s variable with %s and value %j without touching sibling values",
  async (mode, action, input) => {
    const { Wrapper, requests } = setup("variable", mode);
    const original = {
      ...configurationItem({
        kind: "variable",
        key: "DISPLAY",
        os: "any",
        revision: 4,
        value: { value: "old" },
      }),
      storedKey: "stored",
    };
    const value = { value: input };
    const queryKey = ["configuration", HOME_ID, original, value];
    const { result } = renderHook(
      () => {
        const query = useQuery(
          queryOptions<readonly ConfigurationItem[], HostRpcError>({
            queryKey,
            initialData: [original],
            enabled: false,
            queryFn: () => [{ ...original, revision: 5, value }],
          }),
        );
        return useConfigurationItemWrites(query, () => undefined);
      },
      { wrapper: Wrapper },
    );
    await act(async () => {
      await result.current.write({
        kind: "variable",
        key: original.key,
        os: original.os,
        original,
        action: "put",
        value,
      });
    });
    expect(result.current.failure).toBeNull();
    await waitFor(() => expect(result.current.pending).toBeNull());
    expect(result.current.changedAgain).toBeNull();
    const posts = requests.filter((row) => row.method === "POST");
    if (action === "put") {
      expect(nativePut).toHaveBeenCalledWith(
        expect.objectContaining({ key: "stored", revision: 4, value }),
      );
      expect(posts).toHaveLength(0);
      return;
    }
    expect(nativePut).not.toHaveBeenCalled();
    const preview = settingPreviewRequestSchema.parse(posts[0].body);
    expect(preview).toMatchObject({
      kind: "variable",
      key: "stored",
      os: "any",
      itemRevision: "4",
      action,
      scope: { kind: "here", environmentId: HOME_ID },
    });
    expect(posts[0].body).not.toHaveProperty("value");
    expect(posts[1].body).toEqual({
      ...preview,
      previewRef: "bound",
      value: value.value,
    });
    expect(posts[2].body).toEqual({
      operationId: preview.operation.operationId,
    });
  },
);

it.each(["viewer", "native"] as const)(
  "checks Disconnect here for a %s profile without owner-wide retirement rights",
  async (mode) => {
    const { Wrapper, ctx, requests } = setup("managed_profile", mode);
    const profile = teamProviderProfile({
      profileId: "id",
      label: "Work",
      authStatus: "authenticated",
      personNotice: null,
      apiKeyConfigured: false,
    });
    function ReadProfile() {
      const query = useItems(ctx);
      return query.isSuccess ? (
        <>
          <span>{profile.label}</span>
          <ScopedProviderSignIn
            itemKey="stored"
            provider="Claude"
            profile={profile}
          />
        </>
      ) : null;
    }
    render(<ReadProfile />, { wrapper: Wrapper });
    await screen.findByText("Work");
    const button = { name: "Disconnect here" };
    if (mode === "viewer") {
      expect(screen.queryByRole("button", button)).toBeNull();
      return;
    }
    fireEvent.click(screen.getByRole("button", button));
    await waitFor(() =>
      expect(
        requests.find((r) => r.url.endsWith("/commit"))?.body,
      ).toMatchObject({
        kind: "managed_profile",
        action: "retire",
        scope: { kind: "here", environmentId: HOME_ID },
      }),
    );
  },
);

function renderSharedVariable(mode: "fixed" | "restricted") {
  const { Wrapper, requests, item, value } = setup("variable", mode);
  function Editor() {
    const row = () =>
      configurationItem({
        kind: "variable",
        key: item.key,
        os: "any",
        revision: Number(item.itemRevision),
        value: { value: value() },
      });
    const query = useQuery(
      queryOptions<readonly ConfigurationItem[], HostRpcError>({
        queryKey: configurationItemsQueryKey(
          { name: "variables-and-shells", kinds: ["variable", "shell"] },
          HOME_ID,
          "person",
        ),
        initialData: [row()],
        staleTime: Infinity,
        queryFn: () => [row()],
      }),
    );
    const writes = useConfigurationItemWrites(query, () => undefined);
    return (
      <ConfigurationVariableEditor
        items={query.data}
        kind="variable"
        os="any"
        providerId={null}
        writes={writes}
        renderDetails={() => null}
      />
    );
  }
  render(
    <>
      <Editor />
      <Toaster />
    </>,
    { wrapper: Wrapper },
  );
  return requests;
}
function editSharedVariable(mode: "fixed" | "restricted") {
  const requests = renderSharedVariable(mode);
  const field = screen.getByRole("textbox", { name: "Value for stored" });
  fireEvent.change(field, { target: { value: "May" } });
  fireEvent.blur(field);
  return requests;
}

it.each([
  ["Change everywhere it is shared", "replace", "replace"],
  ["Only in Production", "onlyHere", "follow"],
] as const)(
  "reviews a blurred shared variable before %s and previews Undo",
  async (label, action, inverse) => {
    const requests = editSharedVariable(
      action === "replace" ? "fixed" : "restricted",
    );
    const commits = () =>
      requests
        .filter((r) => r.url.endsWith("/commit"))
        .map((r) => settingCommitRequestSchema.parse(r.body));
    const choice = await screen.findByRole("radio", { name: label });
    expect(commits()).toEqual([]);
    expect(screen.getByRole("button", { name: "Review" })).toHaveProperty(
      "disabled",
      true,
    );
    if (action === "onlyHere")
      expect(
        screen.getByRole("radio", { name: "Change everywhere it is shared" }),
      ).toHaveProperty("disabled", true);
    fireEvent.click(choice);
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    const apply = await screen.findByRole("button", { name: "Apply" });
    expect(
      screen.getByText(
        action === "replace"
          ? "Default · Shared value"
          : "Production · Uses a different value",
      ),
    ).toBeTruthy();
    expect(commits()).toEqual([]);
    expect(nativePut).not.toHaveBeenCalled();
    fireEvent.click(apply);
    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(screen.getByText("Saved")).toBeTruthy();
    expect(commits()).toEqual([
      expect.objectContaining({
        action,
        value: "May",
        itemRevision: "4",
        scope:
          action === "replace"
            ? { kind: "fixed", environmentIds: [HOME_ID, sibling] }
            : { kind: "here", environmentId: HOME_ID },
      }),
    ]);
    await screen.findByDisplayValue("May");
    await screen.findByRole("button", { name: "Who gets it" });
    if (action === "onlyHere")
      expect(screen.getByText("Uses a different value here")).toBeTruthy();
    fireEvent.click(undo);
    const restore = await screen.findByRole("button", { name: "Apply" });
    const affected = within(screen.getByRole("dialog"));
    expect(affected.getByText("Production")).toBeTruthy();
    expect(Boolean(affected.queryByText("Default"))).toBe(action === "replace");
    expect(commits()).toHaveLength(1);
    fireEvent.click(restore);
    await waitFor(() => expect(commits()).toHaveLength(2));
    expect(commits()[1]).toMatchObject({
      action: inverse,
      inverseOf: commits()[0].operation.operationId,
      itemRevision: "5",
    });
    expect(commits()[1]).not.toHaveProperty("value");
    expect(commits()[1].scope).toEqual({
      kind: "fixed",
      environmentIds: [HOME_ID, sibling],
    });
    await screen.findByDisplayValue("April");
  },
);

it("discards a cancelled shared edit without writing on blur or unmount", async () => {
  const requests = editSharedVariable("fixed");
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await screen.findByDisplayValue("April");
  cleanup();
  expect(requests.some((r) => r.method === "POST")).toBe(false);
  expect(nativePut).not.toHaveBeenCalled();
});

it("reviews an explicit Unset and lets an exception rejoin through Who gets it", async () => {
  const requests = renderSharedVariable("restricted");
  const action = screen.getByRole("combobox", {
    name: "Value for stored action",
  });
  await userEvent.click(action);
  await userEvent.click(await screen.findByRole("option", { name: "Unset" }));
  fireEvent.blur(action);
  fireEvent.click(
    await screen.findByRole("radio", { name: "Only in Production" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Review" }));
  fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
  await screen.findByText("Uses a different value here");
  fireEvent.click(screen.getByRole("button", { name: "Who gets it" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Use shared value" }),
  );
  await screen.findByDisplayValue("April");
  expect(
    requests.filter((r) => r.url.endsWith("/commit")).map((r) => r.body),
  ).toEqual([
    expect.objectContaining({ action: "onlyHere", value: null }),
    expect.objectContaining({
      action: "follow",
      scope: { kind: "here", environmentId: HOME_ID },
    }),
  ]);
});
