import { chatRow } from "@/components/task-bots/chat-rows";
import { useEpicRecordMutationClient } from "@/hooks/epic/use-epic-record-mutation-client";
import { readChatRenameHome } from "./read-chat-rename-home";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import { useCallback, useLayoutEffect, useRef } from "react";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicRenameChat } from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicRenameArtifact } from "@/hooks/epic/use-epic-node-mutations";
import {
  useArtifactRenameRefused,
  useOpenedArtifact,
} from "@/hooks/epic/use-opened-artifact";
import {
  useRenameEditor,
  type RenameEditorControl,
  type SentArtifactRename,
} from "@/hooks/epic/use-rename-editor";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { ExpiredEpicWriteOutcomeError } from "@/lib/local-epic-write-outcome";
import { artifactsAwaitIndex } from "@/lib/registries/artifact-index-seam";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { resolveChatWriteRoute } from "@/hooks/epic/use-chat-write-route";
import { readHostCannotTakeWrite } from "@/hooks/host/use-host-cannot-take-write";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { settleDetachedEpicMutation } from "@/lib/artifacts/detached-epic-mutation";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";

/** An artifact tab's title editor, or a plain one for any other tab. */
export interface TabRenameEditor {
  readonly editor: RenameEditorControl;
  /** No edit may start: the artifact is only drawn, or is gone. */
  readonly startBlocked: boolean;
  /** Read at each press: the draft stays open while its artifact is not confirmed. */
  readonly isBlocked: () => boolean;
  /** Marks an artifact's rename as out, for its commit to settle. */
  readonly send: (title: string) => SentArtifactRename | null;
}

/**
 * The rename rule of an artifact's row, for its tab. A tab also outlives every
 * index session of its task, and waits where the task has none to ask.
 */
export function useTabRenameEditor(artifactId: string | null): TabRenameEditor {
  const editor = useRenameEditor();
  const { isOpen, isSent, setOpen } = editor;
  const active = useArtifactIndexSession();
  const displayed = useArtifactIndexDisplaySession();
  const awaitsIndex = useMaybeEpicStore(artifactsAwaitIndex, false);
  const session = artifactId === null ? null : displayed;
  const close = useCallback(() => setOpen(false), [setOpen]);
  const { writable, openedOn } = useOpenedArtifact({
    session,
    nodeId: artifactId ?? "",
    fromRow: false,
    open: isOpen || isSent,
    onEnded: close,
  });
  const held = artifactId !== null && active === null && awaitsIndex;
  const refused = useArtifactRenameRefused(session, artifactId, null);
  return {
    editor,
    startBlocked: held || refused,
    isBlocked: () => held || (isOpen && !writable),
    send: (title) =>
      artifactId === null ? null : { openedOn, settled: editor.send(title) },
  };
}

// Shared across panes editing the same host-bound agent; cleared on settlement.
const snapshotRenames = new Map<string, symbol>();

