import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, type ReactElement, type ReactNode } from "react";
import { Toaster } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  FallbackPolicy,
  TierCandidate,
  TierCandidatePreview,
} from "@traycer/protocol/host/fallback-policy";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HostRpcRegistry } from "@/lib/host";
import { seededRoutingPolicy } from "../routing-draft";
import { RoutingPage } from "../routing-page";
import { routingModel } from "./routing-model-fixture";
import type { RoutingSaved, RoutingWriteResult } from "../routing-save-queue";
import type { RoutingStore } from "../routing-store";
import type { RoutingComputer } from "../use-routing-computer";

/**
 * The page over a store whose writes each test answers itself. The picker and
 * the model lists are their own ticket's, so both are stood in for here.
 */

interface PickerProps {
  readonly trigger: ReactElement;
  readonly value: TierCandidate | null;
  readonly onCommit: (
    candidate: TierCandidate,
    replaces: TierCandidate | null,
  ) => void;
}

const lists = vi.hoisted(
  (): {
    models: Partial<Record<string, readonly GuiAgentModelOption[]>>;
    /** Providers with an account still to answer, and with a failed one. */
    pending: ReadonlySet<string>;
    failed: ReadonlySet<string>;
    signedIn: ReadonlySet<string> | null;
    turnedOff: ReadonlySet<string>;
  } => ({
    models: {},
    pending: new Set(),
    failed: new Set(),
    signedIn: null,
    turnedOff: new Set(),
  }),
);

const viewport = vi.hoisted(() => ({ phone: false }));

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => viewport.phone,
}));

/** What the computer answers a test's walk of the tier with. */
const walk = vi.hoisted((): { candidates: TierCandidatePreview[] } => ({
  candidates: [],
}));

vi.mock("@/hooks/host/use-host-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/host/use-host-query")>()),
  useHostQuery: () => ({ data: walk, isError: false }),
}));

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({ data: undefined }),
}));

vi.mock("@/components/settings/model-routing/use-provider-models", () => ({
  useProviderModels: (_client: unknown, harnessId: string) => ({
    models: lists.models[harnessId] ?? [],
    accountsPending: lists.pending.has(harnessId) ? 1 : 0,
    error: lists.failed.has(harnessId) ? "Couldn't list models." : null,
    loaded: lists.models[harnessId] !== undefined,
    refresh: () => {},
  }),
}));

vi.mock("@/components/settings/model-routing/use-signed-in-harnesses", () => ({
  useSignedInHarnesses: (client: unknown) =>
    client === null ? null : lists.signedIn,
  useTurnedOffHarnesses: () => lists.turnedOff,
}));

vi.mock("@/components/settings/model-routing/routing-model-picker", () => ({
  RoutingModelPicker: (props: PickerProps) => {
    const name = props.value?.modelFamily ?? "new";
    // As the picker does: each pick replaces what this opening last left.
    const left = useRef(props.value);
    const pick = (modelFamily: string) => () => {
      const candidate: TierCandidate = {
        harnessId: "claude",
        modelFamily,
        reasoningEffort: null,
      };
      props.onCommit(candidate, left.current);
      left.current = candidate;
    };
    return (
      <div>
        {props.trigger}
        <button type="button" onClick={pick("haiku")}>
          {name}: pick haiku
        </button>
        <button type="button" onClick={pick("sonnet")}>
          {name}: then sonnet
        </button>
      </div>
    );
  },
}));

const CLAUDE_MODELS = (
  [
    ["opus", "Opus"],
    ["sonnet", "Sonnet"],
    ["haiku", "Haiku"],
  ] as const
).map(([slug, label]) => routingModel(slug, label, ["high", "max"], "high"));

function tier(id: string, models: readonly string[]) {
  return {
    id,
    candidates: models.map((modelFamily) => ({
      harnessId: "claude" as const,
      modelFamily,
      reasoningEffort: null,
    })),
  };
}

function policyWith(change: Partial<FallbackPolicy>): FallbackPolicy {
  return {
    ...seededRoutingPolicy(),
    enabled: true,
    tierGroups: [tier("standard", ["sonnet"]), tier("light", ["haiku"])],
    defaultTierGroupId: "standard",
    ...change,
  };
}

interface FakeStore {
  readonly store: RoutingStore;
  /** Every policy sent, with the revision it was sent against. */
  readonly writes: {
    readonly policy: FallbackPolicy;
    readonly revision: number | null;
  }[];
}

let storeCount = 0;

function fakeStore(options: {
  readonly saved: RoutingSaved;
  readonly canEdit: boolean;
  readonly answer: (
    policy: FallbackPolicy,
    revision: number | null,
  ) => Promise<RoutingWriteResult>;
  readonly reread: () => Promise<RoutingSaved | null>;
}): FakeStore {
  const writes: FakeStore["writes"] = [];
  storeCount += 1;
  const prepareWrite =
    (policy: FallbackPolicy) => (revision: number | null) => {
      writes.push({ policy, revision });
      return options.answer(policy, revision);
    };
  return {
    writes,
    store: {
      key: `store-${String(storeCount)}`,
      read: { kind: "ready", saved: options.saved, readAt: 0 },
      canEdit: options.canEdit,
      prepareWrite,
      reread: options.reread,
    },
  };
}

function accept(
  policy: FallbackPolicy,
  revision: number | null,
): Promise<RoutingWriteResult> {
  return Promise.resolve({
    kind: "saved",
    saved: { policy, revision: (revision ?? 0) + 1 },
  });
}

