import "../../../../../__tests__/test-browser-apis";
import "@/components/settings/environment/__tests__/environment-mcp-servers-test-support";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  IWebhookLinkSource,
  OpenedWebhookLink,
} from "@traycer-clients/shared/platform/runner-host";
import type { HostRpcRegistry } from "@/lib/host";
import { WebhookLinkBridge } from "@/components/layout/bridges/webhook-link-bridge";
import {
  mountSignedInTeamPage,
  poolSource,
  teamPageSignedIn,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { ENVIRONMENT_CLOUD_QUERY_SCOPE } from "@/hooks/environment/use-environment-cloud";
import { hostQueryKeys } from "@/lib/query-keys";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  setSystemModalsAvailable,
  setSystemTabModalApi,
} from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";

type EnvironmentList = ResponseOfMethod<HostRpcRegistry, "environment.list">;

const LIST: EnvironmentList = {
  environments: [
    {
      environmentId: "env-mine",
      ownerKind: "user",
      ownerId: "user-me",
      roomId: "room-mine",
      label: "Personal",
      effectiveRole: "owner",
      kind: "personal",
      hostCount: 1,
      providerHandle: null,
    },
    {
      environmentId: "env-team",
      ownerKind: "organization",
      ownerId: "team-a",
      roomId: "room-team",
      label: "Acme",
      effectiveRole: "editor",
      kind: "team",
      hostCount: 1,
      providerHandle: "handle-a",
    },
  ],
};

/** A pick of the person's, which only a named environment they have replaces. */
const BEFORE = { kind: "team", environmentId: "env-before" } as const;

const SETTINGS_AT_WEBHOOK = {
  section: "mcp-servers",
  tab: "webhook",
  draft: null,
  hostId: null,
  resetToGeneral: false,
};

/** The shell's link source, with the listeners it holds. */
function fakeLinks() {
  const listeners = new Set<(link: OpenedWebhookLink) => void>();
  const source: IWebhookLinkSource = {
    onOpened: (handler) => {
      listeners.add(handler);
      return { dispose: () => listeners.delete(handler) };
    },
  };
  return {
    source,
    listeners,
    open: (link: OpenedWebhookLink) => {
      act(() => {
        for (const listener of listeners) listener(link);
      });
    },
  };
}

/** Records each opening of Settings with the environment picked at that moment. */
function watchSettings() {
  const opened = vi.fn();
  setSystemTabModalApi(
    systemTabModalApiFixture((input) => {
      opened(input, useSettingsEnvironmentPickStore.getState().pick);
    }),
  );
  return opened;
}

async function mountBridge(
  list: (() => EnvironmentList | Promise<EnvironmentList>) | null,
  webhookLinks: IWebhookLinkSource | null,
) {
  const page = mountSignedInTeamPage(
    poolSource("editor"),
    list === null ? {} : { "environment.list": list },
  );
  await teamPageSignedIn();
  useSettingsEnvironmentPickStore.getState().setPick(BEFORE);
  const view = render(
    <RunnerHostProvider runnerHost={createFakeRunnerHost({ webhookLinks })}>
      <WebhookLinkBridge />
    </RunnerHostProvider>,
    { wrapper: page.Wrapper },
  );
  return { ...view, queryClient: page.queryClient };
}

/** The bridge where Settings can open, over a shell's links. */
async function listening(
  list: (() => EnvironmentList | Promise<EnvironmentList>) | null,
) {
  setSystemModalsAvailable(true);
  const links = fakeLinks();
  const view = await mountBridge(list, links.source);
  return { links, view };
}

/** Wait for the first link to unmount before invalidating or opening it again. */
async function openTeamLink(list: () => EnvironmentList) {
  const opened = watchSettings();
  const { links, view } = await listening(list);
  const link = { environmentId: "env-team" };
  const cache = view.queryClient.getQueryCache();
  const queryKey = hostQueryKeys.methodScope(
    ENVIRONMENT_CLOUD_QUERY_SCOPE,
    "environment.list",
  );
  const active = () => cache.findAll({ queryKey, type: "active" });
  const released = Promise.withResolvers<void>();
  // The list can switch keys during sign-in. Only its release after Settings
  // opens tells us the bridge has finished handling the link.
  opened.mockImplementationOnce(() => {
    expect(active()).toHaveLength(1);
    const stop = cache.subscribe(({ type }) => {
      if (type !== "observerRemoved" || active().length > 0) return;
      stop();
      released.resolve();
    });
  });
  links.open(link);
  await released.promise;
  expect(opened).toHaveBeenCalledTimes(1);
  return { links, link, opened, view };
}

