import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import { useCallback } from "react";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicRenameChat } from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicRenameArtifact } from "@/hooks/epic/use-epic-node-mutations";
import { resolveChatWriteRoute } from "@/hooks/epic/use-chat-write-route";
import { readHostCannotTakeWrite } from "@/hooks/host/use-host-cannot-take-write";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { settleDetachedEpicMutation } from "@/lib/artifacts/detached-epic-mutation";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";

// Shared across panes editing the same host-bound agent; cleared on settlement.
const snapshotRenames = new Map<string, symbol>();

function matchesProjectedChatHost(
  state: OpenEpicState,
  tab: EpicCanvasTileRef,
): boolean {
  const projectedHostId = state.chats.byId[tab.id]?.hostId ?? tab.hostId;
  return projectedHostId === tab.hostId;
}

/**
 * Whether the artifact's authoritative row carries `title` now, for a rename
 * that settled without committing.
 *
 * Where the tab's task is read through the index lane, that row is the
 * artifact's row pin in the tab's session, which never carries this device's
 * writes in flight. A pin that does not answer live cannot tell, and reads as
 * not landed.
 *
 * Otherwise it is the PROJECTED slice, which carries the optimistic overlay
 * (`projection-helpers.ts` lands it on the union outputs components read). It
 * is authoritative here only because the overlay entry is already retired by
 * the time this microtask runs - by the dead sweep on `superseded`, by the
 * rollback on `rejected`. If either retirement were ever deferred past
 * settlement, a REJECTED rename would read back its own optimistic title and
 * persist a title the host refused into the durable tab snapshot. That
 * ordering is pinned by test.
 */
function artifactTitleLanded(
  handle: OpenEpicStoreHandle,
  rename: {
    readonly epicId: string;
    readonly viewTabId: string;
    readonly artifactId: string;
    readonly title: string;
  },
): boolean {
  const { artifactIndexSession } = getEpicSessionController().readTabSnapshot(
    rename.epicId,
    rename.viewTabId,
  );
  if (artifactIndexSession !== null) {
    const view = readArtifactPin(
      artifactIndexSession,
      rename.artifactId,
      "row",
    );
    return view.state === "live" && view.row.artifact.title === rename.title;
  }
  // `noUncheckedIndexedAccess` is off, so the own-key check is what
  // distinguishes a missing row from a present one.
  const artifacts = handle.store.getState().artifacts.byId;
  return (
    Object.hasOwn(artifacts, rename.artifactId) &&
    artifacts[rename.artifactId].title === rename.title
  );
}

/**
 * Commit handler for inline tab-title editing in the canvas tab strip, for
 * RECORD-BACKED nodes only. Mirrors the sidebar rename path so a tab renamed
 * from its right-click menu stays in lockstep with the same node renamed from
 * the sidebar tree: we stamp an optimistic overlay patch
 * (`beginRenameMutation`) for instant feedback, fire the kind-specific
 * authoritative RPC, and only on its SUCCESS update the tab snapshot
 * (`renameArtifactInTab`) - the snapshot is a PERSISTED fallback that
 * cold/pre-hydration renders read, so writing it speculatively preserved a
 * rejected title across restarts while the live selectors had already rolled
 * back.
 *
 * The overlay replaced a `renameArtifact` doc write here. That write assumed
 * every renameable node lives in the epic Y.Doc, which stopped being true when
 * chats moved off YJS - it resolved the id through the doc maps and returned
 * false when they all missed, which is precisely a registry-backed row.
 *
 * Plain terminals never reach this handler: they are host sessions (not
 * Y.Doc artifacts) whose titles live on the host, so `TabItem` routes their
 * rename through `useTerminalRenameFor` against the tab's bound host - the
 * mutation's optimistic `terminal.list` patch updates every title surface at
 * once.
 *
 * `viewTabId` is the header (epic) view tab that owns the canvas snapshot;
 * `tab.id` is the content id (chat / artifact), not the per-tab `instanceId`.
 */
export function useRenameCanvasTab(
  epicId: string,
  viewTabId: string,
): (tab: EpicCanvasTileRef, title: string) => void {
  const commit = useRenameCanvasTabCommit(epicId, viewTabId);
  // The returned callback stays VOID-returning, which is what every caller
  // declares and what a DOM handler needs - so the fire-and-forget has to be
  // made explicit here rather than left as a promise assignable-to-void by
  // accident.
  //
  // Explicit is not the same as SAFE, which is what `settleDetachedEpicMutation`
  // adds: `commit` rejects for a worker handler fault or a malformed bridge
  // response on the `beginRenameMutation` arm, and
  // `TabGroupView` calls this callback synchronously, so that rejection has
  // nowhere to go but the unhandled channel unless something terminates it.
  return useCallback(
    (tab: EpicCanvasTileRef, rawTitle: string): void => {
      settleDetachedEpicMutation(
        commit(tab, rawTitle),
        "canvas tab",
        "rename commit",
      );
    },
    [commit],
  );
}

