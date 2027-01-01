import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  readCloudDraftCopies,
  subscribeCloudDraftCopies,
  type CopiedDraft,
} from "@/lib/drafts/cloud-draft-copies";
import {
  cloudDraftCopiesAreDue,
  restoreCloudDraftCopies,
  syncCloudDraftCopies,
  type CloudDraftCopyPeer,
  type CloudDraftCopyResult,
} from "@/lib/drafts/cloud-draft-copy-sync";
import { landingPlacementHostId } from "@/lib/drafts/draft-local-edits";
import {
  draftMirrorTakes,
  newChatBoundHostId,
  subscribeDraftMirrorSessions,
  subscribeDraftSavesFailing,
} from "@/lib/drafts/draft-mirror-coordinator";
import { DEFAULT_DRAFT_MIRROR_TIMING } from "@/lib/drafts/draft-mirror-timing";
import {
  draftMirrorSignalWhile,
  draftMirrorWriteIsCurrent,
} from "@/lib/drafts/draft-mirror-write-lifetime";
import { usePoolViewerClient } from "@/hooks/host/use-pool-viewer-client";
import { useServedByCloud } from "@/lib/host/serving-decision";
import { appLogger, describeLogError } from "@/lib/logger";
import { isWebApp } from "@/lib/mobile-app";
import { supportsExclusiveDraftWrites } from "@/lib/persist/account-storage-lock";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { useCloudDraftsDirectory } from "./use-cloud-drafts-directory";
import { usePoolDraftList } from "./use-pool-drafts";

/** A tab shown again after this long reads the cloud's drafts again. */
const LIST_AGAIN_AFTER_MS = 5 * 60_000;

/**
 * Whether no computer can take `draft`. Asked of the computer that has it, or
 * would get it: which one serves the app says nothing about a draft that
 * belongs to another one, which is off.
 */
function noComputerTakes({
  id,
  taskId,
  ownerHostId,
  queued,
}: CopiedDraft): boolean {
  if (queued) return true;
  const homes =
    taskId === null
      ? [ownerHostId ?? landingPlacementHostId()]
      : [ownerHostId, newChatBoundHostId(taskId)];
  return !useSelectionAuthorityStore
    .getState()
    .leases.some(
      ({ hostId, status }) =>
        status === "ready" &&
        homes.includes(hostId) &&
        draftMirrorTakes(hostId, id),
    );
}

/** Hears whatever can give a draft something to save, or a computer to take it. */
function subscribeDraftsToCopy(listener: () => void): () => void {
  const offs = [
    useLandingDraftStore.subscribe(listener),
    useNewConversationModalStore.subscribe(listener),
    usePendingSandboxSendStore.subscribe(listener),
    useSelectionAuthorityStore.subscribe(listener),
    subscribeDraftMirrorSessions(listener),
    subscribeDraftSavesFailing(listener),
  ];
  return () => {
    for (const off of offs) off();
  };
}

interface Repeating {
  /** Runs soon, together with what follows shortly. */
  readonly soon: () => void;
  readonly now: () => void;
  readonly stop: () => void;
}

/**
 * Runs `pass` one at a time. A change during a pass starts another, and one
 * that did not finish is tried again, later each time.
 */
function repeating(
  pass: () => Promise<CloudDraftCopyResult>,
  onUnserved: () => void,
): Repeating {
  const { debounceMs, maxWaitMs, retryBackoffMs, maxRetryBackoffMs } =
    DEFAULT_DRAFT_MIRROR_TIMING;
  let timer: number | null = null;
  let firstAskedAt: number | null = null;
  let running = false;
  let again: "soon" | "now" | null = null;
  let stopped = false;
  let failures = 0;

  const runIn = (delayMs: number): void => {
    if (timer !== null) clearTimeout(timer);
    timer = window.setTimeout(run, delayMs);
  };
  const run = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (stopped) return;
    if (running) {
      again = "now";
      return;
    }
    firstAskedAt = null;
    running = true;
    void pass()
      .catch((error: unknown): CloudDraftCopyResult => {
        appLogger.warn("[cloud-draft-copies] a pass failed", {
          error: describeLogError(error),
        });
        return "retry";
      })
      .then((result) => {
        running = false;
        if (stopped) return;
        if (result === "unserved") {
          onUnserved();
          return;
        }
        failures = result === "retry" ? failures + 1 : 0;
        const next = again;
        again = null;
        if (next === "now") run();
        else if (failures > 0)
          runIn(
            Math.min(retryBackoffMs * 2 ** (failures - 1), maxRetryBackoffMs),
          );
        else if (next === "soon") soon();
      });
  };
  const soon = (): void => {
    if (running) {
      again ??= "soon";
      return;
    }
    const now = Date.now();
    firstAskedAt ??= now;
    runIn(Math.max(0, Math.min(debounceMs, firstAskedAt + maxWaitMs - now)));
  };
  return {
    soon,
    now: run,
    stop: () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
    },
  };
}

/**
 * The website's backup of start-page and "new agent" drafts in the cloud
 * (`lib/drafts/cloud-draft-copies.ts`). Does nothing in every other shell, in a
 * build with no cloud store, and in a browser that cannot lock.
 */
