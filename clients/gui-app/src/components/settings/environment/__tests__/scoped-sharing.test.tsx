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
} from "@testing-library/react";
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
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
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
  mode: "native" | "viewer" | "fixed" | "exception" | "here",
) {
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
                : { kind: "fixed", environmentIds: [HOME_ID] },
          },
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
      if (request.url.endsWith("/preview")) {
        const { operation, scope } = settingPreviewRequestSchema.parse(
          request.body,
        );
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
            previousScope: null,
            capabilities,
            before: [],
            after: [],
            conflicts: [],
            inverseOf: null,
          },
        };
      }
      if (request.url.endsWith("/commit")) return {};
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
  return { ctx, item, requests, Wrapper };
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
  ["fixed", "onlyHere", "updated"],
  ["exception", "onlyHere", "updated"],
  ["here", "replace", "updated"],
  ["fixed", "onlyHere", null],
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
  "shows Disconnect here only with permission on a loaded %s profile",
  async (mode) => {
    const { Wrapper, ctx } = setup("managed_profile", mode);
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
    expect(
      Boolean(screen.queryByRole("button", { name: "Disconnect here" })),
    ).toBe(mode === "native");
  },
);