function chatRenameRoute(
  state: OpenEpicState,
  tab: EpicCanvasTileRef,
): "other-host" | "ready" | "read" | "refused" {
  const chatsById = state.chats.byId;
  const row = chatRow(chatsById, tab.id);
  // A same-id clone cannot decide this tab's route or receive its overlay.
  if ((row?.hostId ?? tab.hostId) !== tab.hostId) return "other-host";
  if (
    resolveChatWriteRoute({ chatsById, isChatRow: true, nodeId: tab.id }) ===
    "registry-rpc"
  )
    return "ready";
  return row?.docResident === null ? "read" : "refused";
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
 * Plain terminals never reach this handler: they are host sessions (not
 * Y.Doc artifacts) whose titles live on the host, so `TabItem` routes their
 * rename through `useTerminalRenameFor` against the tab's bound host - the
 * mutation's optimistic `terminal.list` patch updates every title surface at
 * once.
 *
 * `viewTabId` is the header (epic) view tab that owns the canvas snapshot;
 * `tab.id` is the content id (chat / artifact), not the per-tab `instanceId`.
 * `sentArtifact` is an artifact's rename only.
 */
export function useRenameCanvasTab(
  epicId: string,
  viewTabId: string,
): (
  tab: EpicCanvasTileRef,
  title: string,
  sentArtifact: SentArtifactRename | null,
) => void {
  const commit = useRenameCanvasTabCommit(epicId, viewTabId);
  // The inline editor commits synchronously. A failed rename stamp can
  // reject before the host request, so the detached promise needs a handler.
  return useCallback(
    (
      tab: EpicCanvasTileRef,
      rawTitle: string,
      sentArtifact: SentArtifactRename | null,
    ): void => {
      settleDetachedEpicMutation(
        commit(tab, rawTitle, sentArtifact),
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
): (
  tab: EpicCanvasTileRef,
  title: string,
  sentArtifact: SentArtifactRename | null,
) => Promise<boolean> {
  const epicHandle = useMaybeOpenEpicHandle();
  const renameArtifactInTab = useEpicCanvasStore((s) => s.renameArtifactInTab);
  // The resolver is fresh each render. Keep the commit shared by all the
  // tabs stable when selection changes, and resolve the owner at the press.
  const resolveOwner = useEpicRecordMutationClient();
  const ownerClient = useRef(resolveOwner);
  useLayoutEffect(() => {
    ownerClient.current = resolveOwner;
  }, [resolveOwner]);
  const { mutateAsync: renameChat } = useEpicRenameChat();
  // `null`, same reason as the mobile twin: the tab this commits for is an
  // argument to the returned callback, and no caller reads `isPending`.
  const { mutateAsync: renameArtifact } = useEpicRenameArtifact(null, true);

  // The host returns the write verdict. Checking a chat rename stamp
  // requires a separate round trip to the worker.
  return useCallback(
    async (
      tab: EpicCanvasTileRef,
      rawTitle: string,
      sentArtifact: SentArtifactRename | null,
    ): Promise<boolean> => {
      const trimmed = rawTitle.trim();
      // No same-title suppression: the optimistic local update can already be
      // ahead of a failed RPC, and resubmitting the visible title is the
      // user's retry path. A duplicate rename RPC is harmless (HEAD behavior);
      // the event only fires on authoritative mutation success.
      if (epicHandle === null || trimmed.length === 0) {
        sentArtifact?.settled(true);
        return false;
      }
      if (tab.type === "terminal") return false;
      // A row the host has not confirmed yet has nothing to rename.
      if (isProvisionalRecordRow(epicHandle.store.getState(), tab.id)) {
        sentArtifact?.settled(true);
        return false;
      }
      const id = tab.id;
      if (tab.type !== "chat") {
        const written = renameArtifact({
          epicId,
          artifactId: id,
          title: trimmed,
          openedOn: sentArtifact?.openedOn,
        }).then(
          (result) => {
            sentArtifact?.settled(!result.updated);
            return result.updated;
          },
          // A host echo can supersede the mutation before its RPC returns.
          // Only persist the title if the row agrees.
          (error: unknown) => {
            const landed = artifactTitleLanded(epicHandle, {
              epicId,
              viewTabId,
              artifactId: id,
              title: trimmed,
            });
            // A write that may have applied is not a refusal.
            sentArtifact?.settled(
              !landed && !(error instanceof ExpiredEpicWriteOutcomeError),
            );
            return landed;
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
      if (readHostCannotTakeWrite(tab.hostId, readLocalHostIdSnapshot))
        return false;
      const route = chatRenameRoute(epicHandle.store.getState(), tab);
      if (route === "refused") return false;
      const needsHome = route === "read";
      // When the projection matches, show the rename through its overlay.
      // That also works for registry-backed chats without a doc row.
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
      // Claim the press before the read so a slow answer cannot dispatch
      // an older name over a later press, including one already writable.
      const proof = needsHome
        ? await readChatRenameHome(
            epicHandle,
            ownerClient.current(tab),
            epicId,
            tab,
          )
        : null;
      const refused = () =>
        needsHome &&
        (snapshotRenames.get(snapshotKey) !== snapshotToken || !proof?.());
      if (refused()) {
        clearSnapshotRename();
        return false;
      }
      const requestId =
        route !== "other-host"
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
      if (refused()) {
        clearSnapshotRename();
        await failed();
        return false;
      }
      // The host's verdict is the RPC's alone; a later fault settling the
      // overlay or the snapshot does not unsay it.
      const written: Promise<boolean> = renameChat({
        epicId,
        chatId: id,
        title: trimmed,
        hostId: tab.hostId,
      }).then(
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