function editable(policy: FallbackPolicy): FakeStore {
  return fakeStore({
    saved: { policy, revision: 1 },
    canEdit: true,
    answer: accept,
    reread: () => Promise.resolve(null),
  });
}

const NO_COMPUTER: RoutingComputer = {
  client: null,
  hostId: null,
  hostLabel: null,
  canSimulate: false,
};

/** Online, for the lists alone: nothing here sends it a request. */
const ONLINE: RoutingComputer = {
  client: {} as HostClient<HostRpcRegistry>,
  hostId: "host-a",
  hostLabel: "Studio",
  canSimulate: false,
};

function Providers(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>{props.children}</TooltipProvider>
      <Toaster />
    </QueryClientProvider>
  );
}

function page(
  store: RoutingStore,
  computer: RoutingComputer,
  readOnlyNote: string | null,
) {
  return (
    <RoutingPage
      store={store}
      computer={computer}
      readOnlyNote={readOnlyNote}
      inFlightCount={2}
      unreadable={null}
    />
  );
}

function mount(store: RoutingStore, computer: RoutingComputer) {
  return render(page(store, computer, null), { wrapper: Providers });
}

const master = () => screen.getByRole("switch", { name: "Model routing" });
const tierRow = (name: RegExp) =>
  within(screen.getByRole("list", { name: "Tiers" })).getByRole("button", {
    name,
  });
const ids = (policy: FallbackPolicy) => policy.tierGroups.map(({ id }) => id);

