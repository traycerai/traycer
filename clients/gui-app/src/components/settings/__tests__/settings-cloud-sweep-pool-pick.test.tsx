import { vi } from "vitest";
import { cleanup, type RenderResult } from "@testing-library/react";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { afterEach, describe, expect, it } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  RAW_REFUSAL,
  refusalReport,
  renderSection,
  resetRecords,
  registerSweepHarness,
} from "./settings-cloud-sweep-support";
import { SETTINGS_SECTIONS } from "@/lib/settings-sections";
import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (original) => {
    const actual =
      await original<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    const { recordingRouting } = await import("./settings-cloud-sweep-record");
    return { ...actual, ...recordingRouting(actual) };
  },
);
vi.mock("@/hooks/host/use-host-stream-client-for", async (original) => {
  const actual =
    await original<typeof import("@/hooks/host/use-host-stream-client-for")>();
  const { recordingStreamBinding } =
    await import("./settings-cloud-sweep-record");
  return {
    ...actual,
    useHostStreamClientFor: recordingStreamBinding(
      actual.useHostStreamClientFor,
    ),
  };
});
vi.mock("@/hooks/host/use-host-queries", async (original) => {
  const actual =
    await original<typeof import("@/hooks/host/use-host-queries")>();
  const { recordingQueries } = await import("./settings-cloud-sweep-record");
  return {
    ...actual,
    useHostQueries: recordingQueries(actual.useHostQueries),
    useHostQueriesWithResponseMap: recordingQueries(
      actual.useHostQueriesWithResponseMap,
    ),
  };
});
vi.mock("@/hooks/host/use-host-query", async (original) => {
  const actual = await original<typeof import("@/hooks/host/use-host-query")>();
  const { recordingRead } = await import("./settings-cloud-sweep-record");
  return {
    ...actual,
    useHostQuery: recordingRead(actual.useHostQuery),
    useHostQueryWithResponseMap: recordingRead(
      actual.useHostQueryWithResponseMap,
    ),
  };
});
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { sweepHostOptions } = await import("./settings-cloud-sweep-hosts");
  const options = sweepHostOptions();
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (original) => ({
  ...(await original<typeof import("@/hooks/chats/use-cloud-chat-queries")>()),
  useCloudChatViewerId: () => "user-me",
}));

const POOL_TEXT =
  /The server pool does not serve this method|This needs one of your computers|E_COMPUTER_NEEDED/;

registerSweepHarness("phone");
afterEach(() => {
  cleanup();
  resetSettingsOpenIntentForTests();
});

/** What Settings holds as its pick and host scope, for a failure to print. */
interface ScopeState {
  readonly pick: EnvironmentPick | null;
  readonly pendingHostId: string | null;
  readonly hostSelections: ReadonlyArray<string | undefined>;
}

function scopeState(): ScopeState {
  const { pick } = useSettingsEnvironmentPickStore.getState();
  const { hostByEnvironment, pendingHostId } =
    useSettingsHostScopeStore.getState();
  return {
    pick,
    pendingHostId,
    hostSelections: Object.values(hostByEnvironment).map((s) => s?.hostId),
  };
}

function namesPool(state: ScopeState): boolean {
  return (
    (state.pick?.kind === "local" && state.pick.hostId === POOL_HOST_ID) ||
    state.pendingHostId === POOL_HOST_ID ||
    state.hostSelections.includes(POOL_HOST_ID)
  );
}

const SCOPED_SECTIONS = SETTINGS_SECTIONS.filter(
  (section) => section.group === "personal" || section.group === "host",
).map((section) => section.id);

/** Visits every Environment and Host section under whatever the pick has become. */
async function visitScopedSections(): Promise<string[]> {
  const problems: string[] = [];
  for (const section of SCOPED_SECTIONS) {
    resetRecords();
    let view: RenderResult;
    try {
      view = await renderSection(section);
    } catch (error) {
      problems.push(`${section}: threw ${String(error).slice(0, 90)}`);
      cleanup();
      continue;
    }
    for (const line of refusalReport().filter(
      (l) => !problems.includes(`${section}: ${l}`),
    ))
      problems.push(`${section}: ${line}`);
    if (POOL_TEXT.test(view.container.textContent))
      problems.push(`${section}: pool refusal text on screen`);
    if (RAW_REFUSAL.test(view.container.textContent))
      problems.push(`${section}: raw refusal on screen`);
    cleanup();
  }
  return problems;
}

describe("Settings opened naming Traycer cloud as the machine, served by Traycer cloud", () => {
  it("keeps the pool out of the pick, renders Permissions and sends nothing to the cloud when it opens with the cloud as the host", async () => {
    armSettingsOpenIntent({
      section: "permissions",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: POOL_HOST_ID,
    });
    let permissions = "rendered";
    const opening: string[] = [];
    try {
      const view = await renderSection("permissions");
      opening.push(...refusalReport());
      if (POOL_TEXT.test(view.container.textContent))
        opening.push("pool refusal text on screen");
      if (RAW_REFUSAL.test(view.container.textContent))
        opening.push("raw refusal on screen");
    } catch (error) {
      permissions = `threw ${String(error).slice(0, 60)}`;
    }
    cleanup();

    const state = scopeState();
    const visits = await visitScopedSections();
    expect(namesPool(state), JSON.stringify(state)).toBe(false);
    expect({ permissions, opening, visits }).toEqual({
      permissions: "rendered",
      opening: [],
      visits: [],
    });
  });
});
