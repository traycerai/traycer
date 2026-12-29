/**
 * Team sandbox agent reference chip clicks when the serving peer's
 * `chat.subscribe` line is not known yet, and clicks that do not wait for it.
 */
import {
  AT_THE_LINE,
  CHAT_A,
  CHAT_A_ID,
  PUBLIC_A,
  renderWithChipProviders,
  addressOf,
  answerWithPublicId,
  chatInstancesOnCanvas,
  chipOfChatA,
  clickAndHold,
  closeChatTab,
  holdChatTile,
  holdReCheck,
  listedReady,
  messageIn,
  mocks,
  mountTileSurface,
  reference,
  renderMarkdown,
  serveChat,
  servingChatSubscribe,
  hostIs,
  statePublicIds,
  toastError,
} from "./agent-reference-chip-harness";
import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { hostQueryKeys } from "@/lib/query-keys";
import { describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import {
  HOST_ID,
  OPEN_TASK_ID,
  OWNER_KEY,
  openEpicListing,
  referencedAgent,
  resolveCalls,
  signedInViewerId,
  type ReferenceAnswer,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { readChatOpenExpectation } from "@/lib/chats/chat-open-expectations";
import { useCloseRefusedAddressOpen } from "@/components/chat/use-close-refused-address-open";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";

describe("a click on a chat of a team sandbox, decided by the chat.subscribe of the peer that serves it", () => {
  describe("with the serving peer's line not known yet", () => {
    /** What the attach attempt on the peer records, where a test says it records anything. */
    function attemptRecords(line: number | null): void {
      mocks.settleAttempt.mockImplementation((hostId) => {
        if (line !== null) servingChatSubscribe(line, hostId);
        return Promise.resolve("settled");
      });
    }

    /** A click on a list chip that is the old lookup's winner, its re-check answered. */
    async function clickWinner(): Promise<void> {
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      resetNegotiatedStreamVersions();
      await held.releaseAndSettle();
    }

    /** A click on a chip the host answered, its re-check answered. */
    async function clickAnswered(): Promise<void> {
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
    }

    it("opens on the pool before its line is known, keeping the expectation unchecked", async () => {
      serveChat(AT_THE_LINE - 1);
      hostIs("away");
      resetNegotiatedStreamVersions();
      attemptRecords(AT_THE_LINE);
      await clickWinner();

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

    it("runs the attempt on the chat's own host while it is live, for a chip the host answered", async () => {
      serveChat(AT_THE_LINE - 1);
      hostIs("running");
      resetNegotiatedStreamVersions();
      attemptRecords(AT_THE_LINE);
      await clickAnswered();

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      expect(mocks.settleAttempt.mock.calls[0]?.[0]).toBe(HOST_ID);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))?.checked).toBe(
        false,
      );
    });

    it("decides once on the line the attempt records: a peer below the line opens the old lookup's winner without an expectation", async () => {
      serveChat(AT_THE_LINE - 1);
      hostIs("running");
      resetNegotiatedStreamVersions();
      attemptRecords(AT_THE_LINE - 1);
      await clickWinner();

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("decides once on the line the attempt records: a peer below the line is not checked for a chip the host answered", async () => {
      serveChat(AT_THE_LINE - 1);
      hostIs("running");
      resetNegotiatedStreamVersions();
      attemptRecords(AT_THE_LINE - 1);
      await clickAnswered();

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "This agent isn’t in this task’s list yet.",
        );
      });
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });

    it.each([true, false])(
      "refreshes the task list only when the live agent is absent (%s)",
      async (absent) => {
        serveChat(AT_THE_LINE - 1);
        hostIs("running");
        resetNegotiatedStreamVersions();
        attemptRecords(AT_THE_LINE - 1);
        answerWithPublicId();
        const handle = openEpicListing({ chats: absent ? [] : [CHAT_A] });
        if (!absent) {
          statePublicIds(handle, [{ chatId: CHAT_A_ID, publicId: PUBLIC_A }]);
        }
        const listKey = [
          ...hostQueryKeys.methodScope(HOST_ID, "epic.listChatRecords"),
          { epicId: OPEN_TASK_ID },
          signedInViewerId(),
          handle.store.getState().ingestFenceIdentity,
        ];
        const readList = vi.fn(() => Promise.resolve([]));
        const list = queryOptions({
          queryKey: listKey,
          queryFn: readList,
          initialData: [],
          staleTime: Infinity,
        });
        function MountedList() {
          useQuery(list);
          return null;
        }
        renderWithChipProviders(
          <>
            <MountedList />
            {messageIn(handle, `Ask ${PUBLIC_A} now.`)}
          </>,
        );
        const chip = await chipOfChatA();
        const askedAtDraw = resolveCalls(mocks.request);
        const held = holdReCheck();
        fireEvent.click(chip);
        await waitFor(() =>
          expect(resolveCalls(mocks.request)).toBe(askedAtDraw + 1),
        );
        await held.releaseAndSettle();

        if (absent) {
          await waitFor(() =>
            expect(toastError).toHaveBeenCalledWith(
              "This agent isn’t in this task’s list yet.",
            ),
          );
          expect(mocks.openTile).not.toHaveBeenCalled();
        } else {
          await waitFor(() => expect(mocks.openTile).toHaveBeenCalledTimes(1));
          expect(toastError).not.toHaveBeenCalled();
        }
        expect(readList).toHaveBeenCalledTimes(absent ? 1 : 0);
      },
    );

    it("asks no attempt when the line is already known", async () => {
      serveChat(AT_THE_LINE);
      hostIs("running");
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      await held.releaseAndSettle();

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(mocks.settleAttempt).not.toHaveBeenCalled();
    });

    it.each([
      ["records nothing", () => undefined],
      [
        "records a handshake that names no chat.subscribe line",
        (hostId: string) => {
          recordNegotiatedStreamMethodVersions(
            hostId,
            new Map([["host.status", { major: 1, minor: 0 }]]),
          );
        },
      ],
    ])(
      "opens an ordinary tile, and frees the chip for another press, when the attempt %s",
      async (_title, record) => {
        serveChat(AT_THE_LINE - 1);
        hostIs("running");
        resetNegotiatedStreamVersions();
        mocks.settleAttempt.mockImplementation((hostId) => {
          record(hostId);
          return Promise.resolve("settled");
        });
        await clickWinner();

        await waitFor(() => {
          expect(mocks.openTile).toHaveBeenCalledTimes(1);
        });
        expect(toastError).not.toHaveBeenCalled();
        expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
        closeChatTab("tab-open", chatInstancesOnCanvas(CHAT_A_ID)[0]);
        fireEvent.click(await chipOfChatA());
        await waitFor(() => {
          expect(resolveCalls(mocks.request)).toBe(2);
        });
      },
    );

    it("is not checked when the attempt reports a target that is not shared and records nothing", async () => {
      serveChat(AT_THE_LINE - 1);
      hostIs("running");
      resetNegotiatedStreamVersions();
      mocks.settleAttempt.mockResolvedValue("not-shared");
      await clickAnswered();

      await waitFor(() => {
        expect(toastError).toHaveBeenCalledWith(
          "This agent isn’t in this task’s list yet.",
        );
      });
      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });

    it("decides nothing while the attempt is running", async () => {
      serveChat(AT_THE_LINE - 1);
      hostIs("running");
      resetNegotiatedStreamVersions();
      const gate = Promise.withResolvers<void>();
      mocks.settleAttempt.mockImplementation(async (hostId) => {
        await gate.promise;
        servingChatSubscribe(AT_THE_LINE, hostId);
        return "settled";
      });
      await clickWinner();

      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      });

      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(toastError).not.toHaveBeenCalled();
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
    });

    it("focuses the agent's proven tile that appeared during an attempt that records no line", async () => {
      serveChat(AT_THE_LINE - 1);
      hostIs("running");
      resetNegotiatedStreamVersions();
      const gate = Promise.withResolvers<void>();
      mocks.settleAttempt.mockImplementation(async () => {
        await gate.promise;
        return "settled";
      });
      await clickWinner();
      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      });

      const activeTile = (): string | null => {
        const canvas = useEpicCanvasStore.getState().canvasByTabId["tab-open"];
        return canvas === undefined
          ? null
          : collectPanes(canvas.root)[0].activeTabId;
      };
      holdChatTile(OWNER_KEY);
      act(() => {
        useEpicCanvasStore.getState().openTileInTab(
          "tab-open",
          makeOpenableNodeRef({
            id: "spec-over-the-chat",
            instanceId: "inst-over-the-chat",
            type: "spec",
            name: "Spec",
            hostId: HOST_ID,
          }),
        );
      });
      expect(activeTile()).toBe("inst-over-the-chat");
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });

      await waitFor(() => {
        expect(activeTile()).toBe("inst-held");
      });
      expect(chatInstancesOnCanvas(CHAT_A_ID)).toEqual(["inst-held"]);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });

    it("opens an ordinary tile when the chat moves to the pool while the attempt runs, whatever line the attempt records for the first peer", async () => {
      serveChat(AT_THE_LINE - 1);
      hostIs("running");
      resetNegotiatedStreamVersions();
      const gate = Promise.withResolvers<void>();
      mocks.settleAttempt.mockImplementation(async (hostId) => {
        await gate.promise;
        servingChatSubscribe(AT_THE_LINE - 1, hostId);
        return "settled";
      });
      await clickWinner();
      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      });
      expect(mocks.settleAttempt.mock.calls[0]?.[0]).toBe(HOST_ID);

      hostIs("away");
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(toastError).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
    });

    it("opens an ordinary tile when the chat moves to the pool as the attempt settles, before the click carries on", async () => {
      serveChat(AT_THE_LINE - 1);
      hostIs("running");
      resetNegotiatedStreamVersions();
      mocks.settleAttempt.mockImplementation((hostId) => {
        servingChatSubscribe(AT_THE_LINE - 1, hostId);
        queueMicrotask(() => {
          hostIs("away");
        });
        return Promise.resolve("settled");
      });
      await clickWinner();

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(toastError).not.toHaveBeenCalled();
      expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      expect(mocks.settleAttempt.mock.calls[0]?.[0]).toBe(HOST_ID);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });

    it("opens nothing and says nothing when the chip is unmounted while the attempt runs, even if the attempt then records the line", async () => {
      serveChat(AT_THE_LINE - 1);
      hostIs("running");
      resetNegotiatedStreamVersions();
      const gate = Promise.withResolvers<void>();
      let attemptSignal: AbortSignal | null = null;
      mocks.settleAttempt.mockImplementation(async (hostId, signal) => {
        attemptSignal = signal;
        await gate.promise;
        servingChatSubscribe(AT_THE_LINE, hostId);
        return "settled";
      });
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      resetNegotiatedStreamVersions();
      await held.releaseAndSettle();
      await waitFor(() => {
        expect(mocks.settleAttempt).toHaveBeenCalledTimes(1);
      });

      held.view.unmount();
      expect((attemptSignal as AbortSignal | null)?.aborted).toBe(true);
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });

      expect(mocks.openTile).not.toHaveBeenCalled();
      expect(toastError).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
    });

    it("never lets a refusal of the tile's open clear the expectation, with the chip unmounted", async () => {
      serveChat(AT_THE_LINE - 1);
      hostIs("away");
      resetNegotiatedStreamVersions();
      attemptRecords(AT_THE_LINE);
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
      resetNegotiatedStreamVersions();
      await held.releaseAndSettle();
      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      const filed = readChatOpenExpectation(addressOf(CHAT_A_ID));
      expect(filed?.checked).toBe(false);
      held.view.unmount();
      act(() => {});
      const retire = vi.fn();

      renderHook(() =>
        useCloseRefusedAddressOpen({
          poolIdentityMismatch: false,
          tagged: false,
          address: addressOf(CHAT_A_ID),
          instanceId: "observer-tile",
          expectation: readChatOpenExpectation(addressOf(CHAT_A_ID)),
          fatalClose: {
            code: "INCOMPATIBLE",
            reason: "chat.subscribe",
            incompatibleMethods: [
              {
                method: "chat.subscribe",
                clientCanonical: { major: 1, minor: 49 },
                hostCanonical: { major: 1, minor: 48 },
                blocking: "no-bridge",
              },
            ],
            upgradeGuidance: null,
          },
          retire,
        }),
      );

      expect(retire).not.toHaveBeenCalled();
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBe(filed);
      expect(toastError).not.toHaveBeenCalled();
    });
  });

  describe("a click that cannot go on to an open does not wait for the peer", () => {
    function refuseWith(answer: ReferenceAnswer, expectedNotice: string) {
      return async () => {
        const client = serveChat(AT_THE_LINE - 1);
        const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);
        reference.current = answer;

        await held.releaseAndSettle();

        await waitFor(() => {
          expect(toastError).toHaveBeenCalledWith(expectedNotice);
        });
        expect(mocks.openTile).not.toHaveBeenCalled();
        expect(client.subscribes).toHaveLength(0);
        expect(mocks.settleAttempt).not.toHaveBeenCalled();
        expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      };
    }

    it(
      "refuses at once when the re-check answers none",
      refuseWith("none", "No agent you can open matches this reference."),
    );

    it(
      "refuses at once when the re-check answers another address",
      refuseWith(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: "another-chat-9999",
          ownerUserId: OWNER_KEY,
          publicId: PUBLIC_A,
        }),
        "No agent you can open matches this reference.",
      ),
    );

    it(
      "refuses at once when the re-check no longer states the public id",
      refuseWith(
        referencedAgent({
          taskId: OPEN_TASK_ID,
          chatId: CHAT_A_ID,
          ownerUserId: OWNER_KEY,
          publicId: null,
        }),
        "No agent you can open matches this reference.",
      ),
    );

    it("focuses a tile already open as it is, with no expectation and no wait", async () => {
      const client = serveChat(AT_THE_LINE - 1);
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId("tab-1", OPEN_TASK_ID, "Task");
      useEpicCanvasStore.getState().openTileInTab(
        "tab-1",
        makeOpenableNodeRef({
          id: CHAT_A_ID,
          instanceId: "inst-open",
          type: "chat",
          name: "Fix the build",
          hostId: HOST_ID,
        }),
      );
      mountTileSurface("inst-open", OWNER_KEY, undefined);
      const held = await clickAndHold(listedReady(), CHAT_A_ID, AT_THE_LINE);

      await held.releaseAndSettle();

      expect(mocks.openTile).toHaveBeenCalledTimes(1);
      expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
      expect(client.subscribes).toHaveLength(0);
    });
  });

  it("reads the task's host when it decides, not at the click: a chat the list holds with no host of its own collides once the session moved to another host", async () => {
    serveChat(AT_THE_LINE - 1);
    hostIs("running");
    const handle = openEpicListing({ chats: [{ ...CHAT_A, hostId: null }] });
    const held = await clickAndHold(handle, CHAT_A_ID, AT_THE_LINE);
    handleHostIds.set(handle, "host-moved-to");
    await held.releaseAndSettle();

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "No agent you can open matches this reference.",
      );
    });
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(readChatOpenExpectation(addressOf(CHAT_A_ID))).toBeNull();
  });
});
