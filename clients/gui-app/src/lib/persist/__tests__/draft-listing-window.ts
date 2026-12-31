import { vi } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { signallingDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import type { DesktopStateTestBridge } from "./desktop-state-test-bridge";
import {
  harness,
  openRenderer,
  start,
} from "./mirrored-draft-delivery.fixture";
import { target, type Renderer } from "./mirrored-draft-delivery-test-support";

const HOST_ID = target.hostId;

/** A desktop window, with the bridge it asks main for the Clear revision. */
export async function openWindow() {
  const { main, ledger } = await start();
  const opened: DesktopStateTestBridge[] = [];
  const open = main.openWindow.bind(main);
  const spy = vi.spyOn(main, "openWindow").mockImplementation((id) => {
    const bridge = open(id);
    opened.push(bridge);
    return bridge;
  });
  const renderer = await openRenderer(main, ledger, "listing");
  spy.mockRestore();
  const bridge = opened.at(0);
  if (bridge === undefined) throw new Error("no preference bridge");
  return { renderer, bridge };
}

/** The listed rows, in the window's own module graph. */
export async function listedRows(kind: "composer" | "landing", count: number) {
  const { composerDocument, landingDocument } =
    await import("@/lib/drafts/__tests__/draft-listing-test-support");
  return Array.from({ length: count }, (_, index): DraftDocument => {
    const draftId = `listed-${String(index)}`;
    const document =
      kind === "landing"
        ? landingDocument(draftId, 1, "listed")
        : composerDocument(draftId, 1, {
            epicId: "task",
            chatId: `listed-chat-${String(index)}`,
          });
    return {
      ...document,
      ownerHostId: HOST_ID,
      adoption: { state: "adopted", hostId: HOST_ID },
    };
  });
}

/** A host session whose `drafts.list` answers `rows`. */
export function connect(
  renderer: Renderer,
  rows: readonly DraftDocument[],
  readBlob: () => Promise<never>,
) {
  const subscribed = Promise.withResolvers<void>();
  const listings: string[][] = [];
  let subscriptions = 0;
  const session = renderer.mirror.acquireDraftMirrorSession({
    hostId: HOST_ID,
    client: withDraftTestRequestMethods({
      request: (method: string) => {
        if (method === "drafts.readBlob") return readBlob();
        if (method !== "drafts.list")
          return Promise.reject(new Error(`unexpected ${method}`));
        // What the window holds as each listing is asked for.
        listings.push(landedIds(renderer));
        return Promise.resolve({
          drafts: rows,
          tombstones: [],
          snapshotSeq: 1,
          scopeId: null,
        });
      },
    }) as never,
    streamClient: signallingDraftStreamClient(() => {
      subscriptions += 1;
      subscribed.resolve();
    }),
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  harness.cleanup.push(() =>
    renderer.mirror.releaseDraftMirrorSession(HOST_ID),
  );
  return {
    session,
    listings,
    subscriptions: () => subscriptions,
    subscribed: subscribed.promise,
  };
}

/** For the listings whose rows carry no image. */
export function noBlobs(): Promise<never> {
  return Promise.reject(new Error("unexpected drafts.readBlob"));
}

/** The listed drafts this window holds, composer and landing. */
export function landedIds(renderer: Renderer): string[] {
  return [
    ...Object.values(
      renderer.composer.useComposerDraftStore.getState().drafts,
    ).map((draft) => draft?.draftId ?? ""),
    ...renderer.landingDrafts.useLandingDraftStore
      .getState()
      .drafts.map((draft) => draft.id),
  ]
    .filter((id) => id.startsWith("listed-"))
    .sort();
}

export function ids(rows: readonly DraftDocument[]): string[] {
  return rows.map((row) => row.draftId).sort();
}

/**
 * Runs `then` once main has answered the first batch question for which
 * `reached` holds. From then on main answers that the drafts `then` names are
 * retired. The listing's first batch question is its opening, before any row
 * installs.
 */
export function afterBatch(
  renderer: Renderer,
  reached: () => boolean,
  then: () => readonly string[],
): void {
  const call = renderer.landingSends.call.bind(renderer.landingSends);
  let retired: readonly string[] | null = null;
  vi.spyOn(renderer.landingSends, "call").mockImplementation((request) => {
    const reply = call(request);
    if (retired === null) {
      if (request.kind === "check-drafts" && reached()) retired = then();
      return reply;
    }
    const gone = retired;
    if (reply.kind === "drafts-checked")
      return {
        ...reply,
        allowedIds: reply.allowedIds.filter((id) => !gone.includes(id)),
      };
    if (request.kind === "check-draft" && gone.includes(request.draftId))
      return { kind: "draft-checked", delivered: true };
    return reply;
  });
}
