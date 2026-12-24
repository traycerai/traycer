import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  editSandboxSetupScript,
  SandboxSetupAccountError,
  type SandboxSetupOs,
  type SandboxSetupTarget,
} from "@/components/sandbox-setup/sandbox-setup-account";
import {
  platformSetupSettings,
  type PlatformSetupSettings,
} from "@/components/sandbox-setup/sandbox-setup-platforms";
import {
  shownSandboxSetupAnswer,
  useSandboxSetupData,
  useSandboxSetupIdentity,
  type SandboxSetupAnswer,
  type SandboxSetupData,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";

interface ScriptDraft {
  readonly environmentId: string;
  readonly script: string;
  /** The approved version the edit started from, and the one it replaces. */
  readonly baseVersionId: string;
  readonly turnOnCount: number;
}

export interface SandboxSetupScriptEdit {
  /** The unsaved text, or null while the box shows the approved script. */
  readonly draft: string | null;
  /** The setup changed after the edit began, so it can no longer be saved. */
  readonly stale: boolean;
  readonly saving: boolean;
  readonly saveFailed: boolean;
  readonly change: (script: string) => void;
  readonly save: (needsSecrets: boolean) => void;
  /** Drops the edit and shows the setup as it is now. */
  readonly reload: () => void;
}

export interface SandboxSetupTab {
  readonly platforms: readonly PlatformSetupSettings[];
  readonly failed: boolean;
  readonly selectedOs: SandboxSetupOs;
  readonly selectOs: (os: SandboxSetupOs) => void;
  readonly edits: Readonly<Record<SandboxSetupOs, SandboxSetupScriptEdit>>;
  /** Some platform's script has text that is not saved. */
  readonly unsaved: boolean;
}

/**
 * What the Setup tab shows and what a person has typed into it. The page holds
 * it above its tabs, so an unsaved script lasts as long as the page. The state
 * is one configuration's: a caller whose configuration changes keys the
 * component that holds it. `environmentId` is null while that configuration's
 * environment is unread: nothing is read, and an unsaved script is kept.
 */
export function useSandboxSetupTab(
  environmentId: string | null,
): SandboxSetupTab {
  const linux = useSandboxSetupData(setupTarget(environmentId, "linux"));
  const windows = useSandboxSetupData(setupTarget(environmentId, "windows"));
  const linuxPlatform = shownPlatform(linux);
  const windowsPlatform = shownPlatform(windows);
  const [selectedOs, selectOs] = useState<SandboxSetupOs>("linux");
  const linuxEdit = useScriptEdit(environmentId, "linux", linux);
  const windowsEdit = useScriptEdit(environmentId, "windows", windows);
  return {
    platforms: [linuxPlatform, windowsPlatform].filter(
      (platform) => platform !== null,
    ),
    failed: linux.kind === "error" || windows.kind === "error",
    selectedOs,
    selectOs,
    edits: { linux: linuxEdit, windows: windowsEdit },
    unsaved: linuxEdit.draft !== null || windowsEdit.draft !== null,
  };
}

function setupTarget(
  environmentId: string | null,
  os: SandboxSetupOs,
): SandboxSetupTarget | null {
  return environmentId === null ? null : { environmentId, os };
}

/** A failed check keeps the last answer on screen, with the error beside it. */
function shownPlatform(data: SandboxSetupData): PlatformSetupSettings | null {
  const answer = shownSandboxSetupAnswer(data);
  return answer === null ? null : platformSetupSettings(answer);
}

function useScriptEdit(
  environmentId: string | null,
  os: SandboxSetupOs,
  data: SandboxSetupData,
): SandboxSetupScriptEdit {
  const { auth, userId } = useSandboxSetupIdentity();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<ScriptDraft | null>(null);
  const { holder, take } = useWriteSlot<"save">();
  const saving = holder !== null;

  const current = editableScript(shownSandboxSetupAnswer(data));
  if (draft !== null && !draftHolds(draft, data)) setDraft(null);

  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: sandboxSetupQueryKeys.environment(userId, environmentId),
    });
  const edit = usePressCapturedMutation(
    () => {
      if (auth === null) throw new Error("Could not save setup.");
      return auth.environmentCloud();
    },
    {
      // The draft's own environment: a new key forgets a save and its failure.
      mutationKey: sandboxSetupQueryKeys.action(
        draft?.environmentId ?? environmentId,
        "edit",
      ),
      mutationFn: (
        input: ScriptDraft & { readonly needsSecrets: boolean },
        cloud,
      ) => editSandboxSetupScript(cloud, { os, ...input }),
      onSuccess: refresh,
      onError: (error) => {
        if (isStaleEdit(error)) return refresh();
        return undefined;
      },
    },
  );

  return {
    draft: draft?.script ?? null,
    // A save's own answer moves the approved version before the draft goes.
    stale:
      draft !== null &&
      !saving &&
      (isStaleEdit(edit.error) ||
        draft.baseVersionId !== current?.baseVersionId),
    saving,
    saveFailed: draft !== null && !saving && edit.isError,
    change: (script) => {
      if (current === null) return;
      // The last draft's failure is not this one's.
      if (draft === null) edit.reset();
      const base = draft ?? current;
      setDraft(
        script === current.script &&
          base.baseVersionId === current.baseVersionId
          ? null
          : { ...base, script },
      );
    },
    save: (needsSecrets) => {
      if (draft === null) return;
      const release = take("save");
      if (release === null) return;
      void edit
        .mutateAsync({ ...draft, needsSecrets })
        .then(() => setDraft(null))
        .catch(() => undefined)
        .finally(release);
    },
    reload: () => {
      edit.reset();
      setDraft(null);
      void refresh();
    },
  };
}

/**
 * A draft holds only while the shown answer still lets the person edit the
 * setup it began on. An answer of off, of no edit or of a new turn-on drops
 * it, so a later editable answer does not bring it back. With no answer there
 * is nothing to judge it by, so it waits for one.
 */
function draftHolds(draft: ScriptDraft, data: SandboxSetupData): boolean {
  const answer = shownSandboxSetupAnswer(data);
  if (answer === null && data.kind !== "idle") return true;
  const current = editableScript(answer);
  return (
    current?.environmentId === draft.environmentId &&
    current.turnOnCount === draft.turnOnCount
  );
}

/** The approved script as an edit of it would begin, where one may begin. */
function editableScript(answer: SandboxSetupAnswer | null): ScriptDraft | null {
  if (answer === null) return null;
  const { approved, canEdit, setup } = answer.settings;
  if (!canEdit || approved === null || approved.script === null) return null;
  return {
    environmentId: answer.target.environmentId,
    script: approved.script,
    baseVersionId: approved.versionId,
    turnOnCount: setup.turnOnCount,
  };
}

export function isStaleEdit(error: unknown): boolean {
  return (
    error instanceof SandboxSetupAccountError &&
    error.code === "setup_out_of_date"
  );
}
