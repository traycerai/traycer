import { QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { HostNotificationBotServicePayload } from "@traycer/protocol/host/notifications/payloads";
import { BotServiceLines } from "@/components/chat/bot-service-lines";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import {
  chatProjection,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { botServiceEntry } from "@/stores/notifications/__tests__/bot-service-row-fixture";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { seedRows } from "./child-request-support";
import {
  BOT,
  EPIC_ID,
  HOST,
  TRANSCRIPT,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  rowOf,
  scene,
  settle,
} from "./chat-messages-old-history-helpers";
import {
  SceneProviders,
  type SceneProps,
} from "./chat-messages-old-history-support";

const openLink = vi.hoisted(() => vi.fn());
const openSettings = vi.hoisted(() => vi.fn());

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings }),
}));

type Stop = Parameters<typeof botServiceEntry>[0]["stop"];

const CREDITS: Stop = { cause: "credits", account: null };
const SIGN_IN: Stop = { cause: "sign_in", account: "Priya’s Account" };

function file(
  chatId: string,
  stop: Pick<
    HostNotificationBotServicePayload,
    "cause" | "account" | "providerId" | "profileId"
  >,
  updatedAt: number,
): void {
  seedRows([botServiceEntry({ epicId: EPIC_ID, chatId, updatedAt, stop })]);
}

beforeEach(() => {
  useProvidersFocusStore.getState().clearFocusHarnessId();
});

afterEach(() => {
  cleanup();
  useHostNotificationsStore.getState().reset();
  openLink.mockReset();
  openSettings.mockReset();
});

describe("BotServiceLines", () => {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.test/sign-in",
    authnBaseUrl: "https://auth.traycer.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
  });

  function mountLines(): HTMLElement {
    return render(
      <RunnerHostContext.Provider value={runnerHost}>
        <ChatTileSessionContext
          value={{ epicId: EPIC_ID, address: BOT, hostId: HOST }}
        >
          <BotServiceLines />
        </ChatTileSessionContext>
      </RunnerHostContext.Provider>,
    ).container;
  }

  it("says the bot is out of credits and opens billing from it", () => {
    file(BOT, CREDITS, 10);
    mountLines();

    expect(screen.getByText("Out of credits")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Add credits" }));

    expect(openLink.mock.calls).toEqual([
      [expect.stringMatching(/\/billing$/), "account", expect.anything()],
    ]);
  });

  it.each([
    {
      names: "a provider's profile",
      stop: { ...SIGN_IN, providerId: "claude-code", profileId: "profile-1" },
      focus: {
        focusHarnessId: "claude",
        focusHostId: HOST,
        focusProfileId: "profile-1",
        startSignIn: true,
      },
    },
    {
      names: "a provider alone",
      stop: { ...SIGN_IN, providerId: "claude-code" },
      focus: {
        focusHarnessId: "claude",
        focusHostId: HOST,
        focusProfileId: null,
        startSignIn: false,
      },
    },
    {
      names: "neither",
      stop: SIGN_IN,
      focus: {
        focusHarnessId: null,
        focusHostId: null,
        focusProfileId: null,
        startSignIn: false,
      },
    },
  ])(
    "opens Providers to sign in again when the row names $names",
    ({ stop, focus }) => {
      file(BOT, stop, 10);
      mountLines();

      expect(
        screen.getByText("Sign-in to Priya’s Account ran out"),
      ).toBeDefined();
      fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));

      expect(useProvidersFocusStore.getState()).toMatchObject(focus);
      expect(openSettings.mock.calls).toEqual([
        [expect.objectContaining({ section: "providers" })],
      ]);
    },
  );

  it("draws nothing for another chat of the task", () => {
    file("chat-other", CREDITS, 10);

    expect(mountLines().innerHTML).toBe("");
  });

  it("draws nothing for a post that did not go out", () => {
    file(BOT, { cause: "post_failed", account: null }, 10);

    expect(mountLines().innerHTML).toBe("");
  });

  it("takes a dismissed line away until the same cause is filed again", () => {
    file(BOT, CREDITS, 10);
    mountLines();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Out of credits")).toBeNull();

    file(BOT, CREDITS, 20);
    expect(screen.getByText("Out of credits")).toBeDefined();
  });
});

describe("the bot's lines in the transcript", () => {
  beforeEach(installOldHistoryEnvironment);

  afterEach(() => {
    cleanup();
    cleanUpOldHistoryEnvironment();
  });

  function mountTile(props: SceneProps): void {
    warmEpic(EPIC_ID, [
      chatProjection(BOT, { title: "Reviewer", chatKind: "bot" }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("the task is not warm");
    handleHostIds.set(handle, HOST);
    render(
      <ChatTileSessionContext
        value={{ epicId: EPIC_ID, address: BOT, hostId: HOST }}
      >
        <SceneProviders
          client={new QueryClient()}
          handle={handle}
          scene={props}
        />
      </ChatTileSessionContext>,
    );
  }

  it.each([
    { view: "the bot's conversation", courierSkin: true },
    { view: "the Detailed view", courierSkin: false },
  ])("stand under the last message in $view", async ({ courierSkin }) => {
    mountTile({ ...scene(null, TRANSCRIPT), courierSkin });
    await settle();

    act(() => {
      file(BOT, SIGN_IN, 10);
    });
    await settle();

    const last = rowOf("message-3");
    if (last === null) throw new Error("the last message is not drawn");
    expect(
      last.compareDocumentPosition(
        screen.getByText("Sign-in to Priya’s Account ran out"),
      ),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});