/**
 * {@link useRenameCanvasTab}'s commit for a surface that waits on it: answers
 * whether the host took the title. The snapshot and overlay settlement after
 * that answer stay detached, exactly as for the tab strip. Rejects where the
 * rename could not start (the overlay stamp faulted).
 */
export function useRenameCanvasTabCommit(
  epicId: string,
  viewTabId: string,
): (tab: EpicCanvasTileRef, title: string) => Promise<boolean> {
  const epicHandle = useMaybeOpenEpicHandle();
  const renameArtifactInTab = useEpicCanvasStore((s) => s.renameArtifactInTab);
  const renameChat = useEpicRenameChat();
  // `null`, same reason as the mobile twin: the tab this commits for is an
  // argument to the returned callback, and no caller reads `isPending`.
  const renameArtifact = useEpicRenameArtifact(null, true);

  // ASYNC because the replica moved: the doc write's verdict and the
  // rename-stamp check are both round trips now.
  return useCallback(
    async (tab: EpicCanvasTileRef, rawTitle: string): Promise<boolean> => {
      const trimmed = rawTitle.trim();
      // No same-title suppression: the optimistic local update can already be
      // ahead of a failed RPC, and resubmitting the visible title is the
      // user's retry path. A duplicate rename RPC is harmless (HEAD behavior);
      // the event only fires on authoritative mutation success.
      if (epicHandle === null || trimmed.length === 0) return false;
      if (tab.type === "terminal") return false;
      // A row the host has not confirmed yet has nothing to rename.
      if (isProvisionalRecordRow(epicHandle.store.getState(), tab.id)) {
        return false;
      }
      const id = tab.id;
      if (tab.type !== "chat") {
        const written = renameArtifact
          .mutateAsync({ epicId, artifactId: id, title: trimmed })
          .then(
            (result) => result.updated,
            () => {
              // SUPERSEDED IS NOT LOST. `enqueueAndWait` throws for every
              // non-committed terminal state, so a rename whose own
              // authoritative echo beat its RPC ack arrives here having
              // actually succeeded - and a bare swallow left the persisted tab
              // snapshot holding the stale title, which a cold render then
              // showed.
              //
              // The resolution cannot tell us which happened: the dead sweep
              // fires both when this rename's echo landed and when a peer
              // overwrote the row, and `metadata-overlay-store.ts` says so in
              // as many words - "chain membership cannot [tell them apart],
              // because the chain is gone in both". The authoritative ROW can.
              // If it carries the title we sent, the write landed and the
              // snapshot must follow it; if a peer won with a different title,
              // theirs stands and ours must not be persisted over it; if a
              // peer won with the same title, writing is a no-op.
              //
              return artifactTitleLanded(epicHandle, {
                epicId,
                viewTabId,
                artifactId: id,
                title: trimmed,
              });
            },
          );
        settleDetachedEpicMutation(
          written.then((landed) => {
            if (landed) renameArtifactInTab(viewTabId, id, trimmed, null);
          }),
          "canvas tab",
          "artifact rename settlement",
        );
        return written;
      }
      // A same-id clone on another host must not receive this rename overlay.
      const matchesProjection = matchesProjectedChatHost(
        epicHandle.store.getState(),
        tab,
      );
      // Last line for a chat the host's chat store cannot address, or whose
      // computer cannot take the rename (`readHostCannotTakeWrite` on the
      // tab's host, where the rename is sent). The tab strip opens no editor
      // in the second case; the sidebar and switcher entries are disabled in
      // both.
      // Nothing is sent and nothing is written to the doc - on a host with a
      // record plane the doc is not the authority, so a local write loses to
      // record-wins on the next answer - and no overlay stamp is taken, since
      // an optimistic patch for a mutation that is never sent is a row that
      // renames and then snaps back.
      if (
        (matchesProjection &&
          resolveChatWriteRoute({
            chatsById: epicHandle.store.getState().chats.byId,
            isChatRow: true,
            nodeId: id,
            sessionHostId: getEpicSessionHandleHostId(epicHandle),
          }) === "unavailable") ||
        readHostCannotTakeWrite(tab.hostId, readLocalHostIdSnapshot)
      ) {
        return false;
      }
      // The optimistic overlay, NOT the doc write this used to do. The doc
      // write covered artifacts and doc-backed chats and silently no-opped for
      // every registry-backed row, which post chats-off-YJS is most chats - so a tab rename of one of those had no local feedback
      // at all and merely looked slow.
      // AWAITED: the overlay stamp is minted by the worker's queue now, so the
      // id comes back over the bridge. Everything below reads `requestId`, so
      // it has to be the value rather than the promise - a `Promise<string>`
      // here is truthy, which would make the `!== null` guards pass and hand a
      // promise to `retirePendingMutation` as if it were an id.
      // The projection may belong to a clone, so snapshot ordering cannot
      // depend on an overlay stamp being available for this host.
      const snapshotKey = JSON.stringify([epicId, tab.hostId, id]);
      const snapshotToken = Symbol();
      snapshotRenames.set(snapshotKey, snapshotToken);
      const clearSnapshotRename = () => {
        if (snapshotRenames.get(snapshotKey) === snapshotToken) {
          snapshotRenames.delete(snapshotKey);
        }
      };
      const requestId = matchesProjection
        ? await epicHandle.store
            .getState()
            .beginRenameMutation(id, trimmed)
            .catch((error: unknown) => {
              clearSnapshotRename();
              throw error;
            })
        : null;
      // Retire rides the `mutateAsync` PROMISE, never a per-call `onSettled`:
      // TanStack drops mutate-level callbacks when the component unmounts
      // before settle, and a second `mutate()` on the same observer replaces
      // the first call's callbacks outright - either way the stamp would
      // survive forever, pinning the projector on its full-projection path
      // and inflating the pending count Phase 4.4 reads for dirty/quit. The
      // promise settles regardless of both. The hook-level toasts still fire
      // from the mutation hooks themselves.
      //
      // TanStack settles the promise only after retries are exhausted, so a
      // mid-retry flap is not possible. "landed" keeps the patch applied
      // until the record refetch actually delivers the new title - the ack
      // is proof the host has it - so a successful rename never snaps back
      // to the stale row while the refetch is in flight.
      const retire = async (outcome: "landed" | "failed"): Promise<void> => {
        if (requestId === null) return;
        await epicHandle.store
          .getState()
          .retirePendingMutation(requestId, outcome);
      };
      const landed = async (): Promise<void> => {
        await retire("landed");
        // The tab snapshot only on settlement: it is a persisted fallback, not
        // live feedback (the overlay above is), and it has no rollback path -
        // written before the RPC, a terminal failure would leave the rejected
        // title to resurface from a cold render.
        //
        // And only while this is still the LATEST stamped rename for the
        // node: RPC settles are not ordered, so with two renames in flight
        // the older success arm can run after the newer one already wrote -
        // its captured title would overwrite the newer snapshot and
        // resurface on the next cold render. The guard reads the stamp
        // TOMBSTONE, not the live chain, so a successful rename whose own
        // echo swept its chain before the ack still writes.
        if (
          requestId !== null &&
          !(await epicHandle.store
            .getState()
            .isLatestRenameStamp(id, requestId))
        ) {
          return;
        }
        if (snapshotRenames.get(snapshotKey) !== snapshotToken) return;
        renameArtifactInTab(viewTabId, id, trimmed, tab.hostId);
      };
      const failed = async (): Promise<void> => {
        await retire("failed");
      };
      // The host's verdict is the RPC's alone; a later fault settling the
      // overlay or the snapshot does not unsay it.
      const written: Promise<boolean> = renameChat
        .mutateAsync({
          epicId,
          chatId: id,
          title: trimmed,
          hostId: tab.hostId,
        })
        .then(
          () => true,
          () => false,
        );
      // The settlement is detached and needs its own terminal: a throw from
      // `landed` or `failed` - `retirePendingMutation` or `isLatestRenameStamp`
      // rejecting after the RPC already answered - rejects the promise `.then`
      // returns, which nothing else consumes.
      settleDetachedEpicMutation(
        written
          .then((took) => (took ? landed() : failed()))
          .finally(clearSnapshotRename),
        "canvas tab",
        "chat rename settlement",
      );
      return written;
    },
    [
      epicHandle,
      epicId,
      renameArtifact,
      renameArtifactInTab,
      renameChat,
      viewTabId,
    ],
  );
}