export function CloudDraftCopiesMount() {
  const viewer = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  return isWebApp() &&
    viewer !== null &&
    readProcessHostRpcTierPlan().pool !== null &&
    supportsExclusiveDraftWrites()
    ? createElement(CloudDraftCopies, { key: viewer, viewer })
    : null;
}

/** The page can hide before the due check has even mounted the cloud client. */
function pageBackup() {
  let saving: Repeating | null = null;
  let pending = false;
  return {
    connect: (pass: Repeating | null) => {
      saving = pass;
      if (pass === null) return;
      if (pending) {
        pending = false;
        pass.now();
      } else pass.soon();
    },
    flush(checking: Repeating) {
      if (saving !== null) saving.now();
      else {
        pending = true;
        checking.now();
      }
    },
  };
}

function CloudDraftCopies({ viewer }: { readonly viewer: string }) {
  const servedByCloud = useServedByCloud();
  const [unserved, setUnserved] = useState(false);
  const [round, setRound] = useState(0);
  const [listedRound, setListedRound] = useState(-1);
  const hasCopies = useSyncExternalStore(
    subscribeCloudDraftCopies,
    () => readCloudDraftCopies(viewer).length > 0,
  );
  useEffect(() => {
    let startedAt = Date.now();
    const onShown = (): void => {
      if (
        document.visibilityState !== "visible" ||
        Date.now() - startedAt < LIST_AGAIN_AFTER_MS
      )
        return;
      startedAt = Date.now();
      setRound((value) => value + 1);
    };
    document.addEventListener("visibilitychange", onShown);
    return () => document.removeEventListener("visibilitychange", onShown);
  }, []);
  const [due, setDue] = useState(false);
  const [backup] = useState(pageBackup);
  useEffect(() => {
    const checking = repeating(
      () => {
        setDue(cloudDraftCopiesAreDue(viewer, noComputerTakes));
        return Promise.resolve("done");
      },
      () => undefined,
    );
    checking.soon();
    const unsubscribe = subscribeDraftsToCopy(checking.soon);
    const flush = (): void => {
      try {
        draftRuntimeRegistry.flushAll();
      } finally {
        backup.flush(checking);
      }
    };
    const onHide = (): void => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("blur", flush);
    window.addEventListener("pagehide", flush);
    return () => {
      checking.stop();
      unsubscribe();
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("blur", flush);
      window.removeEventListener("pagehide", flush);
    };
  }, [viewer, backup]);
  const onListed = useCallback(() => setListedRound(round), [round]);
  const onUnserved = useCallback(() => setUnserved(true), []);
  // The connection to the cloud is kept only while there is work for it.
  if (unserved || !(servedByCloud || hasCopies || due || listedRound !== round))
    return null;
  return createElement(ConnectedCloudDraftCopies, {
    key: round,
    connect: backup.connect,
    onListed,
    onUnserved,
  });
}

function ConnectedCloudDraftCopies(props: {
  readonly connect: (pass: Repeating | null) => void;
  readonly onListed: () => void;
  readonly onUnserved: () => void;
}): null {
  const { client, viewer } = usePoolViewerClient();
  const { refetch } = usePoolDraftList({ client, viewer }, "ingest");
  const poolId = client === null ? null : POOL_HOST_ID;
  const directory = useCloudDraftsDirectory(client, poolId, poolId);
  const refreshScope = useCallback(() => {
    void refetch();
  }, [refetch]);
  // Asked for by each pass: "Clear local data" ends the passes under way, and
  // the next one starts on what is there then.
  const peerNow = useMemo((): (() => CloudDraftCopyPeer) | null => {
    if (client === null || viewer === null) return null;
    return () => {
      const lifetime = draftMirrorSignalWhile(() => {
        const { status, contextMetadata } = useAuthStore.getState();
        return (
          contextMetadata?.userId === viewer &&
          authorizesCloudCapability(status) &&
          client.getRequestContextUserId() === viewer
        );
      });
      return {
        userId: viewer,
        client,
        refreshScope,
        lifetime,
        current: () => draftMirrorWriteIsCurrent(lifetime),
      };
    };
  }, [client, viewer, refreshScope]);
  const { onListed, onUnserved, connect } = props;

  useEffect(() => {
    if (peerNow === null) return;
    const saving = repeating(
      () => syncCloudDraftCopies(peerNow(), noComputerTakes),
      onUnserved,
    );
    const unsubscribe = subscribeDraftsToCopy(saving.soon);
    connect(saving);
    return () => {
      connect(null);
      saving.stop();
      unsubscribe();
    };
  }, [peerNow, onUnserved, connect]);

  const { settled, chats } = directory;
  useEffect(() => {
    if (peerNow === null || !settled) return;
    const restoring = repeating(async () => {
      const result = await restoreCloudDraftCopies(peerNow(), chats);
      if (result === "done") onListed();
      return result;
    }, onUnserved);
    restoring.now();
    // A "new agent" box that became free takes the copy that waits for it.
    const unsubscribeBoxes = useNewConversationModalStore.subscribe(
      restoring.soon,
    );
    const unsubscribeOpenBox = useNewConversationModalOpenStore.subscribe(
      restoring.soon,
    );
    return () => {
      restoring.stop();
      unsubscribeBoxes();
      unsubscribeOpenBox();
    };
  }, [peerNow, settled, chats, onListed, onUnserved]);
  return null;
}
