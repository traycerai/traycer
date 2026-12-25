import { useEffect, useMemo } from "react";
import { Keyboard } from "react-native";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import {
  NEW_TASK_PRESTART_TARGET,
  useNewChatPrestartState,
  type NewChatPrestartSlotState,
} from "@/lib/epics/new-chat-prestart";
import type { StreamRuntimeBinding } from "@/lib/host/stream-runtime-context";
import { earlyStartSettings } from "@/stores/composer/composer-toolbar-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import type { Run } from "../../chat/pickers/run";
import type { Remote } from "../creation";
import { readLaunchWorkspace } from "../launch";
import { useStreamSupport } from "../stream-support";
import type { Folders } from "../workspace/folders";

export type PrestartSlot = NewChatPrestartSlotState["slot"];

/**
 * Starts the agent a Send would launch while the message is being written, so
 * the first answer comes sooner. It draws nothing. `able` false closes it.
 */
export function Prestart({
  slot,
  draftId,
  remote,
  run,
  folders,
  able,
}: {
  slot: PrestartSlot;
  draftId: string;
  remote: Remote | null;
  run: Run;
  folders: Folders;
  able: boolean;
}) {
  const { edited } = useNewChatPrestartState(slot);
  const written = useLandingDraftStore((state) => {
    const row = state.drafts.find((draft) => draft.id === draftId);
    return row !== undefined && !isEmptyLandingDraftContent(row.content);
  });
  useEffect(() => {
    const contentOf = () =>
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId)?.content;
    let last = contentOf();
    return useLandingDraftStore.subscribe(() => {
      const next = contentOf();
      if (next === last) return;
      last = next;
      // A draft also changes when another device edits it.
      if (Keyboard.isVisible()) slot.noteEdit();
    });
  }, [draftId, slot]);

  const eligible = able && written;
  const active = edited && eligible;
  const settings = useStore(
    run.store,
    useShallow((state) => (active ? earlyStartSettings(state) : null)),
  );
  const { rows } = folders;
  const launch = useMemo(() => {
    if (remote === null || settings === null || settings.model === "")
      return null;
    if (rows.some((row) => row.state === "loading")) return null;
    const workspace = readLaunchWorkspace(remote.hostId, draftId);
    return (
      workspace && { target: NEW_TASK_PRESTART_TARGET, settings, ...workspace }
    );
  }, [remote, settings, rows, draftId]);

  const support = useStreamSupport(remote, "chat.draftPrestart.subscribe");
  const client = useMemo(() => {
    if (remote === null) return null;
    const binding: StreamRuntimeBinding = {
      wsStreamClient: remote.streamClient,
      hostId: remote.hostId,
      retain: null,
    };
    return { hostId: remote.hostId, binding, support };
  }, [remote, support]);
  const hostId = remote?.hostId ?? null;
  useEffect(() => {
    slot.update({ draftKey: draftId, hostId, eligible, launch, client });
  }, [slot, draftId, hostId, eligible, launch, client, edited]);
  useEffect(() => () => slot.release(), [slot]);
  return null;
}
