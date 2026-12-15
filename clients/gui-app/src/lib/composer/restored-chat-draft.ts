import { composerBoundHostId } from "@/lib/drafts/draft-mirror-coordinator";
import {
  draftDestinationId,
  ownsOpeningDraftRow,
  openingDraftText,
  type OpeningNote,
} from "@traycer-clients/shared/opening-chat-draft";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { OpeningDraftWriter } from "@/lib/persist/opening-chat-drafts";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { focusedChatTile } from "@/lib/composer/focused-chat-tile";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
  installedAccountPreferences,
  subscribeAccountPreferences,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import {
  useRestoredWindowChat,
  type RestoredWindowChat,
} from "@/providers/windows-bridge-context";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import {
  type DraftSelection,
  type DraftState,
  composerDraftRowIsForeign,
  composerOwnsEmptyDraftSlot,
  readComposerDraftSnapshot,
  selectComposerDraft,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import type { StartupChatTile } from "@/lib/composer/startup-keys";

export interface RestoredChatDraft {
  readonly opening?: OpeningDraftEditor | undefined;
  readonly mayEdit: () => boolean;
  readonly onConfirmation?: (confirm: () => void) => () => void;
}

export interface BoundRestoredChatDraft extends RestoredChatDraft {
  readonly tile: StartupChatTile;
  readonly hostId: string;
  readonly canRetain: () => boolean;
  readonly mayConfirm: () => boolean;
}

export const SelectedRestoredChatDraftContext =
  createContext<BoundRestoredChatDraft | null>(null);

function provesDraftOwner(
  tile: EpicCanvasTileRef | undefined,
  restored: RestoredWindowChat,
  userId: string,
): boolean {
  return (
    tile?.type === "chat" &&
    tile.id === restored.tile.chatId &&
    tile.hostId === restored.localHostId &&
    (tile.ownerUserId === undefined || tile.ownerUserId === userId) &&
    (tile.localDraftOwnerUserId ?? tile.ownerUserId) === userId
  );
}

function ownsDraftRow(restored: RestoredWindowChat): boolean {
  return !composerDraftRowIsForeign(
    readComposerDraftSnapshot(restored.tile),
    restored.localHostId,
  );
}

/**
 * The pending editor owns only the local draft of the tile acknowledged by
 * this window's restore. Its edit callback checks the live scope as well as
 * the render-time identity because a paste or an extension can finish late.
 */
export function useRestoredChatDraft(
  epicId: string,
  viewTabId: string,
  tileInstanceId: string,
): BoundRestoredChatDraft | null {
  const restored = useRestoredWindowChat();
  const namedHost = useHostDirectoryEntry(restored?.localHostId ?? null);
  const localHostId = useReactiveLocalHostId();
  const admittedUser = useAuthStore((state) =>
    admitsLocalPlane(state.status) ? (state.profile?.userId ?? null) : null,
  );
  const preferenceAccount = useSyncExternalStore(
    subscribeAccountPreferences,
    installedAccountPreferences,
    () => null,
  );
  const tab = useTabsStore(selectHostFocusedRef);
  const canvas = useEpicCanvasStore((state) => state.canvasByTabId[viewTabId]);
  const [accepted, setAccepted] = useState<{
    readonly restore: RestoredWindowChat;
    readonly lifetime: AccountWriteLifetime;
  } | null>(null);
  if (
    restored !== null &&
    accepted?.restore !== restored &&
    admittedUser !== null &&
    preferenceAccount === admittedUser
  ) {
    setAccepted({ restore: restored, lifetime: captureAccountWriteLifetime() });
  }
  const lifetime =
    accepted !== null && accepted.restore === restored
      ? accepted.lifetime
      : null;
  return useMemo(() => {
    const tile = canvas?.tilesByInstanceId[tileInstanceId];
    if (
      restored === null ||
      !matchesLocalHost(restored.localHostId, localHostId, namedHost?.kind) ||
      admittedUser === null ||
      preferenceAccount !== admittedUser ||
      lifetime?.accountId !== admittedUser ||
      !accountWriteLifetimeCurrent(lifetime) ||
      tab?.kind !== "epic" ||
      !matchesRestoredTile(restored.tile, focusedChatTile()) ||
      !matchesRestoredView(restored.tile, epicId, viewTabId, tileInstanceId) ||
      !provesDraftOwner(tile, restored, admittedUser) ||
      !ownsDraftRow(restored)
    )
      return null;

    const canRetain = (): boolean => {
      const auth = useAuthStore.getState();
      const state = useEpicCanvasStore.getState();
      return (
        admitsLocalPlane(auth.status) &&
        auth.profile?.userId === admittedUser &&
        accountWriteLifetimeCurrent(lifetime) &&
        state.openTabOrder.includes(viewTabId) &&
        state.tabsById[viewTabId]?.epicId === restored.tile.epicId &&
        provesDraftOwner(
          state.canvasByTabId[viewTabId]?.tilesByInstanceId[tileInstanceId],
          restored,
          admittedUser,
        )
      );
    };
    const mayConfirm = (): boolean => {
      const directory = getHostBindingSnapshot()?.directory;
      return (
        canRetain() &&
        ownsDraftRow(restored) &&
        matchesLocalHost(
          restored.localHostId,
          directory?.getLocalHostId() ?? null,
          directory?.findById(restored.localHostId)?.kind,
        )
      );
    };
    return {
      tile: restored.tile,
      hostId: restored.localHostId,
      canRetain,
      mayConfirm,
      mayEdit: () =>
        canRetain() &&
        ownsDraftRow(restored) &&
        matchesRestoredTile(restored.tile, focusedChatTile()),
    };
  }, [
    admittedUser,
    canvas,
    epicId,
    lifetime,
    localHostId,
    namedHost,
    preferenceAccount,
    restored,
    tab,
    tileInstanceId,
    viewTabId,
  ]);
}

function matchesLocalHost(
  restoredHostId: string,
  localHostId: string | null,
  hostKind: string | undefined,
): boolean {
  return (
    (hostKind === undefined || hostKind === "local") &&
    (localHostId === null || localHostId === restoredHostId)
  );
}

function matchesRestoredTile(
  expected: StartupChatTile,
  focused: StartupChatTile | null,
): boolean {
  return (
    focused?.chatId === expected.chatId &&
    matchesRestoredView(
      expected,
      focused.epicId,
      focused.viewTabId,
      focused.tileInstanceId,
    )
  );
}

function matchesRestoredView(
  tile: StartupChatTile,
  epicId: string,
  viewTabId: string,
  tileInstanceId: string,
): boolean {
  return (
    tile.epicId === epicId &&
    tile.viewTabId === viewTabId &&
    tile.tileInstanceId === tileInstanceId
  );
}

export function useClaimedRestoredChatDraft(
  draft: BoundRestoredChatDraft | null,
): BoundRestoredChatDraft | null {
  const controller = getEpicSessionController();
  const epicId = draft?.tile.epicId;
  const tabId = draft?.tile.viewTabId;
  const readClaim = useCallback(
    () =>
      epicId !== undefined &&
      tabId !== undefined &&
      controller.readTabSnapshot(epicId, tabId).desktopOwnershipClaimed,
    [controller, epicId, tabId],
  );
  const subscribe = useCallback(
    (listener: () => void) =>
      tabId === undefined ? () => undefined : controller.subscribe(listener),
    [controller, tabId],
  );
  const claimed = useSyncExternalStore(subscribe, readClaim, readClaim);
  useEffect(() => {
    if (claimed || draft?.mayEdit() !== true) return;
    controller.claimRestoredTab(draft.tile.epicId, draft.tile.viewTabId);
  }, [claimed, controller, draft]);
  return useMemo(() => {
    if (!claimed || draft === null) return null;
    return {
      ...draft,
      // A registry eviction can make a still-open tab reclaim its slot. The
      // document stays in this window until the tab or draft owner leaves.
      mayConfirm: () => readClaim() && draft.mayConfirm(),
    };
  }, [claimed, draft, readClaim]);
}

/** An opening editor is never registered as a mirror or a startup hand-back.
 * The live verdict still belongs to the existing ChatComposer slot. */
export class OpeningDraftEditor {
  private readonly ordinary: ChatDraftAddress;
  readonly isolated: ChatDraftAddress;
  private note: OpeningNote;
  private latest: Promise<boolean>;
  private readonly listeners = new Set<() => void>();
  private state: {
    readonly unsaved: boolean;
    readonly conflict: boolean;
    readonly edited: boolean;
  };
  private settling = false;
  constructor(private readonly writer: OpeningDraftWriter) {
    const { epicId, chatId } = writer.scope;
    const id = draftDestinationId(writer.scope);
    this.ordinary = { epicId, chatId, destination: { id, isolated: false } };
    this.isolated = { epicId, chatId, destination: { id, isolated: true } };
    this.note = writer.initial;
    this.state = {
      unsaved: writer.unsaved,
      edited: writer.initial.edited,
      conflict: false,
    };
    this.latest = Promise.resolve(!writer.unsaved);
  }

  readonly snapshot = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private publish(unsaved: boolean, conflict: boolean): void {
    const { edited } = this.note;
    if (
      this.state.unsaved === unsaved &&
      this.state.conflict === conflict &&
      this.state.edited === edited
    )
      return;
    this.state = { unsaved, conflict, edited };
    for (const listener of this.listeners) listener();
  }

  get recover() {
    return this.writer.otherNotes ? this.writer.recover : undefined;
  }

  get current(): OpeningNote {
    return this.note;
  }

  get canKeepBoth(): boolean {
    return !this.state.unsaved || this.writer.retained?.(this.note) === true;
  }

  /** Recheck the actual projection at handoff. Browser rows and desktop
   * projections can both change independently of the opening snapshot.
   * A vanished base stays ambiguous, except for the slot this editor's own
   * send emptied, which keeps its proof through main's deletion of the row
   * ({@link composerOwnsEmptyDraftSlot}). */
  addressFor(drafts: Partial<Record<string, DraftState>>): ChatDraftAddress {
    const row = selectComposerDraft(drafts, this.ordinary);
    if (
      selectComposerDraft(drafts, this.isolated) !== undefined ||
      composerOwnsEmptyDraftSlot(drafts, this.isolated)
    )
      return this.isolated;
    if (row === undefined)
      return this.note.baseDraftId === null ||
        composerOwnsEmptyDraftSlot(drafts, this.ordinary)
        ? this.ordinary
        : this.isolated;
    return ownsOpeningDraftRow(this.writer.scope, row)
      ? this.ordinary
      : this.isolated;
  }

  change(content: JsonContent | null, selection: DraftSelection): boolean {
    const text = content === null ? this.note.text : openingDraftText(content);
    if (text === null) {
      this.publish(true, true);
      return false;
    }
    if (!this.note.edited && content === null) {
      this.note = { ...this.note, selection };
      return true;
    }
    const note = {
      ...this.note,
      text,
      selection,
      edited: this.note.edited || content !== null,
      sequence: this.note.sequence + 1,
    };
    this.note = note;
    this.latest = this.writer.save(note);
    void this.latest.then((saved) => {
      if (this.note === note) this.publish(!saved, this.state.conflict);
    });
    return true;
  }

  private async latestSaved(
    eligible: () => boolean,
  ): Promise<OpeningNote | null> {
    let note = this.note;
    while (note.edited) {
      const saved = await this.latest;
      if (!eligible()) return null;
      if (note !== this.note) {
        note = this.note;
        continue;
      }
      if (!saved) {
        this.publish(true, true);
        return null;
      }
      break;
    }
    return note;
  }

  async keepBoth(eligible: () => boolean): Promise<boolean> {
    if (!this.state.conflict || !eligible()) return false;
    // An unsaved note can only be left behind if this exact edit survives
    // the private editor. It must never enter the adoption path.
    if (this.state.unsaved) return this.canKeepBoth;
    const saved = await this.latestSaved(eligible);
    if (saved !== this.note || !eligible()) return false;
    if (saved.edited && !saved.separate && !(await this.writer.keep?.(saved))) {
      if (saved === this.note) this.publish(true, true);
      return false;
    }
    return saved === this.note && eligible();
  }

  async finish(
    eligible: () => boolean,
    address: StartupChatTile,
  ): Promise<boolean> {
    if (this.settling || this.state.conflict) return false;
    this.settling = true;
    try {
      const note = await this.latestSaved(eligible);
      if (!note || !eligible()) return false;
      // Do not retire a private writer just because an untouched editor
      // became eligible. The final composition may still be in the DOM.
      if (
        note !== this.note ||
        this.writer.otherNotes ||
        (note.edited && note.separate)
      ) {
        this.publish(this.state.unsaved, true);
        return false;
      }
      if (!note.edited) return true;
      if (composerBoundHostId(address) !== null) {
        this.publish(this.state.unsaved, true);
        return false;
      }
      const result = await this.writer.finish(note);
      if (!eligible()) return false;
      if (
        result.kind !== "adopted" ||
        !this.adoptionVisible(address, note, result.draftId)
      ) {
        this.publish(this.state.unsaved, true);
        return false;
      }
      return true;
    } catch {
      this.publish(true, true);
      return false;
    } finally {
      this.settling = false;
    }
  }

  private adoptionVisible(
    address: StartupChatTile,
    note: OpeningNote,
    draftId: string,
  ): boolean {
    const projected = readComposerDraftSnapshot(address);
    return (
      note === this.note &&
      projected.draftId === draftId &&
      projected.draftEditId === note.epoch &&
      ownsOpeningDraftRow(this.writer.scope, projected)
    );
  }
}
