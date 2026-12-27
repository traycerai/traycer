import {
  queueHostMocks,
  installVirtualLayout,
  makeQueueOverride,
  mountRealEditorsQueue,
  holdEditorRequest,
} from "./hosts-save-and-next-queue-test-support";
import { afterEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  configurationItem,
  resetTeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";

describe("Save and next queue", () => {
  let restoreVirtual: (() => void) | null = null;

  afterEach(() => {
    cleanup();
    restoreVirtual?.();
    restoreVirtual = null;
    queueHostMocks.hosts = [];
    useHostsPageStore.getState().reset();
    useSettingsHostScopeStore.getState().reset();
    resetTeamPageHarness();
  });

  it("keeps the pre-save next host when A drops out of Differs, and aborts late advance on manual reselection or view change", async () => {
    const scrollTops: number[] = [];
    restoreVirtual = installVirtualLayout(scrollTops);
    const user = userEvent.setup();
    let holdHostId: string | null = null;
    let releaseHeldPut: (() => void) | null = null;

    const { harness } = await mountRealEditorsQueue({
      hosts: [
        { hostId: "host-a", label: "Alpha", platform: "linux" },
        { hostId: "host-b", label: "Beta", platform: "linux" },
        { hostId: "host-c", label: "Gamma", platform: "linux" },
        { hostId: "host-d", label: "Delta", platform: "linux" },
      ],
      items: [
        configurationItem({
          kind: "variable",
          key: "NODE_ENV",
          os: "any",
          value: { value: "production" },
          revision: 1,
        }),
      ],
      initialOverrides: {
        "host-a": [
          makeQueueOverride({
            hostId: "host-a",
            kind: "variable",
            key: "NODE_ENV",
            value: "alpha-diff",
            revision: "1",
          }),
        ],
        "host-b": [
          makeQueueOverride({
            hostId: "host-b",
            kind: "variable",
            key: "NODE_ENV",
            value: "beta-diff",
            revision: "1",
          }),
        ],
        "host-c": [
          makeQueueOverride({
            hostId: "host-c",
            kind: "variable",
            key: "NODE_ENV",
            value: "gamma-diff",
            revision: "1",
          }),
        ],
        "host-d": [
          makeQueueOverride({
            hostId: "host-d",
            kind: "variable",
            key: "NODE_ENV",
            value: "delta-diff",
            revision: "1",
          }),
        ],
      },
      initialQuery: "",
      initialDiffers: true,
      initialTab: "variables",
      initialProviderId: null,
      initialSegment: null,
      onPut: async ({ hostId, body, setHostOverrides }) => {
        if (holdHostId === hostId) {
          const gate = holdEditorRequest();
          releaseHeldPut = gate.resolve;
          await gate.promise;
        }
        if (hostId === "host-a" && body.value.value === "production") {
          // Simulate host-a matching Personal and dropping out of summary differences.
          setHostOverrides("host-a", []);
          return jsonEnvironmentAnswer({
            override: makeQueueOverride({
              hostId: "host-a",
              kind: "variable",
              key: body.key,
              value: body.value.value,
              revision: "2",
            }),
          });
        }
        const saved = makeQueueOverride({
          hostId,
          kind: "variable",
          key: body.key,
          value: body.value.value,
          revision: String((Number(body.revision ?? "0") || 0) + 1),
        });
        setHostOverrides(hostId, [saved]);
        return jsonEnvironmentAnswer({ override: saved });
      },
    });

    // 1. Alpha drops out of Differs on save and still advances to pre-save Beta.
    const alphaInput = await screen.findByLabelText(
      "Value for NODE_ENV on Alpha",
    );
    await user.clear(alphaInput);
    await user.type(alphaInput, "production");
    await user.click(await screen.findByTestId("hosts-save-and-next"));

    const betaInput = await screen.findByLabelText(
      "Value for NODE_ENV on Beta",
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(betaInput);
    });
    if (!(betaInput instanceof HTMLInputElement)) {
      throw new Error("expected HTMLInputElement on Beta");
    }
    expect(betaInput.value).toBe("beta-diff");
    expect(betaInput.selectionStart).toBe(0);
    expect(betaInput.selectionEnd).toBe("beta-diff".length);

    // 2. On Beta (aimed at Gamma), hold Beta's PUT, manually click Delta (not Gamma!),
    // focus Delta's input, and release: stays on Delta with focus preserved through settlement.
    holdHostId = "host-b";
    releaseHeldPut = null;
    await user.clear(betaInput);
    await user.type(betaInput, "beta-held-1");
    const betaSaveNext = await screen.findByTestId("hosts-save-and-next");
    expect(betaSaveNext.textContent).toContain("Gamma");
    await user.click(betaSaveNext);
    await waitFor(() => {
      expect(releaseHeldPut).not.toBeNull();
    });

    await user.click(screen.getByTestId("hosts-list-row-host-d"));
    const deltaInput = await screen.findByLabelText(
      "Value for NODE_ENV on Delta",
    );
    deltaInput.focus();

    await act(async () => {
      releaseHeldPut?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(screen.getByLabelText("Value for NODE_ENV on Delta")).toBe(
      deltaInput,
    );
    expect(document.activeElement).toBe(deltaInput);
    expect(screen.queryByLabelText("Value for NODE_ENV on Gamma")).toBeNull();

    // 3. Hold Beta's PUT aimed at Gamma, click Delta then click Beta again, then release.
    await user.click(screen.getByTestId("hosts-list-row-host-b"));
    const betaInput2 = await screen.findByLabelText(
      "Value for NODE_ENV on Beta",
    );
    releaseHeldPut = null;
    await user.clear(betaInput2);
    await user.type(betaInput2, "beta-held-2");
    await user.click(await screen.findByTestId("hosts-save-and-next"));
    await waitFor(() => {
      expect(releaseHeldPut).not.toBeNull();
    });

    await user.click(screen.getByTestId("hosts-list-row-host-d"));
    await screen.findByLabelText("Value for NODE_ENV on Delta");
    await user.click(screen.getByTestId("hosts-list-row-host-b"));
    const betaReturned = await screen.findByLabelText(
      "Value for NODE_ENV on Beta",
    );

    await act(async () => {
      releaseHeldPut?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    await waitFor(() => {
      expect(betaReturned).toHaveProperty("value", "beta-held-2");
    });
    expect(screen.queryByLabelText("Value for NODE_ENV on Gamma")).toBeNull();

    // 4. Hold Beta's PUT aimed at Gamma, switch Beta to Overview tab, then release.
    releaseHeldPut = null;
    await user.clear(betaReturned);
    await user.type(betaReturned, "beta-held-3");
    await user.click(await screen.findByTestId("hosts-save-and-next"));
    await waitFor(() => {
      expect(releaseHeldPut).not.toBeNull();
    });

    await user.click(screen.getByTestId("host-overview-tab-overview"));
    expect(
      screen
        .getByTestId("host-overview-tab-panel-overview")
        .getAttribute("data-state"),
    ).toBe("active");

    await act(async () => {
      releaseHeldPut?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(
      screen
        .getByTestId("host-overview-tab-panel-overview")
        .getAttribute("data-state"),
    ).toBe("active");
    expect(screen.queryByLabelText("Value for NODE_ENV on Gamma")).toBeNull();
  });

  it("cancels both a pending advance and a pending arrival focus when search is edited nonempty to nonempty", async () => {
    const scrollTops: number[] = [];
    restoreVirtual = installVirtualLayout(scrollTops);
    const user = userEvent.setup();
    let holdPut = true;
    let releasePut: (() => void) | null = null;

    const { harness, getHostOverrides } = await mountRealEditorsQueue({
      hosts: [
        { hostId: "host-a", label: "runner-alpha", platform: "linux" },
        { hostId: "host-b", label: "runner-beta", platform: "linux" },
      ],
      items: [
        configurationItem({
          kind: "variable",
          key: "NODE_ENV",
          os: "any",
          value: { value: "production" },
          revision: 1,
        }),
      ],
      initialOverrides: {
        "host-a": [],
        "host-b": [
          makeQueueOverride({
            hostId: "host-b",
            kind: "variable",
            key: "NODE_ENV",
            value: "beta-override",
            revision: "1",
          }),
        ],
      },
      initialQuery: "runner-",
      initialDiffers: false,
      initialTab: "variables",
      initialProviderId: null,
      initialSegment: null,
      onPut: async ({ hostId, body, setHostOverrides }) => {
        if (holdPut) {
          const gate = holdEditorRequest();
          releasePut = gate.resolve;
          await gate.promise;
        }
        const saved = makeQueueOverride({
          hostId,
          kind: "variable",
          key: body.key,
          value: body.value.value,
          revision: String((Number(body.revision ?? "0") || 0) + 1),
        });
        setHostOverrides(hostId, [saved]);
        return jsonEnvironmentAnswer({ override: saved });
      },
    });

    // 1. Held PUT: edit search "runner-" -> "runner" (both hosts still match).
    const alphaInput = await screen.findByLabelText(
      "Value for NODE_ENV on runner-alpha",
    );
    await user.clear(alphaInput);
    await user.type(alphaInput, "alpha-held");
    const saveNext1 = await screen.findByTestId("hosts-save-and-next");
    expect(saveNext1.textContent).toContain("runner-beta");
    await user.click(saveNext1);
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });

    const searchInput = screen.getByTestId("hosts-search-input");
    await user.click(searchInput);
    await user.keyboard("{Backspace}");
    expect(searchInput).toHaveProperty("value", "runner");
    expect(screen.getByTestId("hosts-list-row-host-a")).toBeTruthy();
    expect(screen.getByTestId("hosts-list-row-host-b")).toBeTruthy();
    expect(document.activeElement).toBe(searchInput);

    await act(async () => {
      releasePut?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    await waitFor(() => {
      expect(
        screen.getByLabelText("Value for NODE_ENV on runner-alpha"),
      ).toHaveProperty("value", "alpha-held");
    });
    expect(
      screen.queryByLabelText("Value for NODE_ENV on runner-beta"),
    ).toBeNull();
    expect(document.activeElement).toBe(searchInput);

    // 2. Held destination GET: Beta is selected, then search is edited "runner-" -> "runner".
    await user.type(searchInput, "-");
    expect(searchInput).toHaveProperty("value", "runner-");

    let releaseBetaGet: (() => void) | null = null;
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      async (request) => {
        const url = new URL(request.url);
        const hostId = url.searchParams.get("hostId") ?? "";
        if (hostId === "host-b") {
          const gate = holdEditorRequest();
          releaseBetaGet = gate.resolve;
          await gate.promise;
        }
        return jsonEnvironmentAnswer({
          overrides: getHostOverrides(hostId),
        });
      },
    );

    holdPut = false;
    const alphaInput2 = screen.getByLabelText(
      "Value for NODE_ENV on runner-alpha",
    );
    await user.clear(alphaInput2);
    await user.type(alphaInput2, "alpha-phase-2");
    await user.click(await screen.findByTestId("hosts-save-and-next"));
    await waitFor(() => {
      expect(releaseBetaGet).not.toBeNull();
    });

    const searchAfterAdvance = screen.getByTestId("hosts-search-input");
    await user.click(searchAfterAdvance);
    await user.keyboard("{Backspace}");
    expect(searchAfterAdvance).toHaveProperty("value", "runner");
    expect(screen.getByTestId("hosts-list-row-host-a")).toBeTruthy();
    expect(screen.getByTestId("hosts-list-row-host-b")).toBeTruthy();
    expect(document.activeElement).toBe(searchAfterAdvance);

    await act(async () => {
      releaseBetaGet?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(
        screen.getByLabelText("Value for NODE_ENV on runner-beta"),
      ).toHaveProperty("value", "beta-override");
    });
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    expect(document.activeElement).toBe(searchAfterAdvance);
  });

  it("expires Saved on H on filter clear or change, including late saves from an old filter, without dropping drafts or errors", async () => {
    const scrollTops: number[] = [];
    restoreVirtual = installVirtualLayout(scrollTops);
    const user = userEvent.setup();
    let holdNextPut = false;
    let releasePut: (() => void) | null = null;

    const { harness } = await mountRealEditorsQueue({
      hosts: [
        { hostId: "host-a", label: "Alpha", platform: "linux" },
        { hostId: "host-b", label: "Beta", platform: "linux" },
        { hostId: "host-c", label: "Gamma", platform: "linux" },
        { hostId: "host-d", label: "Delta", platform: "linux" },
        { hostId: "host-e", label: "Echo", platform: "linux" },
        { hostId: "host-f", label: "Foxtrot", platform: "linux" },
        { hostId: "host-g", label: "Golf", platform: "linux" },
        { hostId: "host-h", label: "Hotel", platform: "linux" },
        { hostId: "host-i", label: "India", platform: "linux" },
      ],
      items: [
        configurationItem({
          kind: "variable",
          key: "DB_HOST",
          os: "any",
          value: { value: "db.internal" },
          revision: 1,
        }),
        configurationItem({
          kind: "variable",
          key: "NODE_ENV",
          os: "any",
          value: { value: "production" },
          revision: 1,
        }),
      ],
      initialOverrides: {
        "host-a": [],
        "host-b": [],
        "host-c": [],
        "host-d": [],
        "host-e": [],
        "host-f": [],
        "host-g": [],
        "host-h": [],
        "host-i": [],
      },
      initialQuery: "Alpha",
      initialDiffers: false,
      initialTab: "variables",
      initialProviderId: null,
      initialSegment: null,
      onPut: async ({
        hostId,
        kind,
        body,
        setHostOverrides,
        getHostOverrides,
      }) => {
        if (holdNextPut) {
          const gate = holdEditorRequest();
          releasePut = gate.resolve;
          await gate.promise;
        }
        const existing = getHostOverrides(hostId).filter(
          (row) => !(row.kind === kind && row.key === body.key),
        );
        const saved = makeQueueOverride({
          hostId,
          kind: kind === "host_variable" ? "host_variable" : "variable",
          key: body.key,
          value: body.value.value,
          revision: String((Number(body.revision ?? "0") || 0) + 1),
        });
        setHostOverrides(hostId, [...existing, saved]);
        return jsonEnvironmentAnswer({ override: saved });
      },
    });

    // Leave DB_HOST dirty, save NODE_ENV on Alpha in the Alpha-only filter.
    const dbInput = await screen.findByLabelText("Value for DB_HOST on Alpha");
    await user.clear(dbInput);
    await user.type(dbInput, "db.unsaved");

    const nodeInput = await screen.findByLabelText(
      "Value for NODE_ENV on Alpha",
    );
    await user.clear(nodeInput);
    await user.type(nodeInput, "staging-a");
    const nodeRow = nodeInput.closest("li");
    if (nodeRow === null) throw new Error("missing NODE_ENV row");
    await user.click(
      within(nodeRow).getByRole("button", { name: /^Save for / }),
    );
    await waitFor(() => {
      expect(screen.getByText("Saved on Alpha")).toBeTruthy();
    });

    // Clear search: badge expires, unrelated dirty draft stays intact.
    const searchInput = screen.getByTestId("hosts-search-input");
    await user.clear(searchInput);
    expect(screen.queryByText("Saved on Alpha")).toBeNull();
    expect(screen.getByLabelText("Value for DB_HOST on Alpha")).toHaveProperty(
      "value",
      "db.unsaved",
    );

    // Search "a" (matches Alpha and Beta with Alpha still selected): stale badge does NOT reappear.
    await user.type(searchInput, "a");
    expect(screen.queryByText("Saved on Alpha")).toBeNull();
    expect(screen.getByLabelText("Value for DB_HOST on Alpha")).toHaveProperty(
      "value",
      "db.unsaved",
    );

    // Late save started in Alpha-only filter must not show Saved on Alpha after switching filter to "a".
    await user.clear(searchInput);
    await user.type(searchInput, "Alpha");
    await user.clear(nodeInput);
    await user.type(nodeInput, "staging-late");
    holdNextPut = true;
    releasePut = null;
    await user.click(
      within(nodeRow).getByRole("button", { name: /^Save for / }),
    );
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });

    await user.clear(searchInput);
    await user.type(searchInput, "a");
    await act(async () => {
      releasePut?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(screen.queryByText("Saved on Alpha")).toBeNull();
  });

  it("locks submitted add forms while pending and clears add errors on correction in Variables and provider Env", async () => {
    const scrollTops: number[] = [];
    restoreVirtual = installVirtualLayout(scrollTops);
    const user = userEvent.setup();
    let putMode: "409" | "403" | "ok" = "409";
    let releasePut: (() => void) | null = null;

    const { harness } = await mountRealEditorsQueue({
      hosts: [
        { hostId: "host-a", label: "Alpha", platform: "linux" },
        { hostId: "host-b", label: "Beta", platform: "linux" },
      ],
      items: [],
      initialOverrides: { "host-a": [], "host-b": [] },
      initialQuery: "a",
      initialDiffers: false,
      initialTab: "variables",
      initialProviderId: "codex",
      initialSegment: null,
      onPut: async ({
        hostId,
        kind,
        body,
        setHostOverrides,
        getHostOverrides,
      }) => {
        const gate = holdEditorRequest();
        releasePut = gate.resolve;
        await gate.promise;
        if (putMode === "409") {
          return {
            status: 409,
            text: JSON.stringify({ code: "revision_conflict", current: null }),
          };
        }
        if (putMode === "403") {
          return {
            status: 403,
            text: JSON.stringify({ error: "Forbidden add" }),
          };
        }
        const saved = makeQueueOverride({
          hostId,
          kind:
            kind === "host_env_override"
              ? "host_env_override"
              : "host_variable",
          key: body.key,
          value: body.value.value,
          revision: "1",
        });
        setHostOverrides(hostId, [...getHostOverrides(hostId), saved]);
        return jsonEnvironmentAnswer({ override: saved });
      },
    });

    // 1. HostVariablesTab add form: locked while pending, delayed refusal, correction, delayed success.
    await user.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    const varNameInput = screen.getByLabelText("New variable name");
    const varValInput = screen.getByLabelText("Value");
    await user.type(varNameInput, "ADD_ONE");
    await user.type(varValInput, "val-1");

    releasePut = null;
    await user.click(screen.getByRole("button", { name: "Apply variable" }));
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });
    expect(varNameInput).toHaveProperty("disabled", true);
    expect(varValInput).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: "Apply variable" }),
    ).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: "Discard variable" }),
    ).toHaveProperty("disabled", true);

    await act(async () => {
      releasePut?.();
      await Promise.resolve();
    });
    expect(
      await screen.findByText("Changed by another member a moment ago"),
    ).toBeTruthy();
    expect(varNameInput).toHaveProperty("disabled", false);
    expect(varNameInput).toHaveProperty("value", "ADD_ONE");

    await user.type(varNameInput, "_FIXED");
    expect(
      screen.queryByText("Changed by another member a moment ago"),
    ).toBeNull();

    putMode = "ok";
    releasePut = null;
    await user.click(screen.getByRole("button", { name: "Apply variable" }));
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });
    expect(varNameInput).toHaveProperty("disabled", true);
    await act(async () => {
      releasePut?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(
      await screen.findByLabelText("Value for ADD_ONE_FIXED on Alpha"),
    ).toBeTruthy();

    // 2. HostEnvSegment add form: locked while pending, delayed refusal, correction, delayed success.
    await user.click(
      within(screen.getByTestId("host-overview-tab-panel-variables")).getByRole(
        "button",
        { name: "Providers" },
      ),
    );
    await user.click(await screen.findByTestId("host-provider-segment-env"));
    const envSegment = await screen.findByTestId("host-env-segment");
    await user.click(
      within(envSegment).getByRole("button", { name: "Add a variable" }),
    );
    const envNameInput = within(envSegment).getByLabelText("New variable name");
    const envValInput = within(envSegment).getByLabelText("Value");
    await user.type(envNameInput, "ENV_ONE");
    await user.type(envValInput, "env-val-1");

    putMode = "403";
    releasePut = null;
    await user.click(
      within(envSegment).getByRole("button", { name: "Apply variable" }),
    );
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });
    expect(envNameInput).toHaveProperty("disabled", true);
    expect(envValInput).toHaveProperty("disabled", true);
    expect(
      within(envSegment).getByRole("button", { name: "Apply variable" }),
    ).toHaveProperty("disabled", true);
    expect(
      within(envSegment).getByRole("button", { name: "Discard variable" }),
    ).toHaveProperty("disabled", true);

    await act(async () => {
      releasePut?.();
      await Promise.resolve();
    });
    expect(
      await within(envSegment).findByText(
        "You no longer have access to change these settings.",
      ),
    ).toBeTruthy();
    expect(envNameInput).toHaveProperty("disabled", false);
    expect(envNameInput).toHaveProperty("value", "ENV_ONE");

    await user.type(envNameInput, "_FIXED");
    expect(
      within(envSegment).queryByText(
        "You no longer have access to change these settings.",
      ),
    ).toBeNull();

    putMode = "ok";
    releasePut = null;
    await user.click(
      within(envSegment).getByRole("button", { name: "Apply variable" }),
    );
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });
    expect(envNameInput).toHaveProperty("disabled", true);
    await act(async () => {
      releasePut?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(
      await within(envSegment).findByLabelText(
        "Value for ENV_ONE_FIXED on Alpha",
      ),
    ).toBeTruthy();
  });

  it("surfaces safe feedback without raw values on 403, 409, and offline failures in Variables and provider Env, clearing only on correction, success, or scope change", async () => {
    const scrollTops: number[] = [];
    restoreVirtual = installVirtualLayout(scrollTops);
    const user = userEvent.setup();
    let mode: "409" | "403" | "offline" | "ok" = "409";
    let attempts = 0;

    await mountRealEditorsQueue({
      hosts: [
        { hostId: "host-a", label: "Alpha", platform: "linux" },
        { hostId: "host-b", label: "Beta", platform: "linux" },
      ],
      items: [
        configurationItem({
          kind: "variable",
          key: "NODE_ENV",
          os: "any",
          value: { value: "production" },
          revision: 1,
        }),
        configurationItem({
          kind: "env_override",
          key: "codex:OPENAI_BASE_URL",
          os: "any",
          value: { value: "https://api.openai.com/v1" },
          revision: 1,
        }),
      ],
      initialOverrides: { "host-a": [], "host-b": [] },
      initialQuery: "a",
      initialDiffers: false,
      initialTab: "variables",
      initialProviderId: "codex",
      initialSegment: null,
      onPut: ({ hostId, kind, body, setHostOverrides }) => {
        attempts += 1;
        if (mode === "409") {
          return Promise.resolve({
            status: 409,
            text: JSON.stringify({ code: "revision_conflict", current: null }),
          });
        }
        if (mode === "403") {
          return Promise.resolve({
            status: 403,
            text: JSON.stringify({ error: "Forbidden secret-canary-771" }),
          });
        }
        if (mode === "offline") {
          return Promise.reject(new Error("ECONNREFUSED secret-canary-772"));
        }
        const overrideKind =
          kind === "env_override" ? "env_override" : "variable";
        const saved = makeQueueOverride({
          hostId,
          kind: overrideKind,
          key: body.key,
          value: body.value.value,
          revision: "2",
        });
        setHostOverrides(hostId, [saved]);
        return Promise.resolve(jsonEnvironmentAnswer({ override: saved }));
      },
    });

    // 1. 409 on HostVariablesTab: no advance, draft retained, safe conflict notice, clears on edit.
    const varInput = await screen.findByLabelText(
      "Value for NODE_ENV on Alpha",
    );
    await user.clear(varInput);
    await user.type(varInput, "secret-canary-771");
    await user.click(await screen.findByTestId("hosts-save-and-next"));

    expect(
      await screen.findByText("Changed by another member a moment ago"),
    ).toBeTruthy();
    expect(attempts).toBe(1);
    expect(varInput).toHaveProperty("value", "secret-canary-771");
    expect(document.body.textContent).not.toContain("secret-canary-771");
    expect(screen.queryByLabelText("Value for NODE_ENV on Beta")).toBeNull();

    // Correction clears 409 feedback.
    await user.type(varInput, "x");
    expect(
      screen.queryByText("Changed by another member a moment ago"),
    ).toBeNull();

    // 2. 403 on HostVariablesTab: safe forbidden notice without raw values, clears on subsequent success.
    mode = "403";
    await user.click(await screen.findByTestId("hosts-save-and-next"));
    expect(
      await screen.findByText(
        "You no longer have access to change these settings.",
      ),
    ).toBeTruthy();
    expect(attempts).toBe(2);
    expect(varInput).toHaveProperty("value", "secret-canary-771x");
    expect(document.body.textContent).not.toContain("secret-canary-771");

    mode = "ok";
    await user.click(screen.getByRole("button", { name: /^Save for / }));
    await waitFor(() => {
      expect(
        screen.queryByText(
          "You no longer have access to change these settings.",
        ),
      ).toBeNull();
    });

    // 3. Offline failure on HostEnvSegment: safe connection notice without raw error/draft, clears on scope change.
    await user.click(
      within(screen.getByTestId("host-overview-tab-panel-variables")).getByRole(
        "button",
        { name: "Providers" },
      ),
    );
    await user.click(await screen.findByTestId("host-provider-segment-env"));
    const envInput = await screen.findByLabelText(
      "Value for OPENAI_BASE_URL on Alpha",
    );
    await user.clear(envInput);
    await user.type(envInput, "secret-canary-772");

    mode = "offline";
    envInput.focus();
    fireEvent.keyDown(envInput, { key: "ArrowDown", altKey: true });

    expect(await screen.findByText("Connect to manage settings.")).toBeTruthy();
    expect(attempts).toBe(4);
    expect(envInput).toHaveProperty("value", "secret-canary-772");
    expect(document.body.textContent).not.toContain("secret-canary-772");
    expect(document.body.textContent).not.toContain("ECONNREFUSED");
    expect(
      screen.queryByLabelText("Value for OPENAI_BASE_URL on Beta"),
    ).toBeNull();

    // Switching host clears the scope's feedback.
    await user.click(screen.getByTestId("hosts-list-row-host-b"));
    await screen.findByLabelText("Value for OPENAI_BASE_URL on Beta");
    expect(screen.queryByText("Connect to manage settings.")).toBeNull();
  });
});
