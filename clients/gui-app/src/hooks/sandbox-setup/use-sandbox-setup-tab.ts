import { useState } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import {
  editSandboxSetupScript,
  isStaleSetupError,
  type SandboxSetupOs,
  type SandboxSetupSettings,
  type SandboxSetupTarget,
} from "@/components/sandbox-setup/sandbox-setup-account";
import {
  platformSetupSettings,
  type PlatformSetupSettings,
} from "@/components/sandbox-setup/sandbox-setup-platforms";
import {
  isSandboxSetupOn,
  useReadSandboxSetupAgain,
  useSandboxSetupBuilds,
  useSandboxSetupIdentity,
  useSandboxSetupSettings,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import {
  useSandboxSetupHistoryView,
  type SandboxSetupHistoryView,
} from "@/hooks/sandbox-setup/use-sandbox-setup-history-view";
import {
  useSandboxSetupRepositoriesEdit,
  type SandboxSetupRepositoriesBlock,
  type SandboxSetupRepositoriesEdit,
} from "@/hooks/sandbox-setup/use-sandbox-setup-repositories-edit";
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

/** How the reads of the setup on screen are doing. */
export interface SandboxSetupTabReads {
  /**
   * When the oldest answer a system shows was given, its settings or the
   * builds, once further reads of it keep failing. One failed read leaves it
   * null: the next one runs by itself.
   */
  readonly staleSince: Readonly<Record<SandboxSetupOs, number | null>>;
  /** The systems whose settings failed to load, with no answer to show. */
  readonly failedSystems: readonly SandboxSetupOs[];
  readonly macLoading: boolean;
  /** The builds failed to load, with no list to show. */
  readonly buildsFailed: boolean;
  /** Reads what failed again; resolves once it has answered or failed. */
  readonly readAgain: () => Promise<void>;
}

export interface SandboxSetupTab {
  readonly platforms: readonly PlatformSetupSettings[];
  readonly reads: SandboxSetupTabReads;
  readonly selectedOs: SandboxSetupOs;
  readonly selectOs: (os: SandboxSetupOs) => void;
  readonly history: SandboxSetupHistoryView;
  readonly edits: Readonly<Record<SandboxSetupOs, SandboxSetupScriptEdit>>;
  /** Some platform's script has text that is not saved. */
  readonly unsaved: boolean;
  readonly repositories: SandboxSetupRepositoriesEdit;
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
  const linuxRead = useSandboxSetupSettings(
    setupTarget(environmentId, "linux"),
  );
  const windowsRead = useSandboxSetupSettings(
    setupTarget(environmentId, "windows"),
  );
  const macRead = useSandboxSetupSettings(setupTarget(environmentId, "macos"));
  const on =
    isSandboxSetupOn(linuxRead.data) || isSandboxSetupOn(windowsRead.data);
  const buildsRead = useSandboxSetupBuilds(environmentId, on);
  const builds = buildsRead.data;
  // A service with no builds route has no setup to show.
  const settingsShown = (read: typeof linuxRead) => {
    if (read.data === undefined) return undefined;
    return isSandboxSetupOn(read.data) && builds !== null ? read.data : null;
  };
  const linux = settingsShown(linuxRead);
  const windows = settingsShown(windowsRead);
  // The image service and its switch govern only Linux and Windows.
  const macos = macRead.data;
  const [selectedOs, setSelectedOs] = useState<SandboxSetupOs>("linux");
  const linuxEdit = useScriptEdit(environmentId, "linux", linux);
  const windowsEdit = useScriptEdit(environmentId, "windows", windows);
  const macEdit = useScriptEdit(environmentId, "macos", macos);
  const platforms =
    environmentId === null
      ? []
      : (
          [
            ["linux", linux],
            ["windows", windows],
            ["macos", macos],
          ] as const
        ).flatMap(([os, settings]) =>
          settings === null || settings === undefined
            ? []
            : [
                platformSetupSettings(
                  { environmentId, os },
                  settings,
                  builds ?? null,
                ),
              ],
        );
  const history = useSandboxSetupHistoryView(
    platforms,
    {
      settings: {
        linux: linuxRead.dataUpdatedAt,
        windows: windowsRead.dataUpdatedAt,
        macos: macRead.dataUpdatedAt,
      },
      builds: buildsRead.dataUpdatedAt,
    },
    setSelectedOs,
  );
  const linuxStale = useStaleSince(linuxRead, isSandboxSetupOn(linuxRead.data));
  const windowsStale = useStaleSince(
    windowsRead,
    isSandboxSetupOn(windowsRead.data),
  );
  const buildsStale = useStaleSince(buildsRead, on);
  const macStale = useStaleSince(macRead, isSandboxSetupOn(macos));
  const readAgain = useReadSandboxSetupAgain(environmentId);
  const unsaved = [linuxEdit, windowsEdit, macEdit].some(
    (edit) => edit.draft !== null,
  );
  const unread =
    linux === undefined || windows === undefined || macos === undefined;
  // A repository write checks every approved base, including an image setup
  // hidden by the switch. Only the changed systems decide if it needs a build.
  const bases = [
    ["linux", linuxRead.data],
    ["windows", windowsRead.data],
    ["macos", macos],
  ] as const;
  const repositories = useSandboxSetupRepositoriesEdit({
    environmentId,
    bases: bases.flatMap(([os, settings]) =>
      settings?.approved
        ? [{ os, baseVersionId: settings.approved.versionId }]
        : [],
    ),
    platforms,
    unanswered: {
      linux: linux === undefined,
      windows: windows === undefined,
      macos: macos === undefined,
    },
    blocked: repositoriesBlock(platforms, unread, unsaved),
  });
  return {
    platforms,
    reads: {
      staleSince: {
        linux: oldest(linuxStale, buildsStale),
        windows: oldest(windowsStale, buildsStale),
        macos: macStale,
      },
      macLoading:
        macRead.isFetching && macos === undefined && !neverLoaded(macRead),
      failedSystems: [
        // A first failure while completely offline gives no evidence of
        // setup support. Either settings response is enough, even with images off.
        ...(neverLoaded(macRead) &&
        (linuxRead.data?.setup !== undefined ||
          windowsRead.data?.setup !== undefined)
          ? (["macos"] as const)
          : []),
        // Only the two image reads depend on the setup switch.
        ...(on
          ? [
              ...(neverLoaded(linuxRead) ? (["linux"] as const) : []),
              ...(neverLoaded(windowsRead) ? (["windows"] as const) : []),
            ]
          : []),
      ],
      buildsFailed: neverLoaded(buildsRead),
      readAgain,
    },
    selectedOs,
    selectOs: (os) => {
      history.dropLink();
      setSelectedOs(os);
    },
    history,
    edits: {
      linux: typedInto(linuxEdit, history.dropLink),
      windows: typedInto(windowsEdit, history.dropLink),
      macos: typedInto(macEdit, history.dropLink),
    },
    unsaved,
    repositories,
  };
}

function setupTarget(
  environmentId: string | null,
  os: SandboxSetupOs,
): SandboxSetupTarget | null {
  return environmentId === null ? null : { environmentId, os };
}

/** With no answer to keep, a further read clears the error of the last one. */
function neverLoaded({
  data,
  isFetched,
}: Pick<UseQueryResult, "data" | "isFetched">): boolean {
  return data === undefined && isFetched;
}

/**
 * When the answer a read holds was given, once more than one read since has
 * failed. Null while the read shows nothing (`shown`).
 */
function useStaleSince(
  read: Pick<
    UseQueryResult,
    "data" | "dataUpdatedAt" | "errorUpdateCount" | "isError"
  >,
  shown: boolean,
): number | null {
  const { data, dataUpdatedAt, errorUpdateCount, isError } = read;
  const [failuresAtAnswer, setFailuresAtAnswer] = useState(errorUpdateCount);
  if (!isError && failuresAtAnswer !== errorUpdateCount)
    setFailuresAtAnswer(errorUpdateCount);
  const failures = isError ? errorUpdateCount - failuresAtAnswer : 0;
  return shown && data !== undefined && data !== null && failures > 1
    ? dataUpdatedAt
    : null;
}

function oldest(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return a ?? b;
  return Math.min(a, b);
}

/** `edit`, telling `onType` first of what the person types. */
function typedInto(
  edit: SandboxSetupScriptEdit,
  onType: () => void,
): SandboxSetupScriptEdit {
  return {
    ...edit,
    change: (script) => {
      onType();
      edit.change(script);
    },
  };
}

function repositoriesBlock(
  platforms: readonly PlatformSetupSettings[],
  unread: boolean,
  unsaved: boolean,
): SandboxSetupRepositoriesBlock | null {
  // A change names the approved version of every platform that has one.
  if (unread) return "unread";
  if (platforms.every(({ settings }) => settings.approved === null))
    return "no-script";
  // A change moves the approved version the draft was started from.
  return unsaved ? "draft" : null;
}

function useScriptEdit(
  environmentId: string | null,
  os: SandboxSetupOs,
  settings: ShownSettings,
): SandboxSetupScriptEdit {
  const { auth, userId } = useSandboxSetupIdentity();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<ScriptDraft | null>(null);
  const { holder, take } = useWriteSlot<"save">();
  const saving = holder !== null;

  const current = editableScript(environmentId, settings);
  // With no answer there is nothing to judge a draft by, so it waits for one.
  if (draft !== null && settings !== undefined && !draftHolds(draft, current))
    setDraft(null);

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
        if (isStaleSetupError(error)) return refresh();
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
      (isStaleSetupError(edit.error) ||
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
 * One system's settings as the tab shows them: undefined while no read has
 * answered, and null for an answer with no setup to show. A failed read keeps
 * the last answer.
 */
type ShownSettings = SandboxSetupSettings | null | undefined;

/**
 * A draft holds only while the shown answer still lets the person edit the
 * setup it began on. An answer of off, of no edit or of a new turn-on drops
 * it, so a later editable answer does not bring it back.
 */
function draftHolds(draft: ScriptDraft, current: ScriptDraft | null): boolean {
  return (
    current?.environmentId === draft.environmentId &&
    current.turnOnCount === draft.turnOnCount
  );
}

/** The approved script as an edit of it would begin, where one may begin. */
function editableScript(
  environmentId: string | null,
  settings: ShownSettings,
): ScriptDraft | null {
  if (environmentId === null || settings === null || settings === undefined)
    return null;
  const { approved, canEdit, setup } = settings;
  if (!canEdit || approved === null || approved.script === null) return null;
  return {
    environmentId,
    script: approved.script,
    baseVersionId: approved.versionId,
    turnOnCount: setup.turnOnCount,
  };
}
