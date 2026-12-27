/**
 * Team sandbox agent reference chip clicks decided by the serving peer's
 * `chat.subscribe` version, including pane placement and other-tab tiles.
 */
import {
  AT_THE_LINE,
  CHAT_A,
  CHAT_A_ID,
  CHAT_B_ID,
  PUBLIC_A,
  addressOf,
  answerWithPublicId,
  chipOfChatA,
  clickAndHold,
  holdReCheck,
  listedReady,
  mocks,
  renderMarkdown,
  serveChat,
  servingChatSubscribe,
  hostIs,
  serving,
  statePublicIds,
  toastError,
} from "./agent-reference-chip-harness";

import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";

import {
  HOST_ID,
  OPEN_TASK_ID,
  OWNER_KEY,
  answerListWith,
  openEpicListing,
  resolveCalls,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { publishEnvironmentArmScope } from "@/hooks/environment/use-environment-arms";
import { useAddressServingHost } from "@/lib/chats/address-open-serving";
import { readChatOpenExpectation } from "@/lib/chats/chat-open-expectations";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import { evictFromList } from "@/lib/chats/test-support/listed-epic";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";

import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";

// The hosts this window holds a session with: a host that runs, and has one, is
// the only one whose list can say it dropped a chat.
const sessions = vi.hoisted(() => new Set<string>());

vi.mock(
  "@traycer-clients/shared/host-transport/remote",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote")
    >()),
    hasReadyRemoteSession: (hostId: string) => sessions.has(hostId),
  }),
);

