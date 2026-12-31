import { QueryClient } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { vi } from "vitest";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  useFallbackModelCatalogues,
  useFallbackModelLabels,
} from "@/components/chat/fallback/fallback-identity";
import { ChatOpencodeLineContext } from "@/hooks/harnesses/chat-opencode-line-context";

// Isolate label mapping for the retry row and settled card. Mock both RPC
// hooks to avoid live transport and a QueryClientProvider.
/** Catalogue fields used to decide whether a harness has settled. */
interface HarnessSettledRow {
  readonly id: string;
  readonly available: boolean;
  // A user can disable an available harness. Both fields affect filtering.
  readonly enabled: boolean;
  readonly availabilityPending: boolean;
  readonly error: string | null;
  readonly lastSettledAvailable: boolean | null;
}

const harnessesData = vi.hoisted(() => ({
  value: undefined as
    | { readonly harnesses: ReadonlyArray<HarnessSettledRow> }
    | undefined,
}));

const harnessesQueryState = vi.hoisted(() => ({
  isPending: false,
  isError: false,
}));

const modelsByHarness = vi.hoisted(() => ({
  value: new Map<string, ReadonlyArray<{ slug: string; label: string }>>(),
}));

// Leave merged reads off by default to exercise the single-account path.
const merged = vi.hoisted(() => ({
  supported: false,
  accountsPending: 0,
  byHarness: new Map<string, ReadonlyArray<GuiAgentModelOption>>(),
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => merged.supported,
}));

const hostQueriesCalls = vi.hoisted(() => ({
  requests: [] as ReadonlyArray<{
    readonly params: {
      readonly harnessId: string;
      readonly workingDirectory: string | null;
    };
  }>,
}));

// Settle model reads by default to isolate availability.
const modelsSettled = vi.hoisted(() => ({ value: true }));

// An undialable host disables reads. An errored harness read can still poll.
const hostCanExecute = vi.hoisted(() => ({ value: true }));

// Even when isReady is true, canExecute needs a non-null client.
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: (client: unknown) => {
    const hasRpcEndpoint = client !== null && hostCanExecute.value;
    const isReady = hostCanExecute.value;
    return {
      hostId: hasRpcEndpoint ? "host-1" : null,
      requestContextUserId: hasRpcEndpoint ? "user-1" : null,
      isReady,
      hasRpcEndpoint,
      canExecute: isReady && hasRpcEndpoint,
    };
  },
}));

vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQueryForClient: (
    _client: unknown,
    activity: { readonly enabled: boolean },
  ) => ({
    // A disabled surface must see no data from this mock.
    data: activity.enabled ? harnessesData.value : undefined,
    isPending: activity.enabled ? harnessesQueryState.isPending : false,
    isError: activity.enabled ? harnessesQueryState.isError : false,
  }),
}));

vi.mock("@/hooks/host/use-host-queries", () => ({
  useHostQueries: (args: {
    readonly requests: ReadonlyArray<{
      readonly method: string;
      readonly params: {
        readonly harnessId: string;
        readonly workingDirectory: string | null;
      };
    }>;
    // Invoke production's combine callback to exercise the projection.
    readonly combine?: (
      results: ReadonlyArray<{
        readonly data: {
          readonly models: ReadonlyArray<{ slug: string; label: string }>;
        };
      }>,
    ) => unknown;
  }) => {
    hostQueriesCalls.requests = args.requests;
    const results = args.requests.map((request) => ({
      data:
        request.method === "agent.gui.listProviderModels"
          ? {
              models: merged.byHarness.get(request.params.harnessId) ?? [],
              accountsPending: merged.accountsPending,
            }
          : {
              models: modelsByHarness.value.get(request.params.harnessId) ?? [],
            },
      isPending: !modelsSettled.value,
      isError: false,
      // An enabled model query without success or error can still be pending.
      isSuccess: modelsSettled.value,
    }));
    return args.combine === undefined ? results : args.combine(results);
  },
}));

