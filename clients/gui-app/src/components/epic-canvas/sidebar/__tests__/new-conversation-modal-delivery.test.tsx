import { testState } from "./new-conversation-modal-test-mocks";
import { afterEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { QueryClient } from "@tanstack/react-query";
import { hostRpcRegistry, type DraftDocument } from "@traycer/protocol/host";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  FaultyLandingSendsFs,
  LandingSendsTestMain,
} from "@/lib/persist/__tests__/landing-sends-test-main";
import {
  ManualSendsClock,
  UndeliveredSendsTestMain,
} from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { openModalWindow } from "./new-conversation-modal-desktop-window";
// The first load of these modules' graphs can outlast a case's time limit on a
// busy machine. Loaded here, it counts against no case.
import "@/lib/epics/held-landing-sends";
import "../new-conversation-modal";

// Keep the query policy's symbol identity through the two renderer imports.
vi.mock("@/lib/query/condition-poll-episode-coordinator", (importOriginal) =>
  importOriginal(),
);

const USER = "user-1";
const EPIC = "epic-1";
const HOST = "host-a";
const OWNER = "draft-owner";

const cleanup: Array<() => void> = [];
let preferences: DesktopStateTestMain | null = null;
let retirements: LandingSendsTestMain | null = null;
let handoffs: UndeliveredSendsTestMain | null = null;

afterEach(async () => {
  for (const dispose of cleanup.reverse()) dispose();
  await handoffs?.close();
  await retirements?.close();
  await preferences?.close();
  vi.useRealTimers();
});

it("keeps a refused modal Send, then retires its owning host's draft on delivery and retries deletion across Clear", async () => {
  vi.doUnmock("@/stores/epics/initial-chat-handoff-store");
  window.localStorage.clear();
  const main = await DesktopStateTestMain.create();
  preferences = main;
  const clock = new ManualSendsClock();
  const ledger = await LandingSendsTestMain.attach(
    main.service,
    main.directory,
    clock,
  );
  retirements = ledger;
  const fs = new FaultyLandingSendsFs();
  const sends = await UndeliveredSendsTestMain.attach({
    service: main.service,
    folder: main.directory,
    clock,
    fs,
  });
  handoffs = sends;
  const messenger = new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => crypto.randomUUID(),
    handlers: {},
  });
  const placement = { ...mockLocalHostEntry, hostId: HOST };
  const owner = { ...mockLocalHostEntry, hostId: OWNER };
  const host = new HostClient({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (id) =>
      [placement, owner].find((entry) => entry.hostId === id) ?? null,
    messenger,
  });
  host.setRequestContext(
    createRequestContextFixture({
      identity: { userId: USER, username: USER, providerHandle: null },
      origin: "renderer",
    }),
  );
  cleanup.push(() => host.dispose());
  testState.client = host.createRequester(placement);
  const requester = host.createRequester(owner);
  const offered: DraftDocument = {
    draftId: "new-agent-draft",
    kind: "new-chat",
    target: { epicId: EPIC, chatId: null, blockId: null },
    revision: 8,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    ownerHostId: OWNER,
    origin: "own",
    adoption: { state: "adopted", hostId: OWNER },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "send this once" }],
          },
        ],
      },
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
  const rows = new Map([[offered.draftId, offered]]);
  const deleteAttempts: string[] = [];
  let available = false;
  messenger.setHandlerAtVersion(
    "drafts.delete",
    { major: 1, minor: 0 },
    ({ draftId }) => {
      deleteAttempts.push(draftId);
      if (!available) throw new Error("host drafts temporarily unavailable");
      return { deleted: rows.delete(draftId) };
    },
  );

  const modal = await openModalWindow(
    main,
    {
      install: async () => {
        const port = await import("@/lib/persist/landing-sends-port");
        port.installDesktopLandingSends(ledger.openWindow("w2").landingSends);
        const undelivered =
          await import("@/lib/persist/undelivered-sends-port");
        undelivered.installDesktopUndeliveredSends(sends.bridgeFor("w2"));
        const { useAuthStore } = await import("@/stores/auth/auth-store");
        useAuthStore.setState({
          status: "signed-in",
          contextMetadata: { userId: USER, username: USER },
          profile: { userId: USER, userName: USER, email: "user@example.test" },
        });
        const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
        await mirror.applyIncomingDraftDocument(offered);
      },
    },
    (dispose) => cleanup.push(dispose),
  );
  const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
  const { registerPersonalDraftComputers, forgetDraftComputers } =
    await import("@/lib/drafts/__tests__/draft-computers");
  registerPersonalDraftComputers(USER, [OWNER]);
  cleanup.push(forgetDraftComputers);
  expect(modal.draftText()).toBe("send this once");
  await main.flush();
  const record = join(main.directory, "new-conversation-drafts.json");
  expect(await readFile(record, "utf8")).toContain(offered.draftId);

  testState.createChat.mockClear();
  fs.failNext = "write";
  await modal.submit();
  expect(testState.createChat).not.toHaveBeenCalled();
  expect(modal.draftText()).toBe("send this once");
  expect(rows.has(offered.draftId)).toBe(true);

  testState.createChat.mockResolvedValueOnce({
    chatId: "chat-created",
    initialTurnStarted: true,
  });
  ledger.fs.failNext = "write";
  await modal.submit();
  expect(testState.createChat).toHaveBeenCalledTimes(1);
  await modal.act(() => {
    clock.advance(1_000);
    return main.flush();
  });
  expect(ledger.store.retiredState(offered.draftId)).toBe("retired");
  await modal.act(() => main.flush());
  expect(await readFile(record, "utf8")).not.toContain(offered.draftId);
  expect(modal.draftText()).toBeNull();

  const { startHeldLandingSends } =
    await import("@/lib/epics/held-landing-sends");
  const driver = () =>
    startHeldLandingSends({
      clientFor: () => null,
      deleteClientFor: (id) => (id === OWNER ? requester : null),
    });
  const stop = driver();
  cleanup.push(stop);
  await expect.poll(() => deleteAttempts).toEqual([offered.draftId]);
  stop();
  await modal.clearInAnotherWindow();
  await modal.act(() => mirror.applyIncomingDraftDocument(offered));
  expect(modal.draftText()).toBeNull();
  expect(ledger.view().deliveries).toMatchObject([
    {
      draftId: offered.draftId,
      deleteTarget: { hostId: OWNER, accountId: USER },
    },
  ]);

  available = true;
  const { useLandingSendStamps } =
    await import("@/lib/persist/landing-sends-port");
  const confirmed = Promise.withResolvers<void>();
  cleanup.push(
    useLandingSendStamps.subscribe(({ view }) => {
      if (
        view?.deliveries.some(
          (entry) =>
            entry.draftId === offered.draftId && entry.deleteTarget !== null,
        ) === false
      )
        confirmed.resolve();
    }),
  );
  cleanup.push(driver());
  await confirmed.promise;
  expect(rows.size).toBe(0);
});