afterEach(() => {
  cleanup();
  setSystemModalsAvailable(false);
  setSystemTabModalApi(null);
  useSettingsEnvironmentPickStore.setState(
    useSettingsEnvironmentPickStore.getInitialState(),
    true,
  );
});

describe("<WebhookLinkBridge />", () => {
  it("opens Settings at once for a link that names no environment, and stops listening when it goes", async () => {
    const opened = watchSettings();
    const { links, view } = await listening(() => LIST);

    links.open({ environmentId: null });

    expect(opened).toHaveBeenCalledExactlyOnceWith(SETTINGS_AT_WEBHOOK, BEFORE);
    view.unmount();
    expect(links.listeners.size).toBe(0);
  });

  it.each([
    {
      named: "env-team",
      shown: "that team",
      pick: { kind: "team", environmentId: "env-team" },
    },
    {
      named: "env-mine",
      shown: "Personal",
      pick: { kind: "personal" },
    },
    { named: "env-gone", shown: "where it already is", pick: BEFORE },
  ])(
    "shows $shown before opening Settings for a link naming $named",
    async ({ named, pick }) => {
      const opened = watchSettings();
      const { links } = await listening(() => LIST);

      links.open({ environmentId: named });

      await waitFor(() => expect(opened).toHaveBeenCalled());
      expect(opened).toHaveBeenCalledExactlyOnceWith(SETTINGS_AT_WEBHOOK, pick);
    },
  );

  it("stops reading the environments once it has opened Settings", async () => {
    const read = vi.fn(() => LIST);
    const { view } = await openTeamLink(read);
    const reads = read.mock.calls.length;

    await act(() => view.queryClient.invalidateQueries());

    expect(read).toHaveBeenCalledTimes(reads);
  });

  it("opens Settings again for the same link a second time", async () => {
    const { links, link, opened } = await openTeamLink(() => LIST);

    links.open(link);

    await waitFor(() => expect(opened).toHaveBeenCalledTimes(2));
  });

  it("opens nothing until the environments have been read", async () => {
    const opened = watchSettings();
    let answer: (list: EnvironmentList) => void = () => undefined;
    const reading = new Promise<EnvironmentList>((resolve) => {
      answer = resolve;
    });
    const read = vi.fn(() => reading);
    const { links } = await listening(read);

    links.open({ environmentId: "env-team" });
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(opened).not.toHaveBeenCalled();

    await act(async () => {
      answer(LIST);
      await reading;
    });

    await waitFor(() => expect(opened).toHaveBeenCalled());
    expect(opened).toHaveBeenCalledExactlyOnceWith(SETTINGS_AT_WEBHOOK, {
      kind: "team",
      environmentId: "env-team",
    });
  });

  it("opens Settings where it is when the environments can't be read", async () => {
    const opened = watchSettings();
    const { links } = await listening(null);

    links.open({ environmentId: "env-team" });

    await waitFor(() => expect(opened).toHaveBeenCalled());
    expect(opened).toHaveBeenCalledExactlyOnceWith(SETTINGS_AT_WEBHOOK, BEFORE);
  });

  it("listens only once Settings can open", async () => {
    const links = fakeLinks();
    await mountBridge(() => LIST, links.source);
    expect(links.listeners.size).toBe(0);

    act(() => setSystemModalsAvailable(true));

    expect(links.listeners.size).toBe(1);
  });

  it("does nothing with a shell that has no such links", async () => {
    const opened = watchSettings();
    setSystemModalsAvailable(true);

    await mountBridge(() => LIST, null);

    expect(opened).not.toHaveBeenCalled();
  });
});
