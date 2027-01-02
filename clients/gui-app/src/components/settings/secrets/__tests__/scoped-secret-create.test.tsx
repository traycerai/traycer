import "../../../../../__tests__/test-browser-apis";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  settingPreviewRequestSchema,
  settingCommitRequestSchema,
} from "@traycer/protocol/environment/settings-codecs";
import type { EnvironmentTransportRequest } from "@traycer-clients/shared/environment/environment-cloud";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  scopedSession,
  HOME_ID,
} from "../../environment/__tests__/scoped-session";
import {
  mountTeamPage,
  poolSource,
  requireTeamHostClient,
  requireTeamEnvironmentAuthnBinding,
  resetTeamPageHarness,
} from "../../environment/__tests__/team-configuration-test-support";
import { secretRowFixture } from "./secret-row-test-support";
import { ScopedSecrets } from "../scoped-secrets";

vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/hooks/environment/use-environment-cloud", async (original) => ({
  ...(await original<
    typeof import("@/hooks/environment/use-environment-cloud")
  >()),
  useEnvironmentCloud: vi.fn(),
}));

const previousAuth = useAuthStore.getState();
const previousPick = useSettingsEnvironmentPickStore.getState();
const path = "/api/v3/environments/" + HOME_ID;
const read = ["read", "readSettings"];
const edit = [...read, "changeSettings"];
const share = [...edit, "shareFrom", "shareInto", "shareWithFuture"];
const value = "typed-token";
const local = {
  kind: "secret",
  key: "STRIPE_KEY",
  os: "any",
  state: "following",
  source: null,
  itemRevision: "32",
};

function mount(
  capabilities: string[],
  list: () => object[],
  failFirstShare: boolean,
) {
  const source = poolSource("editor");
  if (source.kind !== "pool") throw new Error("Expected a pool");
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: HOME_ID },
  });
  let created = false;
  const team = mountTeamPage(
    { ...source, environmentId: HOME_ID },
    {
      "environment.secrets.create": () => {
        created = true;
        return { outcome: "created", secret: secretRowFixture({}) };
      },
    },
  );
  let attempts = 0;
  function answer(request: EnvironmentTransportRequest) {
    const url = new URL(request.url).pathname;
    if (url === path + "/settings") return { items: created ? list() : [] };
    if (url === path + "/settings/preview") {
      const { operation, scope } = settingPreviewRequestSchema.parse(
        request.body,
      );
      return {
        previewRef: "preview",
        preview: {
          operation,
          source: {
            sourceId: "shared",
            version: "1",
            scopeGeneration: "1",
            kind: "secret",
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
    if (url !== path + "/settings/commit")
      throw new Error("Unexpected settings request");
    const {
      operation: { operationId },
    } = settingCommitRequestSchema.parse(request.body);
    attempts += 1;
    if (failFirstShare && attempts === 1)
      return { kind: "stalePreview", changed: ["scope"], operationId };
    return {
      kind: "applied",
      operationId,
      receiptId: "receipt",
      effectIds: [],
    };
  }
  const methods = failFirstShare
    ? ["scoped.item.preview", "scoped.item.commit", "scoped.item.status"]
    : [];
  const { ctx, requests } = scopedSession(
    capabilities,
    ["scoped.item.list", ...methods],
    answer,
  );
  render(<ScopedSecrets ctx={ctx} />, { wrapper: team.Wrapper });
  return {
    requests,
    creates: () =>
      team.cloudRequests.filter(
        (row) =>
          row.method === "POST" &&
          new URL(row.url).pathname === path + "/secrets",
      ),
  };
}

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  useAuthStore.setState(previousAuth, true);
  useSettingsEnvironmentPickStore.setState(previousPick, true);
});

async function save() {
  fireEvent.click(await screen.findByRole("button", { name: "Add secret" }));
  fireEvent.click(await screen.findByTestId("secret-kind-option-api_key"));
  fireEvent.change(await screen.findByTestId("secret-form-name"), {
    target: { value: local.key },
  });
  fireEvent.change(screen.getByTestId("secret-form-value"), {
    target: { value },
  });
  fireEvent.change(screen.getByTestId("secret-form-hosts"), {
    target: { value: "api.stripe.com" },
  });
  fireEvent.click(screen.getByTestId("secret-form-continue"));
  fireEvent.click(await screen.findByTestId("secret-save"));
}

describe("scoped secret creation", () => {
  it("posts the destination-bound value only to the selected environment and opens its refreshed row without share methods", async () => {
    const { requests, creates } = mount(
      edit,
      () => [{ ...local, key: "ANOTHER_KEY" }, local],
      false,
    );
    await save();
    await screen.findByTestId("environment-secret-details");
    expect(
      screen.getByRole("button", {
        name: "Details for " + local.key,
        expanded: true,
      }),
    ).not.toBeNull();
    expect(creates().map((row) => row.body)).toMatchObject([
      { name: local.key, value, hosts: ["api.stripe.com"] },
    ]);
    expect(requests.map((row) => row.method)).toEqual(["GET", "GET"]);
    expect(screen.queryByRole("button", { name: "Who gets it" })).toBeNull();
  });

  it("retries a missing exact address by rereading settings without creating again", async () => {
    let visible = false;
    const { creates } = mount(
      edit,
      () =>
        visible
          ? [local]
          : [
              { ...local, key: "STRIPE_KEY_2" },
              { ...local, kind: "variable" },
              { ...local, os: "linux" },
            ],
      false,
    );
    await save();
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.queryByTestId("environment-secret-details")).toBeNull();
    visible = true;
    fireEvent.click(retry);
    await screen.findByTestId("environment-secret-details");
    expect(creates()).toHaveLength(1);
  });

  it("reviews the saved revision and retries a failed share without sending the value or creating twice", async () => {
    const { requests, creates } = mount(share, () => [local], true);
    await save();
    fireEvent.click(await screen.findByRole("button", { name: "Who gets it" }));
    fireEvent.click(
      screen.getByRole("radio", { name: "Every environment in Acme" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
    await screen.findByRole("button", { name: "Who gets it" });
    expect(screen.queryByRole("alert")).toBeNull();
    const writes = requests.filter((row) => row.method === "POST");
    expect(writes.map((row) => new URL(row.url).pathname)).toEqual(
      ["preview", "commit", "preview", "commit"].map(
        (action) => path + "/settings/" + action,
      ),
    );
    for (const row of writes)
      expect(row.body).toMatchObject({
        kind: "secret",
        key: local.key,
        os: "any",
        itemRevision: local.itemRevision,
        action: "share",
        scope: { kind: "includingFuture" },
      });
    expect(writes[3].body).toMatchObject({
      ...settingPreviewRequestSchema.parse(writes[2].body),
      previewRef: "preview",
    });
    expect(JSON.stringify(requests)).not.toContain(value);
    expect(creates()).toHaveLength(1);
  });

  it("withholds Add without changeSettings even when sharing is available", async () => {
    mount([...read, "shareFrom", "shareInto"], () => [], true);
    await screen.findByText("No secrets.");
    expect(screen.queryByRole("button", { name: "Add secret" })).toBeNull();
  });
});