beforeEach(() => {
  viewport.phone = false;
  lists.models = {};
  lists.pending = new Set();
  lists.failed = new Set();
  lists.signedIn = null;
  lists.turnedOff = new Set();
  walk.candidates = [];
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("saving", () => {
  it("writes the default tiers with the first change on an environment with nothing saved", async () => {
    const user = userEvent.setup();
    const { store, writes } = fakeStore({
      saved: { policy: seededRoutingPolicy(), revision: null },
      canEdit: true,
      answer: accept,
      reread: () => Promise.resolve(null),
    });
    mount(store, NO_COMPUTER);
    expect(tierRow(/Frontier/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

    await user.click(screen.getByRole("tab", { name: "When to switch" }));
    await user.click(
      screen.getByRole("switch", { name: "Wait for the limit to reset" }),
    );

    expect(writes).toHaveLength(1);
    expect(writes[0].revision).toBeNull();
    expect(ids(writes[0].policy)).toEqual(["frontier", "flagship", "standard"]);
    expect(writes[0].policy.ladder).toEqual(["profile", "tier", "notify"]);
    expect(await screen.findByText("Saved")).toBeTruthy();
  });

  it("keeps both of two quick edits and sends the second against the first's revision", async () => {
    const user = userEvent.setup();
    const first = Promise.withResolvers<RoutingWriteResult>();
    let calls = 0;
    const { store, writes } = fakeStore({
      saved: { policy: policyWith({}), revision: 1 },
      canEdit: true,
      answer: (policy, revision) => {
        calls += 1;
        return calls === 1 ? first.promise : accept(policy, revision);
      },
      reread: () => Promise.resolve(null),
    });
    mount(store, NO_COMPUTER);

    await user.click(master());
    await user.click(screen.getByRole("tab", { name: "When to switch" }));
    await user.click(
      screen.getByRole("switch", { name: "Wait for the limit to reset" }),
    );
    expect(writes).toHaveLength(1);
    await act(async () => {
      first.resolve({
        kind: "saved",
        saved: { policy: writes[0].policy, revision: 2 },
      });
      await first.promise;
    });

    expect(writes).toHaveLength(2);
    expect(writes[1].revision).toBe(2);
    expect(writes[1].policy.enabled).toBe(false);
    expect(writes[1].policy.ladder).not.toContain("wait");
  });

  it("saves a rename when the name box is left", async () => {
    const user = userEvent.setup();
    const { store, writes } = editable(policyWith({}));
    mount(store, NO_COMPUTER);
    const name = screen.getByRole("textbox", { name: "Tier name" });

    await user.clear(name);
    await user.type(name, "Daily");
    await user.tab();

    expect(writes.map((write) => ids(write.policy))).toEqual([
      ["Daily", "light"],
    ]);
  });

  it("saves a rename once, on Enter, moving the default tier with it", async () => {
    const user = userEvent.setup();
    const { store, writes } = editable(policyWith({}));
    mount(store, NO_COMPUTER);
    const name = screen.getByRole("textbox", { name: "Tier name" });

    await user.clear(name);
    await user.type(name, "Daily");
    expect(writes).toHaveLength(0);
    await user.keyboard("{Enter}");

    expect(writes).toHaveLength(1);
    expect(ids(writes[0].policy)).toEqual(["Daily", "light"]);
    expect(writes[0].policy.defaultTierGroupId).toBe("Daily");
    expect(document.activeElement).toBe(name);
  });

  it("sends a name still being typed when the page closes", async () => {
    const user = userEvent.setup();
    const { store, writes } = editable(policyWith({}));
    const view = mount(store, NO_COMPUTER);
    const name = screen.getByRole("textbox", { name: "Tier name" });
    await user.clear(name);
    await user.type(name, "Daily");

    view.unmount();

    expect(writes.map((write) => ids(write.policy))).toEqual([
      ["Daily", "light"],
    ]);
  });

  it("still sends the change that was waiting when the page closed", async () => {
    const user = userEvent.setup();
    const first = Promise.withResolvers<RoutingWriteResult>();
    const { store, writes } = fakeStore({
      saved: { policy: policyWith({}), revision: 1 },
      canEdit: true,
      answer: (policy, revision) =>
        revision === 1 ? first.promise : accept(policy, revision),
      reread: () => Promise.resolve(null),
    });
    const view = mount(store, NO_COMPUTER);
    await user.click(master());
    await user.click(master());
    view.unmount();

    await act(async () => {
      first.resolve({
        kind: "saved",
        saved: { policy: writes[0].policy, revision: 2 },
      });
      await first.promise;
    });

    expect(writes.map((write) => write.policy.enabled)).toEqual([false, true]);
  });

  it("refuses a name another tier has, without saving it", async () => {
    const user = userEvent.setup();
    const { store, writes } = editable(policyWith({}));
    mount(store, NO_COMPUTER);
    const name = screen.getByRole("textbox", { name: "Tier name" });

    await user.clear(name);
    await user.type(name, "light{Enter}");

    expect(screen.getByText("Another tier has this name")).toBeTruthy();
    expect(writes).toHaveLength(0);
  });

  it("puts the saved values back and says so when a write fails", async () => {
    const user = userEvent.setup();
    const { store } = fakeStore({
      saved: { policy: policyWith({}), revision: 1 },
      canEdit: true,
      answer: () =>
        Promise.resolve({ kind: "failed", message: "Couldn't save." }),
      reread: () => Promise.resolve(null),
    });
    mount(store, NO_COMPUTER);

    await user.click(master());

    expect(await screen.findByText("Couldn't save.")).toBeTruthy();
    expect(master().getAttribute("aria-checked")).toBe("true");
  });

  it("shows who changed it and their values after losing a write", async () => {
    const user = userEvent.setup();
    const { store } = fakeStore({
      saved: { policy: policyWith({}), revision: 1 },
      canEdit: true,
      answer: () => Promise.resolve({ kind: "conflict", changedBy: "Sam" }),
      reread: () => Promise.resolve(null),
    });
    const view = mount(store, NO_COMPUTER);
    await user.click(master());

    view.rerender(
      page(
        {
          ...store,
          read: {
            kind: "ready",
            readAt: 0,
            saved: {
              policy: policyWith({ tierGroups: [tier("theirs", ["opus"])] }),
              revision: 2,
            },
          },
        },
        NO_COMPUTER,
        null,
      ),
    );

    expect(await screen.findByText("Changed by Sam a moment ago")).toBeTruthy();
    expect(tierRow(/theirs/)).toBeTruthy();
  });

  it("reads back a write whose answer was lost before saying anything about it", async () => {
    const user = userEvent.setup();
    const reread = vi.fn(() =>
      Promise.resolve({ policy: policyWith({}), revision: null }),
    );
    const { store } = fakeStore({
      saved: { policy: policyWith({}), revision: null },
      canEdit: true,
      answer: (policy) =>
        Promise.resolve({ kind: "unknown", message: "Lost.", sent: policy }),
      reread,
    });
    mount(store, NO_COMPUTER);

    await user.click(master());

    expect(reread).toHaveBeenCalledOnce();
    expect(
      await screen.findByText(
        "That change wasn't saved, so the saved settings are back.",
      ),
    ).toBeTruthy();
    expect(master().getAttribute("aria-checked")).toBe("true");
  });

  const wait = () =>
    screen.getByRole("switch", { name: "Wait for the limit to reset" });

  it("sends what waits behind a write whose answer was lost, then says saved", async () => {
    const user = userEvent.setup();
    const first = Promise.withResolvers<RoutingWriteResult>();
    let calls = 0;
    const { store, writes } = fakeStore({
      saved: { policy: policyWith({}), revision: null },
      canEdit: true,
      answer: (policy, revision) => {
        calls += 1;
        return calls === 1 ? first.promise : accept(policy, revision);
      },
      reread: () => Promise.resolve(null),
    });
    mount(store, NO_COMPUTER);
    await user.click(master());
    await user.click(screen.getByRole("tab", { name: "When to switch" }));
    await user.click(wait());

    await act(async () => {
      first.resolve({
        kind: "unknown",
        message: "Lost.",
        sent: policyWith({}),
      });
      await first.promise;
    });

    expect(writes).toHaveLength(2);
    expect(writes[1].policy.enabled).toBe(false);
    expect(writes[1].policy.ladder).not.toContain("wait");
    expect(await screen.findByText("Saved")).toBeTruthy();
  });

  it("reads what is saved when a write fails behind one whose answer was lost", async () => {
    const user = userEvent.setup();
    const first = Promise.withResolvers<RoutingWriteResult>();
    let calls = 0;
    const { store, writes } = fakeStore({
      saved: { policy: policyWith({}), revision: null },
      canEdit: true,
      answer: () => {
        calls += 1;
        return calls === 1
          ? first.promise
          : Promise.resolve({ kind: "failed", message: "Nothing was saved." });
      },
      reread: () =>
        Promise.resolve({
          policy: policyWith({ enabled: false }),
          revision: null,
        }),
    });
    mount(store, NO_COMPUTER);
    await user.click(master());
    await user.click(screen.getByRole("tab", { name: "When to switch" }));
    await user.click(wait());

    await act(async () => {
      first.resolve({
        kind: "unknown",
        message: "Lost.",
        sent: policyWith({}),
      });
      await first.promise;
    });

    expect(writes).toHaveLength(2);
    // The first write had arrived, so the page shows it.
    expect(master().getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText("Nothing was saved.")).toBeNull();
  });

  it("keeps an edit made while a lost write is being read back", async () => {
    const user = userEvent.setup();
    const read = Promise.withResolvers<RoutingSaved | null>();
    let calls = 0;
    const { store, writes } = fakeStore({
      saved: { policy: policyWith({}), revision: null },
      canEdit: true,
      answer: (policy) => {
        calls += 1;
        return calls === 1
          ? Promise.resolve({ kind: "unknown", message: "Lost.", sent: policy })
          : Promise.withResolvers<RoutingWriteResult>().promise;
      },
      reread: () => read.promise,
    });
    mount(store, NO_COMPUTER);
    await user.click(master());
    await user.click(screen.getByRole("tab", { name: "When to switch" }));
    await user.click(wait());
    expect(writes).toHaveLength(2);

    await act(async () => {
      read.resolve({ policy: policyWith({}), revision: null });
      await read.promise;
    });

    expect(master().getAttribute("aria-checked")).toBe("false");
    expect(wait().getAttribute("aria-checked")).toBe("false");
  });

  it("keeps a write that is out when the page is left and opened again", async () => {
    const user = userEvent.setup();
    const first = Promise.withResolvers<RoutingWriteResult>();
    const { store, writes } = fakeStore({
      saved: { policy: policyWith({}), revision: 1 },
      canEdit: true,
      answer: (policy, revision) =>
        revision === 1 ? first.promise : accept(policy, revision),
      reread: () => Promise.resolve(null),
    });
    mount(store, NO_COMPUTER).unmount();
    const view = mount(store, NO_COMPUTER);
    await user.click(master());
    view.unmount();

    mount(store, NO_COMPUTER);
    expect(master().getAttribute("aria-checked")).toBe("false");
    await user.click(screen.getByRole("tab", { name: "When to switch" }));
    await user.click(wait());
    await act(async () => {
      first.resolve({
        kind: "saved",
        saved: { policy: writes[0].policy, revision: 2 },
      });
      await first.promise;
    });

    expect(writes.map((write) => write.revision)).toEqual([1, 2]);
    expect(writes[1].policy.enabled).toBe(false);
    expect(writes[1].policy.ladder).not.toContain("wait");
  });

  it("lists a step that is off in its default place and turns it on there", async () => {
    const user = userEvent.setup();
    const { store, writes } = editable(
      policyWith({ ladder: ["profile", "wait", "notify"] }),
    );
    mount(store, NO_COMPUTER);
    await user.click(screen.getByRole("tab", { name: "When to switch" }));
    const steps = () =>
      screen
        .getAllByRole("switch", { name: /account|next model|reset/ })
        .map((element) => element.getAttribute("aria-label"));
    const inDefaultOrder = [
      "Another account on the same provider",
      "The next model in the tier",
      "Wait for the limit to reset",
    ];
    expect(steps()).toEqual(inDefaultOrder);
    const nextModel = screen.getByRole("switch", {
      name: "The next model in the tier",
    });

    await user.click(nextModel);
    await user.click(nextModel);

    expect(steps()).toEqual(inDefaultOrder);
    expect(writes.map((write) => write.policy.ladder)).toEqual([
      ["profile", "tier", "wait", "notify"],
      ["profile", "wait", "notify"],
    ]);
  });

  it.each([
    ["the first save while the read on hand is older", -3_600, true],
    ["the defaults once a later read finds the item removed", 3_600, false],
  ])("opens on %s", async (_name, readAfterSaveSeconds, changeShown) => {
    const user = userEvent.setup();
    const { store } = fakeStore({
      saved: { policy: seededRoutingPolicy(), revision: null },
      canEdit: true,
      answer: accept,
      reread: () => Promise.resolve(null),
    });
    const view = mount(store, NO_COMPUTER);
    const before = master().getAttribute("aria-checked");
    await user.click(master());
    expect(await screen.findByText("Saved")).toBeTruthy();
    view.unmount();

    mount(
      {
        ...store,
        read: {
          kind: "ready",
          readAt: Date.now() + readAfterSaveSeconds * 1_000,
          saved: { policy: seededRoutingPolicy(), revision: null },
        },
      },
      NO_COMPUTER,
    );

    expect(master().getAttribute("aria-checked") !== before).toBe(changeShown);
  });

  it("shows the defaults when the open page's re-read finds the item removed", async () => {
    const user = userEvent.setup();
    const { store } = fakeStore({
      saved: { policy: seededRoutingPolicy(), revision: null },
      canEdit: true,
      answer: accept,
      reread: () => Promise.resolve(null),
    });
    const first = mount(store, NO_COMPUTER);
    const before = master().getAttribute("aria-checked");
    await user.click(master());
    expect(await screen.findByText("Saved")).toBeTruthy();
    first.unmount();
    const view = mount(store, NO_COMPUTER);
    expect(master().getAttribute("aria-checked")).not.toBe(before);

    // Finding no item again, the read answers with the object it had before.
    if (store.read.kind !== "ready") throw new Error("the store has no read");
    view.rerender(
      page(
        {
          ...store,
          read: { ...store.read, readAt: Date.now() + 3_600_000 },
        },
        NO_COMPUTER,
        null,
      ),
    );

    expect(master().getAttribute("aria-checked")).toBe(before);
  });

  it("opens on a saved change that no read has shown yet", async () => {
    const user = userEvent.setup();
    const { store, writes } = editable(policyWith({}));
    const view = mount(store, NO_COMPUTER);
    await user.click(master());
    expect(await screen.findByText("Saved")).toBeTruthy();
    view.unmount();

    // The read on hand is still the one from before the save.
    mount(store, NO_COMPUTER);
    expect(master().getAttribute("aria-checked")).toBe("false");
    await user.click(master());

    expect(writes.map((write) => write.revision)).toEqual([1, 2]);
    expect(writes[1].policy.enabled).toBe(true);
  });

  it("answers a lost write from the next read of someone else's values", async () => {
    const user = userEvent.setup();
    const { store } = fakeStore({
      saved: { policy: policyWith({}), revision: null },
      canEdit: true,
      answer: (policy) =>
        Promise.resolve({ kind: "unknown", message: "Lost.", sent: policy }),
      reread: () => Promise.resolve(null),
    });
    const view = mount(store, NO_COMPUTER);
    await user.click(master());
    expect(await screen.findByText("Lost.")).toBeTruthy();

    view.rerender(
      page(
        {
          ...store,
          read: {
            kind: "ready",
            readAt: 0,
            saved: {
              policy: policyWith({ tierGroups: [tier("theirs", ["opus"])] }),
              revision: null,
            },
          },
        },
        NO_COMPUTER,
        null,
      ),
    );

    expect(screen.queryByText("Lost.")).toBeNull();
    expect(
      screen.getByText(
        "That change wasn't saved, so the saved settings are back.",
      ),
    ).toBeTruthy();
  });

  it("takes Undo away when the delete did not save", async () => {
    const user = userEvent.setup();
    const { store } = fakeStore({
      saved: { policy: policyWith({}), revision: 1 },
      canEdit: true,
      answer: () =>
        Promise.resolve({ kind: "failed", message: "Couldn't save." }),
      reread: () => Promise.resolve(null),
    });
    mount(store, NO_COMPUTER);

    await user.click(screen.getByRole("button", { name: "Remove sonnet" }));

    expect(await screen.findByText("Couldn't save.")).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull(),
    );
  });

  it("resets to routing off with the default steps and tiers, after asking", async () => {
    const user = userEvent.setup();
    const { store, writes } = editable(
      policyWith({ ladder: ["wait", "notify"], maxWaitMinutes: 60 }),
    );
    mount(store, NO_COMPUTER);
    await user.click(screen.getByRole("tab", { name: "When to switch" }));

    await user.click(
      screen.getByRole("button", { name: "Reset model routing…" }),
    );
    expect(writes).toHaveLength(0);
    await user.click(
      screen.getByRole("button", { name: "Turn off and reset" }),
    );

    expect(writes.map((write) => write.policy)).toEqual([
      { ...seededRoutingPolicy(), enabled: false },
    ]);
  });
});

describe("the reset question", () => {
  it("starts on Cancel, and Escape or Cancel keeps the draft and returns focus", async () => {
    const user = userEvent.setup();
    const { store, writes } = editable(policyWith({ maxWaitMinutes: 60 }));
    mount(store, NO_COMPUTER);
    await user.click(screen.getByRole("tab", { name: "When to switch" }));
    const reset = screen.getByRole("button", { name: "Reset model routing…" });
    const question = () =>
      screen.queryByRole("dialog", { name: "Reset model routing?" });

    for (const answer of ["{Escape}", "{Enter}"]) {
      reset.focus();
      await user.keyboard("{Enter}");
      const dialog = await screen.findByRole("dialog", {
        name: "Reset model routing?",
      });
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(dialog).getByRole("button", { name: "Cancel" }),
        ),
      );
      await user.keyboard(answer);
      await waitFor(() => expect(question()).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(reset));
    }
    expect(writes).toHaveLength(0);
  });
});

describe("tiers", () => {
  it("keeps a new tier off the store until it has both a name and a model", async () => {
    const user = userEvent.setup();
    const { store, writes } = editable(policyWith({}));
    mount(store, NO_COMPUTER);

    await user.click(screen.getByRole("button", { name: "New tier" }));
    const name = screen.getByRole("textbox", { name: "Tier name" });
    await user.type(name, "Docs{Enter}");
    expect(writes).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "new: pick haiku" }));

    expect(writes).toHaveLength(1);
    expect(ids(writes[0].policy)).toEqual(["standard", "light", "Docs"]);
  });

  it("replaces the model it just added on a second pick, keeping Add model", async () => {
    const user = userEvent.setup();
    const { store, writes } = editable(policyWith({}));
    mount(store, NO_COMPUTER);
    const add = screen.getByRole("button", { name: "Add model" });

    await user.click(screen.getByRole("button", { name: "new: pick haiku" }));
    await user.click(screen.getByRole("button", { name: "new: then sonnet" }));

    expect(
      writes
        .at(-1)
        ?.policy.tierGroups[0].candidates.map((entry) => entry.modelFamily),
    ).toEqual(["sonnet", "sonnet"]);
    expect(screen.getByRole("button", { name: "Add model" })).toBe(add);
  });

  it("saves no tiers and no default after the last one is deleted, and can undo", async () => {
    const user = userEvent.setup();
    const { store, writes } = editable(
      policyWith({ tierGroups: [tier("standard", ["sonnet"])] }),
    );
    mount(store, NO_COMPUTER);

    await user.click(screen.getByRole("button", { name: "Delete tier" }));
    expect(writes.at(-1)?.policy.tierGroups).toEqual([]);
    expect(writes.at(-1)?.policy.defaultTierGroupId).toBeNull();
    await user.click(screen.getByRole("button", { name: "Undo" }));

    expect(ids(writes[1].policy)).toEqual(["standard"]);
    expect(writes[1].policy.defaultTierGroupId).toBe("standard");
    expect(screen.queryByRole("button", { name: /New tier/ })).toBeTruthy();
    expect(
      within(screen.getByRole("list", { name: "Tiers" })).getAllByRole(
        "button",
      ),
    ).toHaveLength(1);
  });

  it("searches 40 tiers and reorders them with the keyboard", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 40 }, (_, index) =>
      tier(`tier ${String(index + 1)}`, ["sonnet"]),
    );
    const { store, writes } = editable(
      policyWith({ tierGroups: many, defaultTierGroupId: null }),
    );
    mount(store, NO_COMPUTER);

    tierRow(/^tier 2sonnet/).focus();
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(ids(writes[0].policy).slice(0, 2)).toEqual(["tier 2", "tier 1"]);
    expect(document.activeElement).toBe(tierRow(/^tier 2sonnet/));

    await user.type(
      screen.getByRole("textbox", { name: "Search tiers" }),
      "tier 37",
    );
    expect(
      within(screen.getByRole("list", { name: "Tiers" })).getAllByRole(
        "button",
      ),
    ).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Clear tier search" }));
    await user.keyboard("tier 38");
    expect(tierRow(/^tier 38sonnet/)).toBeTruthy();
    expect(
      screen.getByRole<HTMLInputElement>("textbox", { name: "Search tiers" })
        .value,
    ).toBe("tier 38");
  });

  it("moves a tier past its neighbour in the search, not in the whole list", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 12 }, (_, index) =>
      tier(`tier ${String(index + 1)}`, ["sonnet"]),
    );
    const { store, writes } = editable(
      policyWith({ tierGroups: many, defaultTierGroupId: null }),
    );
    mount(store, NO_COMPUTER);
    await user.type(
      screen.getByRole("textbox", { name: "Search tiers" }),
      "tier 1",
    );

    tierRow(/^tier 10sonnet/).focus();
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");

    expect(ids(writes[0].policy).slice(0, 3)).toEqual([
      "tier 10",
      "tier 1",
      "tier 2",
    ]);
  });

  it("moves the tier that was picked up when the list changes during the drag", async () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function rowRect(this: Element) {
        const row = this.closest("li");
        const at =
          row?.parentElement === null || row === null
            ? 0
            : [...row.parentElement.children].indexOf(row);
        return new DOMRect(0, at * 40, 200, 40);
      },
    );
    const [a, b, c] = ["a", "b", "c"].map((id) => tier(id, ["sonnet"]));
    const start = policyWith({
      tierGroups: [a, b, c],
      defaultTierGroupId: null,
    });
    const { store, writes } = editable(start);
    const view = mount(store, NO_COMPUTER);

    fireEvent.mouseDown(tierRow(/^asonnet/), { clientX: 10, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 10, clientY: 20 });
    await act(async () => {
      await new Promise(requestAnimationFrame);
    });
    view.rerender(
      page(
        {
          ...store,
          read: {
            kind: "ready",
            readAt: 0,
            saved: {
              policy: {
                ...start,
                tierGroups: [tier("new", ["opus"]), a, b, c],
              },
              revision: 2,
            },
          },
        },
        NO_COMPUTER,
        null,
      ),
    );
    fireEvent.mouseMove(document, { clientX: 10, clientY: 135 });
    await act(async () => {
      await new Promise(requestAnimationFrame);
    });
    fireEvent.mouseUp(document);

    await waitFor(() => expect(writes).toHaveLength(1));
    const moved = ids(writes[0].policy);
    expect(moved.filter((id) => id !== "a")).toEqual(["new", "b", "c"]);
    expect(moved.indexOf("a")).toBeGreaterThan(1);
  });

  it("refuses a name that is another tier's stored id", async () => {
    const user = userEvent.setup();
    const { store, writes } = editable(
      policyWith({
        tierGroups: [tier("light", ["haiku"]), tier("flagship", ["opus"])],
        defaultTierGroupId: null,
      }),
    );
    mount(store, NO_COMPUTER);
    const name = screen.getByRole("textbox", { name: "Tier name" });

    await user.clear(name);
    await user.type(name, "flagship{Enter}");

    expect(screen.getByText("Another tier has this name")).toBeTruthy();
    expect(writes).toEqual([]);
  });

  it("draws a tier named like a built-in object property as typed", () => {
    const { store } = editable(
      policyWith({
        tierGroups: [tier("constructor", ["sonnet"])],
        defaultTierGroupId: null,
      }),
    );
    mount(store, NO_COMPUTER);

    expect(tierRow(/^constructorsonnet/)).toBeTruthy();
  });

  it("names a saved model by its id before another model's display name", () => {
    lists.models = {
      claude: [
        routingModel("opus-next", "opus", ["high"], "high"),
        routingModel("opus", "Claude Opus", ["max"], "max"),
      ],
    };
    const { store } = editable(
      policyWith({
        tierGroups: [tier("light", ["opus"])],
        defaultTierGroupId: null,
      }),
    );
    mount(store, ONLINE);

    expect(tierRow(/^lightClaude Opus/)).toBeTruthy();
  });

  it("keeps focus on the page through deletes, a new tier, and opening and leaving a tier", async () => {
    const user = userEvent.setup();
    const { store } = editable(
      policyWith({
        tierGroups: [
          tier("standard", ["sonnet", "haiku"]),
          tier("light", ["haiku"]),
        ],
      }),
    );
    mount(store, NO_COMPUTER);
    const focused = () => document.activeElement;
    const button = (name: string | RegExp) =>
      screen.getByRole("button", { name });

    await user.click(button("Remove sonnet"));
    expect(focused()?.textContent).toContain("haiku");
    expect(focused()?.hasAttribute("data-sort-focus")).toBe(true);
    await user.click(button("Remove haiku"));
    expect(focused()).toBe(button("Add model"));

    await user.click(button("Delete tier"));
    expect(focused()).toBe(tierRow(/^light/));
    await user.click(button("Undo"));
    expect(focused()).toBe(tierRow(/^Standard/));

    await user.click(button("New tier"));
    expect(focused()).toBe(screen.getByRole("textbox", { name: "Tier name" }));
  });

  it("opens a tier over the list on a phone, and returns to its row", async () => {
    viewport.phone = true;
    const user = userEvent.setup();
    const { store } = editable(policyWith({}));
    mount(store, NO_COMPUTER);

    await user.click(tierRow(/^light/));
    expect(screen.queryByRole("list", { name: "Tiers" })).toBeNull();
    const back = screen.getByRole("button", { name: "Tiers" });
    expect(document.activeElement).toBe(back);

    await user.click(back);
    expect(document.activeElement).toBe(tierRow(/^light/));
  });

  it("keeps the search on a phone while one of its tiers is open", async () => {
    viewport.phone = true;
    const user = userEvent.setup();
    const many = Array.from({ length: 12 }, (_, index) =>
      tier(`tier ${String(index + 1)}`, ["sonnet"]),
    );
    const { store } = editable(
      policyWith({ tierGroups: many, defaultTierGroupId: null }),
    );
    mount(store, NO_COMPUTER);
    await user.type(
      screen.getByRole("textbox", { name: "Search tiers" }),
      "tier 12",
    );

    await user.click(tierRow(/^tier 12sonnet/));
    await user.click(screen.getByRole("button", { name: "Tiers" }));

    expect(
      within(screen.getByRole("list", { name: "Tiers" })).getAllByRole(
        "button",
      ),
    ).toEqual([tierRow(/^tier 12sonnet/)]);

    await user.click(tierRow(/^tier 12sonnet/));
    const name = screen.getByRole("textbox", { name: "Tier name" });
    await user.clear(name);
    await user.type(name, "night{Enter}");
    await user.click(screen.getByRole("button", { name: "Tiers" }));
    expect(screen.getByText(/^No tiers match/)).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Search tiers" }),
    );
  });

  it("leaves a row another window changed alone, and adds rather than replaces", async () => {
    const user = userEvent.setup();
    const { store, writes } = editable(policyWith({}));
    const view = mount(store, NO_COMPUTER);
    const theirs = (models: readonly string[], revision: number) =>
      view.rerender(
        page(
          {
            ...store,
            read: {
              kind: "ready",
              readAt: 0,
              saved: {
                policy: policyWith({ tierGroups: [tier("standard", models)] }),
                revision,
              },
            },
          },
          NO_COMPUTER,
          null,
        ),
      );

    theirs(["opus"], 2);
    await user.click(screen.getByRole("button", { name: "opus: pick haiku" }));
    expect(writes).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "new: pick haiku" }));
    theirs(["opus", "opus"], 4);
    await user.click(screen.getByRole("button", { name: "new: then sonnet" }));

    expect(
      writes
        .at(-1)
        ?.policy.tierGroups[0].candidates.map((entry) => entry.modelFamily),
    ).toEqual(["opus", "opus", "sonnet"]);
  });

  it("says a pattern matches nothing only once every account has answered", () => {
    lists.models = { claude: [], codex: [], opencode: [] };
    lists.pending = new Set(["claude"]);
    lists.failed = new Set(["codex"]);
    const candidates = (["claude", "codex", "opencode"] as const).map(
      (harnessId) => ({
        harnessId,
        modelFamily: "*zzz*",
        reasoningEffort: null,
      }),
    );
    mount(
      editable(policyWith({ tierGroups: [{ id: "standard", candidates }] }))
        .store,
      ONLINE,
    );

    expect(screen.getAllByText("matches nothing")).toHaveLength(1);
  });

  it("says a provider is turned off rather than signed out", () => {
    lists.signedIn = new Set();
    lists.turnedOff = new Set(["claude"]);
    mount(
      editable(policyWith({ tierGroups: [tier("standard", ["sonnet"])] }))
        .store,
      ONLINE,
    );

    expect(screen.getByText("Claude Code is turned off")).toBeTruthy();
    expect(screen.queryByText(/account signed in/)).toBeNull();
  });

  it("shows a model's default for a stored effort it doesn't offer", () => {
    lists.models = { claude: CLAUDE_MODELS };
    const candidates = [
      {
        harnessId: "claude" as const,
        modelFamily: "opus",
        reasoningEffort: "low",
      },
    ];
    mount(
      editable(policyWith({ tierGroups: [{ id: "standard", candidates }] }))
        .store,
      ONLINE,
    );

    expect(screen.getByText("· high")).toBeTruthy();
    expect(screen.queryByText("· low")).toBeNull();
  });

  it("drops one computer's lists as soon as another one answers", () => {
    lists.models = { claude: CLAUDE_MODELS };
    const { store } = editable(
      policyWith({ tierGroups: [tier("standard", ["*o*"])] }),
    );
    const view = mount(store, ONLINE);
    expect(screen.getByText("matches Opus, Sonnet")).toBeTruthy();

    lists.models = {};
    view.rerender(page(store, { ...ONLINE, hostId: "host-b" }, null));

    expect(screen.queryByText(/^matches/)).toBeNull();
  });

  it("shows what a pattern matches, a model's default effort and a signed-out provider", () => {
    lists.models = { claude: CLAUDE_MODELS };
    lists.signedIn = new Set(["codex"]);
    mount(
      editable(policyWith({ tierGroups: [tier("standard", ["*o*"])] })).store,
      ONLINE,
    );

    expect(screen.getByText("matches Opus, Sonnet")).toBeTruthy();
    expect(screen.getByText("· high")).toBeTruthy();
    expect(screen.getByText("No Claude Code account signed in")).toBeTruthy();
  });
});