function modelOption(
  harnessId: string,
  slug: string,
  label: string,
): GuiAgentModelOption {
  return {
    harnessId: harnessId as GuiAgentModelOption["harnessId"],
    slug,
    label,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata: {},
  };
}

function settledRow(
  id: string,
  available: boolean,
  overrides: {
    readonly enabled: boolean;
    readonly availabilityPending: boolean;
    readonly error: string | null;
    readonly lastSettledAvailable: boolean | null;
  },
): HarnessSettledRow {
  return {
    id,
    available,
    enabled: overrides.enabled,
    availabilityPending: overrides.availabilityPending,
    error: overrides.error,
    lastSettledAvailable: overrides.lastSettledAvailable,
  };
}

const SETTLED_TRUE = {
  enabled: true,
  availabilityPending: false,
  error: null,
  lastSettledAvailable: true,
} as const;

// Supply the client for canExecute. The mocked hooks never dial it.
const HOST_SPINE: HostClient<HostRpcRegistry> = new HostClient<HostRpcRegistry>(
  {
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      handlers: {},
      requestId: () => "request-unused",
    }),
  },
);

describe("useFallbackModelLabels", () => {
  beforeEach(() => {
    harnessesQueryState.isPending = false;
    harnessesQueryState.isError = false;
    modelsSettled.value = true;
    // Reset readiness so a frozen host cannot mask a pending catalogue.
    hostCanExecute.value = true;
    harnessesData.value = {
      harnesses: [
        settledRow("claude", true, SETTLED_TRUE),
        settledRow("codex", false, {
          enabled: true,
          availabilityPending: false,
          error: null,
          lastSettledAvailable: false,
        }),
      ],
    };
    modelsByHarness.value = new Map([
      [
        "claude",
        [modelOption("claude", "claude-fable-5-1[1m]", "Claude Fable")],
      ],
    ]);
    hostQueriesCalls.requests = [];
  });

  it("resolves a slug present in the catalogue to its label, matching case-insensitively", () => {
    const { result } = renderHook(() =>
      useFallbackModelLabels(HOST_SPINE, ["claude"], true),
    );
    expect(result.current("claude", "CLAUDE-FABLE-5-1[1M]")).toBe(
      "Claude Fable",
    );
    expect(result.current("claude", "claude-fable-5-1[1m]")).toBe(
      "Claude Fable",
    );
  });

  it("renders the slug unchanged when the catalogue has no matching entry", () => {
    const { result } = renderHook(() =>
      useFallbackModelLabels(HOST_SPINE, ["claude"], true),
    );
    expect(result.current("claude", "claude-opus-5")).toBe("claude-opus-5");
  });

  it("issues no model query for a harness the catalogue reports unavailable, and degrades to the slug", () => {
    const { result } = renderHook(() =>
      useFallbackModelLabels(HOST_SPINE, ["claude", "codex"], true),
    );
    expect(hostQueriesCalls.requests.map((r) => r.params.harnessId)).toEqual([
      "claude",
    ]);
    expect(result.current("codex", "gpt-5")).toBe("gpt-5");
  });

  it("issues no model query for a harness that is available but DISABLED, and degrades to the slug", () => {
    harnessesData.value = {
      harnesses: [
        settledRow("claude", true, SETTLED_TRUE),
        // Reachable but disabled by the user.
        settledRow("codex", true, {
          enabled: false,
          availabilityPending: false,
          error: null,
          lastSettledAvailable: false,
        }),
      ],
    };

    const { result } = renderHook(() =>
      useFallbackModelLabels(HOST_SPINE, ["claude", "codex"], true),
    );

    // A failed query for a disabled harness could retry on every mount.
    expect(hostQueriesCalls.requests.map((r) => r.params.harnessId)).toEqual([
      "claude",
    ]);
    expect(result.current("codex", "gpt-5")).toBe("gpt-5");
    expect(result.current("claude", "claude-fable-5-1[1m]")).toBe(
      "Claude Fable",
    );
  });

  it("reports a disabled harness as SETTLED rather than waiting on a catalogue that will never be fetched", () => {
    harnessesData.value = {
      harnesses: [
        settledRow("codex", true, {
          enabled: false,
          availabilityPending: true,
          error: null,
          lastSettledAvailable: false,
        }),
      ],
    };

    const { result } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["codex"], true),
    );
    // No catalogue will arrive to unblock a manual-switch announcement.
    expect(result.current.settledFor("codex")).toBe(true);
  });

  it("settles a disabled harness whose own availability probe is still unresolved", () => {
    // With available false, only the enabled check prevents an indefinite
    // wait on the unresolved probe.
    harnessesData.value = {
      harnesses: [
        settledRow("codex", false, {
          enabled: false,
          availabilityPending: true,
          error: null,
          lastSettledAvailable: false,
        }),
      ],
    };

    const { result } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["codex"], true),
    );
    expect(result.current.settledFor("codex")).toBe(true);
  });

  it("issues no query and degrades to the slug for every tuple while the resolver is disabled", () => {
    const { result } = renderHook(() =>
      useFallbackModelLabels(HOST_SPINE, ["claude"], false),
    );
    expect(hostQueriesCalls.requests).toHaveLength(0);
    expect(result.current("claude", "claude-fable-5-1[1m]")).toBe(
      "claude-fable-5-1[1m]",
    );
  });

  it("ignores a harness id not present in harnessIdsInPlay - null entries filtered, no query for the unlisted id", () => {
    const { result } = renderHook(() =>
      useFallbackModelLabels(HOST_SPINE, [null, "claude", null], true),
    );
    expect(hostQueriesCalls.requests.map((r) => r.params.harnessId)).toEqual([
      "claude",
    ]);
    expect(result.current("claude", "claude-fable-5-1[1m]")).toBe(
      "Claude Fable",
    );
  });
});

