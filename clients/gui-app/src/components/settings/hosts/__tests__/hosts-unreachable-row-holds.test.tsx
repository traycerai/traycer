import {
  findSettingsElement,
  MAC_NAME,
  machine,
  members,
  mountShell,
} from "./hosts-moved-computer-fixture";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { requireTeamHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  AWAY_HOST_ID,
  OTHER_HOST_ID,
  PERSONAL_ENV,
  recordNameOf,
  setAccountComputers,
  shownHostName,
  TEAM_ID,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { browserTabId } from "@/lib/browser-tab-identity";
import { useAuthStore } from "@/stores/auth/auth-store";

/** The unreachable computer's status reads: each fails, once `gate` lets it. */
const away = vi.hoisted(() => {
  const state = {
    asks: 0,
    gate: Promise.resolve(),
    refusing<T extends object>(client: T): T {
      return new Proxy(client, {
        get(target, key) {
          const value: unknown = Reflect.get(target, key, target);
          if (typeof value !== "function") return value;
          return (...args: readonly unknown[]): unknown => {
            if (
              (key === "request" || key === "requestWithSignal") &&
              args[0] === "environment.status"
            ) {
              state.asks += 1;
              return state.gate.then(() => {
                throw new Error("status read refused");
              });
            }
            const result: unknown = Reflect.apply(value, target, args);
            return key === "createRequesterForHostId" &&
              typeof result === "object" &&
              result !== null
              ? state.refusing(result)
              : result;
          };
        },
      });
    },
  };
  return state;
});

// The shared fixture stands in for this reader. The real one is what asks
// every computer for its status again.
vi.mock(
  "@/components/settings/personal/__tests__/local-pick-computer-away-mocks",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
    >()),
    hostsRunningConfigurationModule: (actual: object) => actual,
  }),
);
vi.mock("@/lib/host/binding-host-client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/host/binding-host-client")>();
  const resolve: typeof actual.resolveNamedHostClient = (binding, hostId) => {
    const client = actual.resolveNamedHostClient(binding, hostId);
    return client === null || hostId !== "host-g"
      ? client
      : away.refusing(client);
  };
  return { ...actual, resolveNamedHostClient: resolve };
});

beforeEach(() => {
  away.asks = 0;
  away.gate = Promise.resolve();
});

async function renderWithUnreachableComputer() {
  machine.place = { kind: "local" };
  const { tree, harness } = mountShell(undefined);
  setAccountComputers({ awayListed: true, awayConnectivity: "connectable" });
  world.registry = world.registry.map((item) =>
    item.hostId === WINDOW_HOST_ID ? { ...item, displayName: MAC_NAME } : item,
  );
  world.clients.set(
    AWAY_HOST_ID,
    away.refusing(
      requireTeamHostClient().createRequesterForHostId(AWAY_HOST_ID),
    ),
  );
  world.clients.set(
    OTHER_HOST_ID,
    requireTeamHostClient().createRequesterForHostId(OTHER_HOST_ID),
  );
  members.set(TEAM_ID, []);
  members.set(PERSONAL_ENV, [OTHER_HOST_ID]);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-me", username: "user-me" },
  });
  window.localStorage.setItem(
    recordNameOf(browserTabId()),
    JSON.stringify({
      state: {
        pick: { kind: "personal" },
        host: {
          environment: "personal",
          hostId: OTHER_HOST_ID,
          name: "D name",
        },
      },
      version: 1,
    }),
  );
  render(tree());
  await findSettingsElement(`hosts-list-row-${AWAY_HOST_ID}`);
  await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
  return harness.queryClient;
}

it("asks no unreachable computer again when a still-local one is picked", async () => {
  const queryClient = await renderWithUnreachableComputer();
  const asked = away.asks;

  fireEvent.click(screen.getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`));
  await waitFor(() => expect(shownHostName()).toBe(MAC_NAME));
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));

  expect(away.asks).toBe(asked);
});

it("keeps an unreachable computer listed and open while it is asked again", async () => {
  const queryClient = await renderWithUnreachableComputer();
  fireEvent.click(screen.getByTestId(`hosts-list-row-${AWAY_HOST_ID}`));
  await waitFor(() => expect(shownHostName()).toBe("G name"));

  const held = Promise.withResolvers<void>();
  away.gate = held.promise;
  const asked = away.asks;
  let settled: Promise<void> = Promise.resolve();
  act(() => {
    settled = queryClient.refetchQueries({
      queryKey: ["host", AWAY_HOST_ID, "environment.status"],
    });
  });
  await waitFor(() => expect(away.asks).toBeGreaterThan(asked));
  await waitFor(() =>
    expect(
      queryClient.getQueryCache().find({
        queryKey: ["host", AWAY_HOST_ID, "environment.status"],
        exact: false,
      })?.state.status,
    ).toBe("pending"),
  );

  expect(
    screen
      .getByTestId(`hosts-list-row-${AWAY_HOST_ID}`)
      .getAttribute("aria-current"),
  ).toBe("true");
  expect(shownHostName()).toBe("G name");

  await act(async () => {
    held.resolve();
    await settled;
  });
  expect(shownHostName()).toBe("G name");
});
