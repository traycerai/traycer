/**
 * One pick whose fields describe each other is saved whole: when a second
 * window picks before hearing the first, the later pick lands as that window
 * made it, never mixed field by field with the earlier one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StageShape } from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import type { GitPanelSelectedRepo } from "@/stores/epics/git-panel-persisted";
import type { AccountContext } from "@/stores/auth/account-context-store";
import {
  closeMains,
  createMain,
  openWindow,
  reopenedState,
} from "./two-window-preferences.fixture";

const HOST_ID = "host-1";

/** One window's real store, for the value under test. */
interface Picker<Value> {
  readonly read: () => Value;
  readonly pick: (value: Value) => void;
  /** Reads the window's record into its store again. */
  readonly reload: () => Promise<void> | void;
}

/**
 * Two windows that both show `base`, saved by the first before the second
 * opened, then each pick before the second hears the first. Checks the saved
 * record, then what each window reads from it.
 */
async function expectLaterPickKept<Value>(args: {
  readonly key: string;
  readonly load: () => Promise<Picker<Value>>;
  readonly base: Value;
  readonly earlier: Value;
  readonly later: Value;
  readonly saved: (later: Value) => Record<string, unknown>;
}): Promise<void> {
  const main = await createMain();
  await openWindow(main, "window-1");
  const first = await args.load();
  first.pick(args.base);
  await main.flush();
  await openWindow(main, "window-2");
  const second = await args.load();

  first.pick(args.earlier);
  expect(second.read()).toEqual(args.base);
  second.pick(args.later);

  expect(await reopenedState(main, args.key)).toMatchObject(
    args.saved(args.later),
  );
  for (const window of [first, second]) {
    await window.reload();
    expect(window.read()).toEqual(args.later);
  }
}

describe("two windows picking one value before either hears the other", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await closeMains();
  });

  it("keeps a later team pick whole over an earlier switch to Personal", async () => {
    await expectLaterPickKept<AccountContext>({
      key: "traycer-gui-app:account-context:v1",
      load: async () => {
        const { useAccountContextStore: store } =
          await import("@/stores/auth/account-context-store");
        return {
          read: () => store.getState().accountContext,
          pick: (value) => store.getState().setAccountContext(value),
          reload: () => store.persist.rehydrate(),
        };
      },
      base: { type: "TEAM", teamId: "team-a" },
      earlier: { type: "PERSONAL" },
      later: { type: "TEAM", teamId: "team-b" },
      saved: (later) => ({ accountContext: later }),
    });
  });

  it("keeps a later repo pick on its own host", async () => {
    const base: GitPanelSelectedRepo = {
      hostId: HOST_ID,
      rootRunningDir: "/base",
      repoRoot: "/base",
    };
    await expectLaterPickKept<GitPanelSelectedRepo | null>({
      key: "traycer-gui-app:git-panel",
      load: async () => {
        const { useGitPanelStore: store } =
          await import("@/stores/epics/git-panel-store");
        return {
          read: () =>
            store.getState().stateByEpicId["epic-1"]?.selectedRepo ?? null,
          pick: (value) => store.getState().setSelectedRepo("epic-1", value),
          reload: () => store.persist.rehydrate(),
        };
      },
      base,
      earlier: { ...base, hostId: "host-2" },
      later: { ...base, rootRunningDir: "/other", repoRoot: "/other" },
      saved: (later) => ({
        stateByEpicId: { "epic-1": { selectedRepo: later } },
      }),
    });
  });

  it("keeps a later sandbox size on its own OS and region", async () => {
    const base: StageShape = {
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      diskMb: null,
      region: "region-a",
      idleMinutes: 30,
      destroyAfterRestingMinutes: null,
    };
    await expectLaterPickKept<StageShape>({
      key: "traycer-gui-app:sandbox-shape-memory",
      load: async () => {
        const { useSandboxShapeMemoryStore: store } =
          await import("@/stores/composer/sandbox-shape-memory-store");
        return {
          read: () => store.getState().byHost[HOST_ID].personal,
          pick: (value) =>
            store.getState().remember(HOST_ID, "personal", value),
          reload: () => store.persist.rehydrate(),
        };
      },
      base,
      earlier: { ...base, os: "windows", region: "region-b" },
      later: { ...base, cpus: 4, memoryMb: 8192 },
      saved: (later) => ({ byHost: { [HOST_ID]: { personal: later } } }),
    });
  });

  it("keeps a later watched machine under its own name", async () => {
    await expectLaterPickKept<{
      readonly hostId: string;
      readonly name: string;
    }>({
      key: "traycer-gui-app:watch-host",
      load: async () => {
        const { useWatchHostStore: store } =
          await import("@/stores/host-scope/watch-host-store");
        return {
          read: () => ({
            hostId: store.getState().scopedHostId ?? "",
            name: store.getState().scopedHostName ?? "",
          }),
          pick: (value) => store.getState().selectHost(value),
          reload: () => store.persist.rehydrate(),
        };
      },
      base: { hostId: HOST_ID, name: "MacBook Pro" },
      earlier: { hostId: "host-3", name: "Studio" },
      // Another machine with the same name: only the id differs from what
      // this window last saw.
      later: { hostId: "host-2", name: "MacBook Pro" },
      saved: (later) => ({
        scopedHostId: later.hostId,
        scopedHostName: later.name,
      }),
    });
  });
});