describe("Test a model", () => {
  const TESTABLE: RoutingComputer = { ...ONLINE, canSimulate: true };
  /** The tier list reaches Haiku after the model the chat stopped on. */
  const HAIKU_NEXT: TierCandidatePreview = {
    groupId: "standard",
    candidateIndex: 1,
    harnessId: "claude",
    modelFamily: "haiku",
    reasoningEffort: null,
    resolvedModel: "haiku",
    profileId: null,
    skipReason: null,
    skipLabel: null,
    warnings: [],
    matches: [
      { model: "haiku", profileId: null, skipReason: null, skipLabel: null },
    ],
  };

  async function openTest(policy: FallbackPolicy): Promise<void> {
    lists.models = { claude: CLAUDE_MODELS };
    mount(editable(policy).store, TESTABLE);
    await userEvent.click(screen.getByRole("button", { name: "Test a model" }));
  }

  const answer = () =>
    within(screen.getByRole("region", { name: "Test a model" })).getByRole(
      "status",
    ).textContent;

  it.each<[string, FallbackPolicy["ladder"], string]>([
    ["the next model", ["tier", "notify"], "Goes to Haiku"],
    ["a wait", ["wait", "notify"], "Waits for the reset, up to 6 hours"],
    ["a notification", ["notify"], "Stops and notifies you"],
  ])("answers with %s", async (_outcome, ladder, line) => {
    walk.candidates = [HAIKU_NEXT];

    await openTest(
      policyWith({
        ladder,
        tierGroups: [tier("standard", ["sonnet", "haiku"])],
      }),
    );

    expect(answer()).toBe(line);
  });

  it("selects the tier the test used in the editor below", async () => {
    await openTest(
      policyWith({
        tierGroups: [tier("light", ["haiku"]), tier("flagship", ["opus"])],
        defaultTierGroupId: "flagship",
      }),
    );
    expect(tierRow(/^Flagship/).getAttribute("aria-current")).not.toBe("true");

    await userEvent.click(
      screen.getByRole("button", { name: "Show Flagship below" }),
    );

    expect(tierRow(/^Flagship/).getAttribute("aria-current")).toBe("true");
  });
});

