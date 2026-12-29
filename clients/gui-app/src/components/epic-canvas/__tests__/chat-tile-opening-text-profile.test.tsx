import "./chat-tile-queue-edit-stubs";
import "./chat-tile-opening-text-stubs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import * as availability from "@/hooks/agent/use-host-reachability";
import * as directory from "@/hooks/host/use-host-directory-entry";
import { typeInto } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { rememberComputerLook } from "@/components/chat/computer-model-look";
import { computerModelLookKey } from "@/lib/persist/keys";
import * as hostClients from "@/hooks/host/use-host-client-for-host-id";
import { tileHostClient } from "./chat-tile-queue-edit-captures";
import { MOCK_HOST_CLIENT } from "./chat-tile-evicted-send-mock-state";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  legacyProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import { BOX_LISTS, watchHostCalls } from "./chat-tile-box-lists";
import {
  botChat,
  cleanUpPagedTileTest,
  NEWEST,
  openPagedTile,
  resetPagedTileTest,
  rowId,
  rowsOnScreen,
} from "./chat-tile-paged-scene";
import { box, sayYes, sendText } from "./chat-tile-opening-text-scene";

beforeEach(resetPagedTileTest);
afterEach(() => {
  cleanUpPagedTileTest();
  vi.restoreAllMocks();
  tileHostClient.current = null;
  window.localStorage.removeItem(key);
});

const providers = {
  native: null,
  providers: [
    providerState({
      providerId: "claude-code",
      authStatus: "authenticated",
      profiles: [
        legacyProfile({
          profileId: "local",
          label: "Local",
          enabled: true,
          kind: "ambient",
          authStatus: "authenticated",
        }),
      ],
    }),
  ],
};

const key = computerModelLookKey(
  "owner-1",
  "host-test",
  JSON.stringify(["claude", null, {}]),
);

async function coldTile(ordinary: boolean) {
  const last = "providers.list";
  rememberComputerLook(key, {
    slug: "claude-sonnet",
    label: "Sonnet",
    catalogAt: 1,
    account: { profileId: "before", label: "Previous", accentColor: null },
    accountAt: 1,
  });
  const tab = renderHook(useTabHostClient).result.current;
  if (!tab) throw new Error("expected the tab's host client");
  const client: typeof tab = Object.assign({}, tab, MOCK_HOST_CLIENT);
  tileHostClient.current = client;
  vi.spyOn(availability, "useHostReachability").mockReturnValue({
    status: "reachable",
    hostKind: "local",
    hostLabel: "Computer",
    basis: "directory",
    unavailability: null,
  });
  const entry = client.getActiveHost();
  if (entry === null) throw new Error("expected a local computer");
  const own = { ...entry, owner: { kind: "user" as const, id: "owner-1" } };
  vi.spyOn(directory, "useHostDirectoryEntry").mockImplementation((id) =>
    id === own.hostId ? own : null,
  );
  vi.spyOn(hostClients, "useHostClientForHostId").mockImplementation((host) =>
    host === client.getActiveHostId() ? client : null,
  );
  const answers = new Map(BOX_LISTS);
  answers.set("providers.list", providers);
  const held = Promise.withResolvers<void>();
  const answer = answers.get(last);
  answers.set(
    last,
    held.promise.then(() => answer),
  );
  const asked = watchHostCalls(answers, Promise.resolve());
  vi.spyOn(client, "requestWithSignal").mockImplementation(
    (method) => client.request(method, {}) as never,
  );
  const stream = await openPagedTile();
  const chat = botChat(true);
  if (ordinary) sayYes(stream, chat);
  else sendText(stream, chat);
  await settleLegendList();
  return { stream, chat, asked, held };
}

it("removes the last sign-in on Enter and keeps it off across the first snapshot", async () => {
  const { stream, chat, asked, held } = await coldTile(false);
  expect(rowsOnScreen()).toContain(rowId(NEWEST));
  expect(asked.filter((method) => method === "providers.list")).toHaveLength(1);
  const previous = () =>
    screen.queryByRole("button", { name: /Sonnet.*last known sign-in: P/i });
  expect(previous()).not.toBeNull();
  const editor = box();
  typeInto(editor, "check");
  typeInto(editor, "{Enter}");
  expect(previous()).toBeNull();
  sayYes(stream, chat);
  await settleLegendList();
  expect(box()).toBe(editor);
  expect(previous()).toBeNull();
  await act(() => {
    held.resolve();
    return held.promise;
  });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /Sonnet.*Local/i })).toBeTruthy(),
  );
  expect(asked.filter((method) => method === "providers.list")).toHaveLength(1);
});

it("shows the last sign-in on an ordinary snapshot until the live answer", async () => {
  const { held } = await coldTile(true);
  expect(rowsOnScreen()).toContain(rowId(NEWEST));
  const editor = box();
  expect(
    screen.getByRole("button", { name: /Sonnet.*last known sign-in: P/i }),
  ).toBeTruthy();
  await act(() => {
    held.resolve();
    return held.promise;
  });
  await screen.findByRole("button", { name: /Sonnet.*Local/i });
  expect(
    screen.queryByRole("button", { name: /last known sign-in/i }),
  ).toBeNull();
  expect(box()).toBe(editor);
});