// Track requested ids before availability filtering. While listHarnesses
// is pending, none may have passed the filter yet.
describe("useFallbackModelCatalogues.settledFor", () => {
  beforeEach(() => {
    harnessesQueryState.isPending = false;
    harnessesQueryState.isError = false;
    harnessesData.value = undefined;
    modelsByHarness.value = new Map();
    hostQueriesCalls.requests = [];
    modelsSettled.value = true;
    hostCanExecute.value = true;
  });

  it("is false for every requested id while listHarnesses is still pending, and true for an id nobody asked about", () => {
    harnessesQueryState.isPending = true;
    harnessesData.value = undefined;

    const { result } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["claude", "codex"], true),
    );

    expect(result.current.settledFor("claude")).toBe(false);
    expect(result.current.settledFor("codex")).toBe(false);
    // Unrequested ids have no read to wait for.
    expect(result.current.settledFor("grok")).toBe(true);
  });

  it("reads an opencode tuple's catalogue for the line its chat runs, and no other harness's", () => {
    harnessesData.value = {
      harnesses: [
        settledRow("claude", true, SETTLED_TRUE),
        settledRow("opencode", true, SETTLED_TRUE),
      ],
    };
    renderHook(
      () =>
        useFallbackModelCatalogues(HOST_SPINE, ["opencode", "claude"], true),
      {
        wrapper: ({ children }) => (
          <ChatOpencodeLineContext.Provider value={1}>
            {children}
          </ChatOpencodeLineContext.Provider>
        ),
      },
    );

    expect(hostQueriesCalls.requests.map((r) => r.params)).toEqual([
      { harnessId: "claude", workingDirectory: null },
      { harnessId: "opencode", workingDirectory: null, opencodeLine: 1 },
    ]);
  });

  it("resolves the failed model from the null-directory catalog query", () => {
    harnessesData.value = {
      harnesses: [settledRow("claude", true, SETTLED_TRUE)],
    };
    modelsByHarness.value = new Map([
      [
        "claude",
        [modelOption("claude", "claude-fable-5-1[1m]", "Claude Fable")],
      ],
    ]);
    const { result } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["claude"], true),
    );

    expect(hostQueriesCalls.requests).toHaveLength(1);
    expect(hostQueriesCalls.requests[0]?.params).toEqual({
      harnessId: "claude",
      workingDirectory: null,
    });
    expect(
      result.current.modelFor("claude", "claude-fable-5-1[1m]"),
    ).toMatchObject({
      label: "Claude Fable",
    });
    expect(result.current.modelFor("codex", "gpt-5")).toBeNull();
  });

  it("names Claude's default as plain Default while modelFor keeps the catalogue's own model", () => {
    harnessesData.value = {
      harnesses: [
        settledRow("claude", true, SETTLED_TRUE),
        settledRow("codex", true, SETTLED_TRUE),
      ],
    };
    const claudeDefault = modelOption(
      "claude",
      "default",
      "Default (Sonnet 4.6)",
    );
    const codexDefault = modelOption("codex", "default", "Default (GPT-5.5)");
    modelsByHarness.value = new Map([
      ["claude", [claudeDefault]],
      ["codex", [codexDefault]],
    ]);
    const { result } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["claude", "codex"], true),
    );

    expect(result.current.labelFor("claude", "default")).toBe("Default");
    // Neutralize only the displayed Claude label. Keep the capability model.
    expect(result.current.modelFor("claude", "default")).toBe(claudeDefault);
    expect(result.current.labelFor("codex", "default")).toBe(
      "Default (GPT-5.5)",
    );
  });

  it("HOLDS every requested id when a cold listHarnesses read has errored - the initial-error lane re-issues", () => {
    harnessesQueryState.isError = true;
    harnessesData.value = undefined;

    const { result } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["claude"], true),
    );

    // Initial errors poll again despite retry: false, from 800ms up to 5s.
    // Announcing a raw slug now would spend the one-shot announcement.
    expect(result.current.settledFor("claude")).toBe(false);
  });

  it("is false for a row still deciding availability, and true once that row has settled unavailable", () => {
    harnessesData.value = {
      harnesses: [
        settledRow("claude", false, {
          enabled: true,
          availabilityPending: true,
          error: null,
          lastSettledAvailable: null,
        }),
      ],
    };

    const { result: pending } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["claude"], true),
    );
    expect(pending.current.settledFor("claude")).toBe(false);

    harnessesData.value = {
      harnesses: [
        settledRow("claude", false, {
          enabled: true,
          availabilityPending: false,
          error: null,
          lastSettledAvailable: false,
        }),
      ],
    };
    const { result: settledUnavailable } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["claude"], true),
    );
    expect(settledUnavailable.current.settledFor("claude")).toBe(true);

    // A new probe can succeed even after an unavailable verdict.
    // Wait because announcing now advances the sequence permanently.
    harnessesData.value = {
      harnesses: [
        settledRow("claude", false, {
          enabled: true,
          availabilityPending: true,
          error: null,
          lastSettledAvailable: false,
        }),
      ],
    };
    const { result: reprobing } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["claude"], true),
    );
    expect(reprobing.current.settledFor("claude")).toBe(false);
  });

  it("HOLDS a pending row when a refetch errored and TanStack retained the last good rows", () => {
    // TanStack retains rows as stale-error polling backs off from 800ms to 5s.
    harnessesData.value = {
      harnesses: [
        settledRow("claude", false, {
          enabled: true,
          availabilityPending: true,
          error: null,
          lastSettledAvailable: null,
        }),
      ],
    };
    harnessesQueryState.isError = true;

    const { result } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["claude"], true),
    );

    expect(result.current.settledFor("claude")).toBe(false);
  });

  it("still waits on a pending MODEL read while the harness read is erroring - they are separate reads", () => {
    // An errored harness read can still leave a model read pending.
    harnessesData.value = {
      harnesses: [settledRow("claude", true, SETTLED_TRUE)],
    };
    harnessesQueryState.isError = true;
    modelsSettled.value = false;

    const { result } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["claude"], true),
    );

    expect(result.current.settledFor("claude")).toBe(false);
  });

  it("settles every requested id when the host cannot be dialled at all", () => {
    // Disabled reads can report isPending with no work scheduled.
    hostCanExecute.value = false;
    harnessesData.value = undefined;

    const { result } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["claude"], true),
    );

    expect(result.current.settledFor("claude")).toBe(true);
  });

  it("settles a row still mid-probe when the host cannot be dialled", () => {
    // A frozen host cannot finish a retained row's probe.
    hostCanExecute.value = false;
    harnessesData.value = {
      harnesses: [
        settledRow("claude", false, {
          enabled: true,
          availabilityPending: true,
          error: null,
          lastSettledAvailable: null,
        }),
      ],
    };

    const { result } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["claude"], true),
    );

    expect(result.current.settledFor("claude")).toBe(true);
  });

  it("settles a pending MODEL read when the host cannot be dialled", () => {
    // A missing client or frozen readiness can disable even an enabled read.
    hostCanExecute.value = false;
    harnessesData.value = {
      harnesses: [settledRow("claude", true, SETTLED_TRUE)],
    };
    modelsSettled.value = false;

    const { result } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["claude"], true),
    );

    expect(result.current.settledFor("claude")).toBe(true);
  });
});

