import { afterEach, describe, expect, it } from "vitest";
import {
  __resetAgentActivityStoreForTests,
  __setHostAgentActivityStateForTests,
  getEpicAgentActivity,
  markAgentActivityReconnecting,
  useAgentActivityStore,
} from "@/stores/agent-activity-store";

/**
 * Each full state frame replaces only its own host's activity.
 */

const LOCAL_HOST = "host-local";
const REMOTE_HOST = "host-remote";
const CLOUD_EPIC = "cloud-homed-epic";

afterEach(() => {
  __resetAgentActivityStoreForTests();
});

describe("agent activity across hosts", () => {
  it("reflects a REMOTE host's agents on a cloud-homed epic", () => {
    __setHostAgentActivityStateForTests(
      REMOTE_HOST,
      { [CLOUD_EPIC]: { working: ["remote-agent"], turn: ["remote-agent"] } },
      "local",
      null,
    );

    const activity = getEpicAgentActivity(CLOUD_EPIC);
    expect([...activity.working]).toEqual(["remote-agent"]);
    expect([...activity.turn]).toEqual(["remote-agent"]);
  });

  it("unions two hosts working the same epic instead of the last frame winning", () => {
    __setHostAgentActivityStateForTests(
      LOCAL_HOST,
      { [CLOUD_EPIC]: { working: ["local-agent"], turn: [] } },
      "local",
      null,
    );
    __setHostAgentActivityStateForTests(
      REMOTE_HOST,
      { [CLOUD_EPIC]: { working: ["remote-agent"], turn: ["remote-agent"] } },
      "local",
      null,
    );

    const activity = getEpicAgentActivity(CLOUD_EPIC);
    expect([...activity.working].sort()).toEqual([
      "local-agent",
      "remote-agent",
    ]);
    expect([...activity.turn]).toEqual(["remote-agent"]);
  });

  it("scopes a host's disconnect wipe to that host", () => {
    __setHostAgentActivityStateForTests(
      LOCAL_HOST,
      { [CLOUD_EPIC]: { working: ["local-agent"], turn: [] } },
      "local",
      null,
    );
    __setHostAgentActivityStateForTests(
      REMOTE_HOST,
      { [CLOUD_EPIC]: { working: ["remote-agent"], turn: [] } },
      "local",
      null,
    );

    useAgentActivityStore.getState().resetHost(REMOTE_HOST);

    expect([...getEpicAgentActivity(CLOUD_EPIC).working]).toEqual([
      "local-agent",
    ]);
  });

  it("keeps bucket identity for the single-host case", () => {
    __setHostAgentActivityStateForTests(
      LOCAL_HOST,
      { [CLOUD_EPIC]: { working: ["local-agent"], turn: [] } },
      "local",
      null,
    );
    const first = getEpicAgentActivity(CLOUD_EPIC);
    const second = getEpicAgentActivity(CLOUD_EPIC);
    // The union must not allocate on every read, or every activity consumer
    // re-renders on any unrelated store write.
    expect(second).toBe(first);
  });

  it("keeps MERGED identity across reads while byHost is unchanged", () => {
    __setHostAgentActivityStateForTests(
      LOCAL_HOST,
      { [CLOUD_EPIC]: { working: ["local-agent"], turn: [] } },
      "local",
      null,
    );
    __setHostAgentActivityStateForTests(
      REMOTE_HOST,
      { [CLOUD_EPIC]: { working: ["remote-agent"], turn: [] } },
      "cloud",
      null,
    );

    const first = getEpicAgentActivity(CLOUD_EPIC);
    const second = getEpicAgentActivity(CLOUD_EPIC);
    // Stable identity lets agentActivityTiers reuse its cached result
    // when an unrelated write triggers a selector.
    expect(second).toBe(first);
    expect([...first.working].sort()).toEqual(["local-agent", "remote-agent"]);
  });

  it("re-merges after a write rather than serving the stale union", () => {
    __setHostAgentActivityStateForTests(
      LOCAL_HOST,
      { [CLOUD_EPIC]: { working: ["local-agent"], turn: [] } },
      "local",
      null,
    );
    __setHostAgentActivityStateForTests(
      REMOTE_HOST,
      { [CLOUD_EPIC]: { working: ["remote-agent"], turn: [] } },
      "cloud",
      null,
    );
    const before = getEpicAgentActivity(CLOUD_EPIC);

    __setHostAgentActivityStateForTests(
      REMOTE_HOST,
      { [CLOUD_EPIC]: { working: ["remote-agent-2"], turn: [] } },
      "cloud",
      null,
    );

    const after = getEpicAgentActivity(CLOUD_EPIC);
    expect(after).not.toBe(before);
    expect([...after.working].sort()).toEqual([
      "local-agent",
      "remote-agent-2",
    ]);
  });

  it("marks EVERY host's view reconnecting on a local-replica disconnect", () => {
    __setHostAgentActivityStateForTests(
      LOCAL_HOST,
      { [CLOUD_EPIC]: { working: ["local-agent"], turn: [] } },
      "local",
      null,
    );
    __setHostAgentActivityStateForTests(
      REMOTE_HOST,
      { [CLOUD_EPIC]: { working: ["remote-agent"], turn: [] } },
      "cloud",
      null,
    );

    markAgentActivityReconnecting();

    // "Every view we hold is now stale" is what the disconnect hook means, and
    // a multi-host fixture is the only place that scoping can be asserted.
    const byHost = useAgentActivityStore.getState().byHost;
    expect(byHost.get(LOCAL_HOST)?.connectionStatus).toBe("reconnecting");
    expect(byHost.get(REMOTE_HOST)?.connectionStatus).toBe("reconnecting");
    // It degrades the connection only - the rows themselves survive, because a
    // disconnect is not a truth reset.
    expect([...getEpicAgentActivity(CLOUD_EPIC).working].sort()).toEqual([
      "local-agent",
      "remote-agent",
    ]);
  });
});
