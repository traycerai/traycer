import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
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
import { useItemWrite } from "../scoped-items";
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
const previous = useAuthStore.getState();
afterEach(() => {
  cleanup();
  useAuthStore.setState(previous, true);
});

function setup(kind: "variable" | "managed_profile" | "secret") {
  const source = poolSource("editor");
  if (source.kind !== "pool") throw new Error("Expected a pool");
  const current = { ...source, environmentId: HOME_ID };
  const capabilities = [
    "read",
    "readSettings",
    "changeSettings",
    "shareFrom",
    "shareInto",
    "shareWithFuture",
  ];
  const item = {
    kind,
    key: "stored",
    os: "any",
    itemRevision: "4",
    state: "following" as const,
    source: null,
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
            source: {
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
  const { Wrapper, requests } = setup("variable");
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
    const { Wrapper, requests, ctx, item } = setup(kind);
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