describe("useFallbackModelCatalogues across a provider's accounts", () => {
  beforeEach(() => {
    harnessesQueryState.isPending = false;
    harnessesQueryState.isError = false;
    harnessesData.value = {
      harnesses: [settledRow("codex", true, SETTLED_TRUE)],
    };
    modelsByHarness.value = new Map();
    modelsSettled.value = true;
    hostCanExecute.value = true;
    merged.supported = true;
    merged.accountsPending = 0;
    merged.byHarness = new Map([
      [
        "codex",
        [
          {
            ...modelOption("codex", "gpt-standin-pro", "GPT-Standin-Pro"),
            supportedReasoningEfforts: [
              { id: "ultra", label: "Ultra", description: null },
            ],
          },
        ],
      ],
    ]);
  });
  afterEach(() => {
    merged.supported = false;
  });

  it("names a model and effort that only another account has, as the merged list words them", () => {
    const { result } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["codex"], true),
    );

    expect(result.current.labelFor("codex", "gpt-standin-pro")).toBe(
      "GPT-Standin-Pro",
    );
    expect(
      result.current.effortLabelFor("codex", "gpt-standin-pro", "ultra"),
    ).toBe("Ultra");
    expect(result.current.settledFor("codex")).toBe(true);
  });

  it("is not settled while an account has yet to answer", () => {
    merged.accountsPending = 1;

    const { result } = renderHook(() =>
      useFallbackModelCatalogues(HOST_SPINE, ["codex"], true),
    );

    expect(result.current.settledFor("codex")).toBe(false);
  });

  it.each(["opencode", "openrouter"] as const)(
    "keeps %s chat-line catalogue details separate from default-line merged rows",
    (harnessId) => {
      harnessesData.value = {
        harnesses: [settledRow(harnessId, true, SETTLED_TRUE)],
      };
      modelsByHarness.value = new Map([
        [
          harnessId,
          [modelOption(harnessId, "shared-model", "Chat line label")],
        ],
      ]);
      merged.accountsPending = 1;
      merged.byHarness = new Map([
        [
          harnessId,
          [
            modelOption(harnessId, "shared-model", "Default line label"),
            modelOption(harnessId, "default-only", "Default only"),
          ],
        ],
      ]);

      const { result } = renderHook(
        () => useFallbackModelCatalogues(HOST_SPINE, [harnessId], true),
        {
          wrapper: ({ children }) => (
            <ChatOpencodeLineContext.Provider value={1}>
              {children}
            </ChatOpencodeLineContext.Provider>
          ),
        },
      );

      expect(result.current.labelFor(harnessId, "shared-model")).toBe(
        "Chat line label",
      );
      expect(result.current.modelFor(harnessId, "default-only")).toBeNull();
      expect(result.current.settledFor(harnessId)).toBe(true);
    },
  );
});
