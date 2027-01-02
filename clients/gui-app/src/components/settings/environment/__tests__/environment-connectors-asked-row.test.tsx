import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  githubItem,
  json,
  mountGithub,
  newWorld,
  renderPage,
} from "./environment-connectors-github-test-support";
import { holdNext, settled } from "./environment-connectors-plain-row-support";
import {
  CONNECTOR_SERVICES_PATH,
  MCP_SERVERS_PATH,
  githubAccount,
} from "./environment-connectors-support";
import { teamPageSignedIn } from "./team-configuration-test-support";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import { connectorAnchor } from "@/stores/settings/connectors-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  askAddressedPage,
  useAskedPartWaits,
  useSettingsScopeStore,
} from "@/stores/settings/settings-scope-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

function mountPage() {
  return mountGithub(newWorld([githubAccount(1, {})]), "editor", [], []);
}

/** What an address naming GitHub's row asks of the page. */
function askForGithub(): void {
  askAddressedPage("mcp-servers", null, "github");
}

/** The page as that address opens it, with its services read unanswered. */
async function openAtGithubRow() {
  const harness = mountPage();
  const read = holdNext(harness, `GET ${CONNECTOR_SERVICES_PATH}`);
  // A sign-in drops what an address asked, so the ask is made after it.
  await teamPageSignedIn();
  askForGithub();
  renderPage(harness);
  await read.asked();
  return { harness, read };
}

/** Whether a row the address asked for still waits to be gone to. */
const waits = () =>
  renderHook(() => useAskedPartWaits("mcp-servers")).result.current;
const reveal = () => useSettingsSearchStore.getState().pendingReveal;

afterEach(() => {
  useSettingsScopeStore.getState().reset();
  useSettingsSearchStore.setState({ pendingReveal: null });
});

describe("the row an address asks Connectors for", () => {
  it("is gone to only once the connector list is read", async () => {
    const { harness, read } = await openAtGithubRow();
    expect(reveal()).toBeNull();
    expect(waits()).toBe(true);

    read.release(null);
    await githubItem();
    await settled(harness);

    expect(reveal()).toMatchObject({
      section: "mcp-servers",
      anchor: connectorAnchor("github"),
    });
    expect(waits()).toBe(false);

    act(() => useSettingsSearchStore.setState({ pendingReveal: null }));
    await act(() =>
      harness.queryClient.invalidateQueries({
        queryKey: connectorServicesEnvironmentKey("env-a"),
      }),
    );
    await settled(harness);
    expect(reveal()).toBeNull();
  });

  it("waits while the list on screen is being read again", async () => {
    const harness = mountPage();
    renderPage(harness);
    await githubItem();
    await settled(harness);

    const reread = holdNext(harness, `GET ${CONNECTOR_SERVICES_PATH}`);
    act(() => {
      void harness.queryClient.invalidateQueries({
        queryKey: connectorServicesEnvironmentKey("env-a"),
      });
    });
    await reread.asked();
    act(askForGithub);
    expect(reveal()).toBeNull();
    expect(waits()).toBe(true);

    reread.release(null);
    await waitFor(() =>
      expect(reveal()).toMatchObject({ anchor: connectorAnchor("github") }),
    );
  });

  it("is gone to where GitHub shows alone, the other connectors unread", async () => {
    const harness = mountPage();
    harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, () => json(500, {}));
    await teamPageSignedIn();
    askForGithub();
    renderPage(harness);

    expect(
      await screen.findByText(/^Couldn't read .+ connectors\.$/),
    ).toBeTruthy();
    await githubItem();
    await waitFor(() =>
      expect(reveal()).toMatchObject({ anchor: connectorAnchor("github") }),
    );
  });

  it("is not gone to once the person acted before the list was read", async () => {
    const { harness, read } = await openAtGithubRow();
    useSettingsEnvironmentPickStore.getState().startFollow();

    read.release(null);
    await githubItem();
    await settled(harness);

    // The ask was looked at and dropped, not still waiting.
    expect(waits()).toBe(false);
    expect(reveal()).toBeNull();
  });
});
