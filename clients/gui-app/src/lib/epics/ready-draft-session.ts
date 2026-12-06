import { useEffect, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostStreamClientFor } from "@/hooks/host/use-host-stream-client-for";
import { useStreamAuthRevalidator } from "@/lib/host/stream-auth-revalidator";
import { useStreamMethodSupportFor } from "@/lib/host/stream-runtime-context";

/**
 * PROBE build switch (probe/P07-ready-before-send only): a Start-page draft
 * being written keeps one agent runtime ready on its host. Off unless the
 * renderer is built with VITE_DESKTOP_P07_READY_BEFORE_SEND=1.
 */
export const READY_BEFORE_SEND =
  String(import.meta.env["VITE_DESKTOP_P07_READY_BEFORE_SEND"]) === "1";

type DraftReservation = { readonly epicId: string; readonly chatId: string };

/** Task and chat ids a draft's ready runtime was started under, by draft. */
const reservations = new Map<string, DraftReservation>();

/** The draft's open `chat.readyDraft.subscribe`, by draft. */
const openSessions = new Map<string, { readonly close: () => void }>();

/**
 * How long a stream handed to a create stays open when the create path never
 * releases it (a submit refused after taking the reservation).
 */
const HANDED_STREAM_CEILING_MS = 30_000;

function reserveDraftIds(draftId: string): DraftReservation {
  const existing = reservations.get(draftId);
  if (existing !== undefined) return existing;
  const minted = { epicId: uuidv4(), chatId: uuidv4() };
  reservations.set(draftId, minted);
  return minted;
}

/**
 * The ids Send creates with when the draft's runtime was started under them.
 * The draft's stream is handed to the create: clearing the composer no longer
 * closes it, so the host's hold on the runtime (taken when `epic.create`
 * arrives) cannot lose a race with the close. `release` closes it once the
 * create has settled.
 */
export function takeDraftReservation(
  draftId: string,
): (DraftReservation & { readonly release: () => void }) | null {
  if (!READY_BEFORE_SEND) return null;
  const reservation = reservations.get(draftId) ?? null;
  reservations.delete(draftId);
  if (reservation === null) return null;
  const session = openSessions.get(draftId) ?? null;
  openSessions.delete(draftId);
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    clearTimeout(ceiling);
    session?.close();
  };
  const ceiling = setTimeout(release, HANDED_STREAM_CEILING_MS);
  return { ...reservation, release };
}

/** Drops every reservation with the outgoing identity. */
export function clearDraftReservations(): void {
  reservations.clear();
  for (const session of openSessions.values()) session.close();
  openSessions.clear();
}

/**
 * How long typing must pause before a draft's runtime starts: a quick Enter
 * sends before it, as without the switch, and no process starts under a
 * keystroke.
 */
const READY_DRAFT_TYPING_PAUSE_MS = 400;

/**
 * Keeps `chat.readyDraft.subscribe` open while the draft has text and Claude
 * selected on a host that serves it, from the first pause in typing; reopened
 * when the run settings or folders change (by value), closed when the text is
 * cleared or the composer unmounts.
 */
export function useReadyDraftSession(input: {
  readonly draftId: string | null;
  readonly hostId: string | null;
  readonly hasText: boolean;
  /** Changes on every edit; the start waits for it to rest. */
  readonly contentRevision: unknown;
  readonly settings: ChatRunSettings | null;
  readonly workspacePaths: readonly string[];
}): void {
  const { draftId, hostId, hasText, contentRevision, settings, workspacePaths } =
    input;
  const wanted =
    READY_BEFORE_SEND &&
    draftId !== null &&
    hostId !== null &&
    hasText &&
    settings !== null &&
    settings.harnessId === "claude" &&
    settings.model.length > 0;
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!wanted) {
      setArmed(false);
      return;
    }
    if (armed) return;
    const timer = setTimeout(() => setArmed(true), READY_DRAFT_TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [wanted, armed, contentRevision]);
  const host = useHostDirectoryEntry(wanted ? hostId : null);
  const auth = useStreamAuthRevalidator();
  const client = useHostStreamClientFor(host, auth);
  const support = useStreamMethodSupportFor(client, "chat.readyDraft.subscribe");
  const openKey =
    wanted && armed && client !== null && support !== "unsupported"
      ? JSON.stringify({ draftId, settings, workspacePaths })
      : null;
  useEffect(() => {
    if (openKey === null || client === null) return;
    const open: {
      readonly draftId: string;
      readonly settings: ChatRunSettings;
      readonly workspacePaths: string[];
    } = JSON.parse(openKey);
    const ids = reserveDraftIds(open.draftId);
    const session = client.subscribe("chat.readyDraft.subscribe", {
      epicId: ids.epicId,
      chatId: ids.chatId,
      settings: open.settings,
      workspacePaths: open.workspacePaths,
    });
    openSessions.set(open.draftId, session);
    return () => {
      // A stream handed to a create (`takeDraftReservation`) is no longer
      // this effect's to close.
      if (openSessions.get(open.draftId) !== session) return;
      openSessions.delete(open.draftId);
      session.close();
    };
  }, [openKey, client]);
}
