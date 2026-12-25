import { useMemo } from "react";
import {
  SandboxSetupAccountError,
  actOnSandboxSetupVersion,
  changeSandboxSetupRepositories,
  declineSandboxSetup,
  editSandboxSetupScript,
  isStaleSetupError,
  readSandboxSetupDecline,
  readSandboxSetupSettings,
  readSandboxSetupVersion,
  sandboxSetupRepositoryKey,
  type SandboxSetupApprovedVersion,
  type SandboxSetupOs,
  type SandboxSetupProposalRead,
  type SandboxSetupRepository,
  type SandboxSetupSettings,
  type SandboxSetupVersionDecision,
} from "@/components/sandbox-setup/sandbox-setup-account";
import {
  platformSetupSettings,
  type PlatformSetupSettings,
} from "@/components/sandbox-setup/sandbox-setup-platforms";
import { fetchEnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";
import {
  createSandboxSetupBuildCalls,
  type SandboxSetupApproval,
  type SandboxSetupBuild,
  type SandboxSetupBuildCalls,
  type SandboxSetupBuildLogPage,
  type SandboxSetupServerResult,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import type { AccountReads } from "../../../accountReads";
import { Cell, Held, useCell, useHeld } from "../../cell";
import type { SandboxService } from "../service";

const POLL_MS = 5_000;
const SLOW_MS = 60_000;

export const SYSTEMS: readonly SandboxSetupOs[] = ["linux", "windows"];

/** A null value is this service's answer that it has no setup. */
export interface Answer<T> {
  readonly value: T | null;
}

/** Whether one repository's setup is still offered, or was declined. */
export interface SetupOffer {
  /** The answer is about this turn-on only. */
  readonly setup: SandboxSetupSettings["setup"];
  readonly declined: boolean;
}

export interface ScriptDraft {
  readonly environmentId: string;
  readonly script: string;
  /** The approved version the edit started from, and the one it replaces. */
  readonly baseVersionId: string;
  readonly turnOnCount: number;
}

export interface ScriptState {
  /** Null while the approved script is shown. */
  readonly draft: ScriptDraft | null;
  readonly saving: boolean;
  /** Why the last save of this draft failed. */
  readonly error: unknown;
}

export interface RepositoryState {
  /** The repository being written, until the settings read have the change. */
  readonly pending: {
    readonly key: string;
    readonly approvals: readonly SandboxSetupApprovedVersion[] | null;
  } | null;
  readonly failure: "save" | "addAgain" | "removeAgain" | null;
}

export interface ImageState {
  readonly rebuilding: SandboxSetupOs | null;
  readonly rebuildFailed: boolean;
  readonly cancelling: SandboxSetupOs | null;
  readonly cancelFailed: boolean;
  /** The build whose image is being gone back to. */
  readonly using: string | null;
  readonly useFailed: boolean;
}

/** The last decision pressed on one version. */
export interface Press {
  readonly action: SandboxSetupVersionDecision["action"];
  /** Which Send of the version it was about. */
  readonly sentAt: string | undefined;
  readonly running: boolean;
  /** The service said what became of the version, or that it must wait. */
  readonly answered: boolean;
  /** The service's own code for why nothing changed. */
  readonly refusal: string | null;
  readonly failed: boolean;
}

const NO_SCRIPT: ScriptState = { draft: null, saving: false, error: null };
const NO_SCRIPTS = { linux: NO_SCRIPT, windows: NO_SCRIPT };

/**
 * Reads again every few seconds while `wait` asks for it. A failure waits
 * longer each time it repeats, and a service without setup is not asked again.
 */
function polled<T>(
  load: () => Promise<T | null>,
  wait: (value: T) => number | null,
): Cell<Answer<T>> {
  let failures = 0;
  return new Cell<Answer<T>>(
    async () => {
      try {
        const value = await load();
        failures = 0;
        return { value };
      } catch (error) {
        failures += 1;
        throw error;
      }
    },
    (answer) => {
      const value = answer?.value;
      if (value === null) return null;
      if (failures > 0) return Math.min(POLL_MS * 2 ** (failures - 1), SLOW_MS);
      return value === undefined ? POLL_MS : wait(value);
    },
  );
}

const stores = new WeakMap<SandboxService, Map<string, SetupStore>>();

/** Null while signed out, where there is no setup to read. */
export function setupStoreOf(
  service: SandboxService,
  environmentId: string,
): SetupStore | null {
  const { account } = service;
  if (account === null) return null;
  const ofService = stores.get(service) ?? new Map<string, SetupStore>();
  stores.set(service, ofService);
  const held = ofService.get(environmentId);
  if (held !== undefined) return held;
  const store = new SetupStore(service, account, environmentId);
  ofService.set(environmentId, store);
  return store;
}

/**
 * One environment's setup: what the pages about it read, the script edits not
 * saved yet, and the writes under way. Pages and sheets opened from the Setup
 * tab share it.
 */
export class SetupStore {
  readonly settings: Readonly<
    Record<SandboxSetupOs, Cell<Answer<SandboxSetupSettings>>>
  >;
  readonly builds: Cell<Answer<readonly SandboxSetupBuild[]>>;
  readonly scripts = new Held<Readonly<Record<SandboxSetupOs, ScriptState>>>(
    NO_SCRIPTS,
  );
  readonly repositories = new Held<RepositoryState>({
    pending: null,
    failure: null,
  });
  readonly images = new Held<ImageState>({
    rebuilding: null,
    rebuildFailed: false,
    cancelling: null,
    cancelFailed: false,
    using: null,
    useFailed: false,
  });
  /** By version id. */
  readonly presses = new Held<ReadonlyMap<string, Press>>(new Map());
  private readonly versions = new Map<
    string,
    Cell<Answer<SandboxSetupProposalRead>>
  >();
  /** One per system, repository and turn-on. */
  private readonly offers = new Map<
    string,
    {
      readonly repositoryKey: string;
      readonly turnOnCount: number;
      readonly cell: Cell<Answer<SetupOffer>>;
    }
  >();
  private readonly calls: SandboxSetupBuildCalls;

  constructor(
    readonly service: SandboxService,
    readonly account: AccountReads,
    readonly environmentId: string,
  ) {
    const { baseUrl, proxyToken } = account.server;
    this.calls = createSandboxSetupBuildCalls(
      baseUrl,
      proxyToken,
      fetchEnvironmentTransport,
    );
    const settingsOf = (os: SandboxSetupOs) => {
      const cell = polled(
        () => readSandboxSetupSettings(account.cloud, { environmentId, os }),
        ({ setup }) => (setup.enabled ? POLL_MS : SLOW_MS),
      );
      cell.peek(() => {
        this.dropDraft(os);
        this.settle();
      });
      return cell;
    };
    this.settings = {
      linux: settingsOf("linux"),
      windows: settingsOf("windows"),
    };
    this.builds = polled<readonly SandboxSetupBuild[]>(
      async () => {
        const result = await this.send((bearer) =>
          this.calls.listSandboxSetupBuilds(bearer, environmentId),
        );
        if (result.kind === "route-missing") return null;
        if (result.kind !== "ok")
          throw new Error("Could not load setup builds.");
        return result.value.builds;
      },
      () => POLL_MS,
    );
  }

  version(versionId: string): Cell<Answer<SandboxSetupProposalRead>> {
    const held = this.versions.get(versionId);
    if (held !== undefined) return held;
    const cell = polled(
      () =>
        readSandboxSetupVersion(
          this.account.cloud,
          this.environmentId,
          versionId,
        ),
      ({ setup, version }) => {
        if (!setup.enabled) return SLOW_MS;
        return version.state === "ready" || version.state === "sent"
          ? POLL_MS
          : null;
      },
    );
    this.versions.set(versionId, cell);
    return cell;
  }

  /** Whether to offer setting up `repository` while setup is on as it is now. */
  offer(
    os: SandboxSetupOs,
    repository: SandboxSetupRepository,
    turnOnCount: number,
  ): Cell<Answer<SetupOffer>> {
    const repositoryKey = sandboxSetupRepositoryKey(repository);
    const key = JSON.stringify([os, repositoryKey, turnOnCount]);
    const held = this.offers.get(key);
    if (held !== undefined) return held.cell;
    const cell = polled<SetupOffer>(
      () =>
        readSandboxSetupDecline(
          this.account.cloud,
          this.environmentId,
          repository,
        ),
      () => null,
    );
    this.offers.set(key, { repositoryKey, turnOnCount, cell });
    return cell;
  }

  /** Stops offering `repository`. Answers whether that was taken. */
  readonly decline = async (
    repository: SandboxSetupRepository,
    turnOnCount: number,
  ): Promise<boolean> => {
    let answer: SetupOffer;
    try {
      answer = await declineSandboxSetup(
        this.account.cloud,
        this.environmentId,
        repository,
        turnOnCount,
      );
    } catch {
      return false;
    }
    const declined = sandboxSetupRepositoryKey(repository);
    for (const offer of this.offers.values())
      if (offer.repositoryKey === declined && offer.turnOnCount === turnOnCount)
        offer.cell.set(() => ({ value: answer }));
    await this.reread();
    return true;
  };

  /** The last settings that said setup is on, or null. */
  on(os: SandboxSetupOs): SandboxSetupSettings | null {
    const value = this.settings[os].getSnapshot().data?.value ?? null;
    return value?.setup.enabled === true ? value : null;
  }

  readonly reread = async (): Promise<void> => {
    await Promise.all([
      ...SYSTEMS.map((os) => this.settings[os].reread()),
      ...[...this.offers.values()].map(({ cell }) => cell.reread()),
    ]);
    if (SYSTEMS.some((os) => this.on(os) !== null)) await this.builds.reread();
  };

  readonly change = (os: SandboxSetupOs, script: string) => {
    const { draft, saving, error } = this.scripts.get()[os];
    const current = editable(this.environmentId, this.on(os));
    if (current === null || saving) return;
    const base = draft ?? current;
    const same =
      script === current.script && base.baseVersionId === current.baseVersionId;
    this.noteScript(os, {
      draft: same ? null : { ...base, script },
      // The last draft's failure is not this one's.
      error: draft === null ? null : error,
    });
  };

  /** Drops the edit and shows the setup as it is now. */
  readonly discard = (os: SandboxSetupOs) => {
    this.noteScript(os, { draft: null, error: null });
    void this.reread();
  };

  readonly saveScript = async (
    os: SandboxSetupOs,
    needsSecrets: boolean,
  ): Promise<boolean> => {
    const { draft, saving } = this.scripts.get()[os];
    if (draft === null || saving) return false;
    this.noteScript(os, { saving: true, error: null });
    try {
      await editSandboxSetupScript(this.account.cloud, {
        ...draft,
        os,
        needsSecrets,
      });
      await this.reread();
      this.noteScript(os, NO_SCRIPT);
      return true;
    } catch (error) {
      if (isStaleSetupError(error)) await this.reread();
      this.noteScript(os, { saving: false, error });
      return false;
    }
  };

  /**
   * One change at a time: each moves the approved version of every system it
   * reaches, which the next one has to name.
   */
  readonly changeRepository = async (
    kind: "add" | "remove",
    repository: SandboxSetupRepository,
  ): Promise<boolean> => {
    if (this.repositories.get().pending !== null) return false;
    const answers = SYSTEMS.flatMap((os) => {
      const settings = this.on(os);
      return settings === null ? [] : [{ os, settings }];
    });
    if (answers.length === 0) return false;
    const key = sandboxSetupRepositoryKey(repository);
    this.repositories.set({ pending: { key, approvals: null }, failure: null });
    try {
      const { approvals } = await changeSandboxSetupRepositories(
        this.account.cloud,
        {
          environmentId: this.environmentId,
          turnOnCount: answers[0].settings.setup.turnOnCount,
          bases: answers.flatMap(({ os, settings }) =>
            settings.approved === null
              ? []
              : [{ os, baseVersionId: settings.approved.versionId }],
          ),
          add: kind === "add" ? [repository] : [],
          remove: kind === "remove" ? [repository] : [],
        },
      );
      this.repositories.set({ pending: { key, approvals }, failure: null });
      await this.reread();
      return true;
    } catch (error) {
      const stale = isStaleSetupError(error);
      if (stale) await this.reread();
      const again = kind === "add" ? "addAgain" : "removeAgain";
      this.repositories.set({ pending: null, failure: stale ? again : "save" });
      return false;
    }
  };

  readonly forgetRepositoryFailure = () => {
    const { pending } = this.repositories.get();
    this.repositories.set({ pending, failure: null });
  };

  /** Runs the approved script again and makes a new image. False: it failed. */
  readonly rebuild = async (os: SandboxSetupOs): Promise<boolean> => {
    const approval = this.approval(os);
    if (approval === null || this.images.get().rebuilding !== null) return true;
    this.noteImage({ rebuilding: os, rebuildFailed: false });
    const done = await this.write((bearer) =>
      this.calls.rebuildSandboxSetup(bearer, this.environmentId, approval),
    );
    this.noteImage({ rebuilding: null, rebuildFailed: !done });
    return done;
  };

  /** Ends the build of the approved script. False: it failed. */
  readonly cancelBuild = async (os: SandboxSetupOs): Promise<boolean> => {
    const approval = this.approval(os);
    if (approval === null || this.images.get().cancelling !== null) return true;
    this.noteImage({ cancelling: os, cancelFailed: false });
    const done = await this.write(async (bearer) => {
      const result = await this.calls.cancelSandboxSetupBuild(
        bearer,
        this.environmentId,
        approval,
      );
      // The build had ended, or another setup was saved: reading shows which.
      return result.kind === "refused" && result.status === 409
        ? { kind: "ok", value: null }
        : result;
    });
    this.noteImage({ cancelling: null, cancelFailed: !done });
    return done;
  };

  /** Goes back to the image of an older build. False: it failed. */
  readonly startFrom = async (
    buildId: string,
    turnOnCount: number,
  ): Promise<boolean> => {
    if (this.images.get().using !== null) return true;
    this.noteImage({ using: buildId, useFailed: false });
    const done = await this.write((bearer) =>
      this.calls.useSandboxSetupBuild(
        bearer,
        this.environmentId,
        buildId,
        turnOnCount,
      ),
    );
    this.noteImage({ using: null, useFailed: !done });
    return done;
  };

  /** One page of a build's log, the newest where `before` is null. */
  readonly readLog = async (
    buildId: string,
    before: string | null,
  ): Promise<SandboxSetupBuildLogPage> => {
    const result = await this.send((bearer) =>
      this.calls.readSandboxSetupBuildLog(
        bearer,
        this.environmentId,
        buildId,
        before,
      ),
    );
    if (result.kind !== "ok") throw new Error("Could not load setup.");
    return result.value;
  };

  /** Answers whether the decision was taken. */
  readonly decide = async (
    decision: SandboxSetupVersionDecision,
    sentAt: string | undefined,
  ): Promise<boolean> => {
    const { action, versionId } = decision;
    if (this.presses.get().get(versionId)?.running === true) return false;
    const note = (now: Omit<Press, "action" | "sentAt">) =>
      this.presses.set(
        new Map(this.presses.get()).set(versionId, { action, sentAt, ...now }),
      );
    note({ running: true, answered: false, refusal: null, failed: false });
    const cell = this.version(versionId);
    try {
      const moved = await actOnSandboxSetupVersion(
        this.account.cloud,
        this.environmentId,
        decision,
      );
      const read = cell.getSnapshot().data?.value ?? null;
      if (moved !== null && read !== null)
        cell.set(() => ({ value: { setup: read.setup, version: moved } }));
      note({ running: false, answered: true, refusal: null, failed: false });
      return moved === null;
    } catch (error) {
      const code =
        error instanceof SandboxSetupAccountError && error.status < 500
          ? error.code
          : null;
      const answered = code === "setup_waiting" || code === "setup_out_of_date";
      note({ running: false, answered, refusal: code, failed: !answered });
      return false;
    } finally {
      void this.reread();
      if (cell.getSnapshot().data !== null) void cell.reread();
    }
  };

  private approval(os: SandboxSetupOs): SandboxSetupApproval | null {
    const settings = this.on(os);
    return settings === null || settings.approved === null
      ? null
      : {
          os,
          approvalNumber: settings.approved.approvalNumber,
          turnOnCount: settings.setup.turnOnCount,
        };
  }

  private async send<T>(
    call: (bearer: string) => Promise<SandboxSetupServerResult<T>>,
  ): Promise<SandboxSetupServerResult<T>> {
    // A build that cannot reach the service rejects here with its own words.
    await this.account.server.proxyToken();
    const bearer = this.account.bearer();
    if (bearer === null) throw new Error("Sign in again to try that.");
    return call(bearer);
  }

  private async write(
    call: (bearer: string) => Promise<SandboxSetupServerResult<unknown>>,
  ): Promise<boolean> {
    try {
      if ((await this.send(call)).kind !== "ok") return false;
    } catch {
      return false;
    }
    await this.reread();
    return true;
  }

  private noteScript(os: SandboxSetupOs, change: Partial<ScriptState>) {
    const held = this.scripts.get();
    this.scripts.set({ ...held, [os]: { ...held[os], ...change } });
  }

  private noteImage(change: Partial<ImageState>) {
    this.images.set({ ...this.images.get(), ...change });
  }

  /**
   * An answer of off, of no edit or of a new turn-on drops the edit, so a later
   * editable answer does not bring it back.
   */
  private dropDraft(os: SandboxSetupOs) {
    const { draft } = this.scripts.get()[os];
    if (draft === null || this.settings[os].getSnapshot().data === null) return;
    const current = editable(this.environmentId, this.on(os));
    if (current?.turnOnCount !== draft.turnOnCount)
      this.noteScript(os, { draft: null });
  }

  /** Ends a repository change once every system's settings have it. */
  private settle() {
    const { pending, failure } = this.repositories.get();
    if (pending === null || pending.approvals === null) return;
    if (pending.approvals.every((approval) => this.shows(approval)))
      this.repositories.set({ pending: null, failure });
  }

  private shows(approval: SandboxSetupApprovedVersion): boolean {
    if (this.settings[approval.os].getSnapshot().data === null) return false;
    const settings = this.on(approval.os);
    if (settings === null) return true;
    const { approved, setup } = settings;
    return (
      setup.turnOnCount > approval.turnOnCount ||
      (setup.turnOnCount === approval.turnOnCount &&
        approved !== null &&
        approved.approvalNumber >= approval.approvalNumber)
    );
  }
}

/** The approved script as an edit of it would begin, where one may begin. */
export function editable(
  environmentId: string,
  settings: SandboxSetupSettings | null,
): ScriptDraft | null {
  if (settings === null) return null;
  const { approved, canEdit, setup } = settings;
  if (!canEdit || approved === null || approved.script === null) return null;
  return {
    environmentId,
    script: approved.script,
    baseVersionId: approved.versionId,
    turnOnCount: setup.turnOnCount,
  };
}

export interface SetupView {
  readonly platforms: readonly PlatformSetupSettings[];
  /** Some system's settings have not answered yet. */
  readonly unread: boolean;
  /** The newest read of what is shown failed. `platforms` stay as they were. */
  readonly failed: {
    readonly error: unknown;
    readonly retrying: boolean;
  } | null;
}

export function useSetup(store: SetupStore): SetupView {
  const { environmentId } = store;
  const linux = useCell(store.settings.linux);
  const windows = useCell(store.settings.windows);
  const on = [linux, windows].some(
    ({ data }) => data?.value?.setup.enabled === true,
  );
  const builds = useCell(on ? store.builds : null);
  const platforms = useMemo(() => {
    const listed = builds.data?.value ?? null;
    if (listed === null) return [];
    const answers = [
      { os: "linux", settings: linux.data?.value },
      { os: "windows", settings: windows.data?.value },
    ] as const;
    return answers.flatMap(({ os, settings }) =>
      settings?.setup.enabled === true
        ? platformSetupSettings({
            target: { environmentId, os },
            settings,
            builds: listed,
          })
        : [],
    );
  }, [environmentId, linux.data, windows.data, builds.data]);
  const failing = [
    ...[linux, windows].filter(
      ({ data }) => data === null || data.value?.setup.enabled === true,
    ),
    ...(on ? [builds] : []),
  ].filter(({ failed }) => failed);
  return {
    platforms,
    unread:
      linux.data === null ||
      windows.data === null ||
      (on && builds.data === null),
    failed:
      failing.length === 0
        ? null
        : {
            error: failing[0].error,
            retrying: failing.some(({ loading }) => loading),
          },
  };
}

const NO_EDITS = new Held(NO_SCRIPTS);

/** Whether some system's script has text that is not saved. */
export function useUnsaved(store: SetupStore | null): boolean {
  const { linux, windows } = useHeld(store?.scripts ?? NO_EDITS);
  return linux.draft !== null || windows.draft !== null;
}