describe("a click on a chat of a team sandbox, decided by the chat.subscribe of the peer that serves it", () => {
  it.each(["running", "away"] as const)(
    "opens a chip with no owner on record on its host at once, asking no witness, with that host %s",
    async (at) => {
      const client = serveChat(AT_THE_LINE);
      hostIs(at);
      const handle = openEpicListing({ chats: [{ ...CHAT_A, userId: null }] });
      renderMarkdown(handle, `Ask ${CHAT_A_ID} now.`);

      fireEvent.click(await chipOfChatA());

      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(mocks.openTile.mock.calls[0]?.[0]).toMatchObject({
        node: { id: CHAT_A_ID, hostId: HOST_ID },
      });
      expect(client.sessions).toHaveLength(0);
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  const SERVED_FROM = [
    {
      owner: AT_THE_LINE,
      pool: AT_THE_LINE - 1,
      at: "away",
      opens: "filed",
    },
    {
      owner: AT_THE_LINE,
      pool: AT_THE_LINE - 1,
      at: "running",
      opens: "filed",
    },
    {
      owner: AT_THE_LINE - 1,
      pool: AT_THE_LINE,
      at: "away",
      opens: "filed",
    },
    {
      owner: AT_THE_LINE - 1,
      pool: AT_THE_LINE,
      at: "running",
      opens: "unpinned",
    },
  ] as const;

  it.each(SERVED_FROM)(
    "opens the old lookup's winner $opens with the host at 1.$owner, the pool at 1.$pool, and the chat $at",
    async ({ owner, pool, at, opens }) => {
      serveChat(pool);
      hostIs(at);
      const held = await clickAndHold(listedReady(), CHAT_A_ID, owner);
      await held.releaseAndSettle();

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(
        readChatOpenExpectation(addressOf(CHAT_A_ID)) === null
          ? "unpinned"
          : "filed",
      ).toBe(opens);
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      change: "a replacement public id",
      publicId: "e1d2c3b4-a596-4778-8695-a4b3c2d1e0f9",
    },
    { change: "an unknown id", publicId: null },
    {
      change: "a case-only spelling",
      publicId: PUBLIC_A.toUpperCase(),
    },
  ])(
    "keeps the drawn expectation for $change on a pool without a public-id check",
    async ({ publicId }) => {
      serveChat(AT_THE_LINE - 1);
      hostIs("away");
      const handle = listedReady();
      const held = await clickAndHold(handle, CHAT_A_ID, AT_THE_LINE);
      act(() => {
        if (publicId === null) answerListWith(handle, []);
        else statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId }]);
      });
      await held.releaseAndSettle();

      await waitFor(() => expect(mocks.openTile).toHaveBeenCalledTimes(1));
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))?.expected).toEqual({
        ownerUserId: OWNER_KEY,
        publicId: PUBLIC_A,
      });
    },
  );

  it("refuses reuse if a tile arrives and the public id changes while the re-check is out", async () => {
    serveChat(AT_THE_LINE);
    hostIs("away");
    const handle = listedReady();
    const held = await clickAndHold(handle, CHAT_A_ID, AT_THE_LINE);
    act(() => {
      const store = useEpicCanvasStore.getState();
      store.openEpicTabWithId("tab-open", OPEN_TASK_ID, "Task");
      for (const [id, instanceId, name] of [
        [CHAT_A_ID, "held-chat", "Fix the build"],
        [CHAT_B_ID, "bystander", "Another chat"],
      ]) {
        store.openTileInTab(
          "tab-open",
          makeOpenableNodeRef({
            id,
            instanceId,
            type: "chat",
            name,
            hostId: HOST_ID,
          }),
        );
      }
      statePublicIds(handle, [
        { chatId: CHAT_A_ID, publicId: "e1d2c3b4-a596-4778-8695-a4b3c2d1e0f9" },
      ]);
    });
    const before = useEpicCanvasStore.getState().canvasByTabId["tab-open"];
    await held.releaseAndSettle();

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "No agent you can open matches this reference.",
      ),
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(useEpicCanvasStore.getState().canvasByTabId["tab-open"]).toBe(
      before,
    );
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });

  it("files the drawn expectation for a host-answered chip even on a 1.48 pool", async () => {
    serveChat(AT_THE_LINE - 1);
    hostIs("away");
    servingChatSubscribe(AT_THE_LINE, HOST_ID);
    answerWithPublicId();
    renderMarkdown(openEpicListing({ chats: [] }), `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const askedAtDraw = resolveCalls(mocks.request);
    const held = holdReCheck();
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(askedAtDraw + 1);
    });
    await held.releaseAndSettle();

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(mocks.settleAttempt).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
      checked: false,
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("opens a chip the host answered with the expectation when the chat is live on its host at the line", async () => {
    serveChat(AT_THE_LINE - 1);
    hostIs("running");
    servingChatSubscribe(AT_THE_LINE, HOST_ID);
    answerWithPublicId();
    renderMarkdown(openEpicListing({ chats: [] }), `Ask ${PUBLIC_A} now.`);
    const chip = await chipOfChatA();
    const askedAtDraw = resolveCalls(mocks.request);
    const held = holdReCheck();
    fireEvent.click(chip);
    await waitFor(() => {
      expect(resolveCalls(mocks.request)).toBe(askedAtDraw + 1);
    });
    await held.releaseAndSettle();

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).not.toBeNull();
  });

  it("files the drawn expectation from the public-id chip on a 1.48 pool", async () => {
    serveChat(AT_THE_LINE - 1);
    hostIs("away");
    const handle = openEpicListing({ chats: [CHAT_A] });
    statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
    const held = await clickAndHold(handle, PUBLIC_A, AT_THE_LINE);
    await held.releaseAndSettle();

    await waitFor(() => {
      expect(mocks.openTile).toHaveBeenCalledTimes(1);
    });
    expect(mocks.settleAttempt).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toMatchObject({
      expected: { ownerUserId: OWNER_KEY, publicId: PUBLIC_A },
      checked: false,
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it.each([
    {
      under: "one person's chat alone",
      teamChat: false,
      served: HOST_ID,
      opens: "unpinned",
    },
    {
      under: "a team's chat too",
      teamChat: true,
      served: POOL_HOST_ID,
      opens: "filed",
    },
  ])(
    "clicks to the computer that serves a dropped chat, with $under under its id",
    async ({ teamChat, served, opens }) => {
      const client = serveChat(AT_THE_LINE);
      const arm = new FakeStreamClient(true);
      publishEnvironmentArmScope(
        {
          poolHostId: POOL_HOST_ID,
          client: arm,
          viewerId: "user-test",
          environmentIds: ["env_team"],
          environmentIdByTeamId: new Map([["team-1", "env_team"]]),
          supported: new Set(["environment.chats.subscribe"]),
        },
        "ready",
        false,
      );
      onTestFinished(() => publishEnvironmentArmScope(null, "ready", false));
      sessions.add(HOST_ID);
      onTestFinished(() => sessions.clear());
      const handle = listedReady();
      // The host is a line short of checking an open, and the pool is not.
      const held = await clickAndHold(handle, CHAT_A_ID, AT_THE_LINE - 1);
      evictFromList(handle, CHAT_A_ID);
      const reactive = renderHook(
        () =>
          useAddressServingHost({
            chat: addressOf(CHAT_A_ID),
            ownerUserId: OWNER_KEY,
            listedStore: handle.store,
            listHostId: HOST_ID,
          }),
        {
          wrapper: ({ children }: { readonly children: ReactNode }) =>
            createElement(
              EpicSessionContext,
              { value: handle },
              createElement(
                ChatServingWitnessContext,
                { value: serving.witness },
                children,
              ),
            ),
        },
      );
      act(() => {
        client.sessions[0].emit(
          {
            kind: "serving",
            hasBinaryPayload: false,
            serving: {
              ownerHostId: HOST_ID,
              state: "live",
              catchingUp: null,
            },
          },
          null,
        );
      });
      // The team's chats are in once its arm has answered.
      expect(arm.sessions).toHaveLength(1);
      act(() => {
        arm.sessions[0].emitStatus("open");
        arm.sessions[0].emit(
          {
            kind: "snapshot",
            hasBinaryPayload: false,
            generation: 0,
            chats: teamChat ? [teamsChatUnder(CHAT_A_ID)] : [],
          },
          null,
        );
      });
      await waitFor(() => expect(reactive.result.current).toBe(served));

      await held.releaseAndSettle();

      await waitFor(() => expect(mocks.openTile).toHaveBeenCalledTimes(1));
      expect(
        readChatOpenExpectation(addressOf(CHAT_A_ID)) === null
          ? "unpinned"
          : "filed",
      ).toBe(opens);
      expect(toastError).not.toHaveBeenCalled();
    },
  );
});

/** A team environment's own chat under `chatId`, as its arm lists it. */
function teamsChatUnder(chatId: string): CloudChatSummary {
  return {
    identity: { taskId: OPEN_TASK_ID, chatId, ownerUserId: "env_team" },
    ownerHostId: HOST_ID,
    createdAt: 1,
    visibility: "private",
    title: "The team's chat",
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
  };
}