describe("Test a model's Show tier button", () => {
  const TESTABLE: RoutingComputer = { ...ONLINE, canSimulate: true };
  const tiers = {
    tierGroups: [tier("light", ["haiku"]), tier("flagship", ["opus"])],
    defaultTierGroupId: "flagship",
  };

  async function openTest(policy: FallbackPolicy): Promise<void> {
    lists.models = { claude: CLAUDE_MODELS };
    mount(editable(policy).store, TESTABLE);
    await userEvent.click(screen.getByRole("button", { name: "Test a model" }));
  }

  it("puts the focus in the shown tier's name", async () => {
    await openTest(policyWith(tiers));

    await userEvent.click(
      screen.getByRole("button", { name: "Show Flagship below" }),
    );

    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Tier name" }),
      ),
    );
  });

  it.each([
    ["the tier step", { ladder: ["notify" as const] }],
    ["routing", { enabled: false }],
  ])("is not offered with %s off", async (_what, off) => {
    await openTest(policyWith({ ...tiers, ...off }));

    expect(
      screen.queryByRole("button", { name: /^Show .* below$/ }),
    ).toBeNull();
  });
});

describe("with nobody to answer, or nothing to change", () => {
  it("claims no matches, effort or sign-out with no computer online, and can't test", () => {
    lists.models = { claude: CLAUDE_MODELS };
    mount(
      editable(policyWith({ tierGroups: [tier("standard", ["*o*"])] })).store,
      NO_COMPUTER,
    );

    expect(screen.queryByText(/^matches/)).toBeNull();
    expect(screen.queryByText("· high")).toBeNull();
    expect(screen.queryByText(/account signed in/)).toBeNull();
    expect(screen.getByRole("button", { name: "Test a model" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("hides Test a model on a computer that cannot run it", () => {
    mount(editable(policyWith({})).store, ONLINE);

    expect(screen.queryByRole("button", { name: "Test a model" })).toBeNull();
  });

  it("says why a team's page can't be changed, and offers nothing that would", () => {
    const { store } = fakeStore({
      saved: { policy: policyWith({}), revision: 1 },
      canEdit: false,
      answer: accept,
      reread: () => Promise.resolve(null),
    });
    render(page(store, NO_COMPUTER, "This is set for your whole team."), {
      wrapper: Providers,
    });

    expect(screen.getByText("This is set for your whole team.")).toBeTruthy();
    expect(master()).toHaveProperty("disabled", true);
    for (const name of ["New tier", "Add model", "Delete tier"])
      expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Tier name" })).toHaveProperty(
      "readOnly",
      true,
    );
  });

  it("counts this person's agents still switching once routing is off", async () => {
    mount(editable(policyWith({ enabled: false })).store, ONLINE);

    await waitFor(() =>
      expect(
        screen.getByText(/2 of your agents on Studio are already switching/),
      ).toBeTruthy(),
    );
  });
});
