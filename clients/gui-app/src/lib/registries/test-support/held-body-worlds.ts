import { vi } from "vitest";
import type * as Y from "yjs";
import type { ClaimedBody } from "@/lib/persist/held-body-journal";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type {
  BodyEdit,
  FirstServer,
  ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import type { RecordingBodyEditorHandoff } from "@/lib/registries/test-support/recording-body-editor-handoff";
import { nextFakeWebLocksClient } from "@/lib/persist/test-support/fake-web-locks";

/**
 * Worlds for the device-copy suites: one world is one app instance, started on
 * modules no other world has used, so it has its own registry, controller,
 * stores and journal. Dropping a world is leaving it alone: nothing of its
 * teardown runs.
 */
export const MINORS = { pool: 7, computer: 7 };
export const BASE = "published words";
export const FIRST_ACCOUNT = "account-first";
export const SECOND_ACCOUNT = "account-second";

let restoreWorld: (() => void) | null = null;

/** The cleanup of the world started last. */
export function restoreLastWorld(): void {
  restoreWorld?.();
  restoreWorld = null;
}

/** The one paragraph, with the words typed after "published words". */
export const line = (...words: readonly string[]): readonly string[] => [
  [BASE, ...words].join(" "),
];

export interface WorldOptions {
  readonly startsOnPool?: true;
  readonly staysOnComputer?: true;
  /** The servers serve other documents than those of the run before. */
  readonly afterRestart?: true;
  readonly name: string;
  readonly userId: string;
  readonly companionParagraphs?: readonly string[];
  readonly makeBody?: (
    artifactId: string,
    paragraphs: readonly string[],
    clientId: number,
  ) => Y.Doc;
  /** What the servers say they took in, by the document it was made in. */
  readonly sessionRecords?: ReadonlyMap<string, Y.Snapshot>;
  /** Gets the delivery of each answer about that, which is otherwise made at once. */
  readonly deliverSessionRecords?: (deliver: () => void) => void;
  readonly minors?: { readonly pool: number; readonly computer: number };
  readonly unreadRecords?: {
    readonly askAgain: boolean;
    readonly of: "all";
  };
  readonly typeOnceShown?: BodyEdit;
  /** What the mounted editor's hand-off answers to `drain`; true when absent. */
  readonly editorDrain?: () => boolean;
  /** Called with each mounted editor hand-off the window registers. */
  readonly onEditorHandoff?: (editor: RecordingBodyEditorHandoff) => void;
  /** The computer's body is not served until this settles: its first install waits. */
  readonly seedGate?: Promise<void>;
  /** Gets the first server before its document is served. */
  readonly beforeFirstDocument?: (server: FirstServer) => void;
  /** The rig reports the runtime workers' fatals. */
  readonly tapWorkerFatals?: true;
  /** Observes the real journal read promise for this task. */
  readonly observeHeldBodyTake?: (
    take: Promise<readonly ClaimedBody[]>,
  ) => void;
}

type RigModule =
  typeof import("@/lib/registries/test-support/epic-session-held-body-release-rig");
type RegistryModule = typeof import("@/lib/registries/epic-session-registry");
type BridgeModule = typeof import("@/providers/auth-lifecycle-bridge");
type AuthModule = typeof import("@/stores/auth/auth-store");

export interface World {
  readonly rig: ReleaseRig;
  readonly edits: RigModule["edits"];
  readonly occurrences: RigModule["occurrences"];
  readonly paragraphBodyDoc: RigModule["paragraphBodyDoc"];
  readonly makeBodyFromUpdate: RigModule["makeBodyFromUpdate"];
  /** Opens the task again in the same app instance. */
  readonly open: () => Promise<ReleaseRig>;
  readonly epicId: string;
  readonly artifactId: string;
  readonly companionArtifactId: string | null;
  readonly registry: RegistryModule;
  readonly peekSession: (epicId: string) => unknown;
  /** The session the registry holds for the task now. */
  readonly peekHandle: () => OpenEpicStoreHandle | null;
  /** The tab leaves the strip, as when a draft takes its place. */
  readonly closeTab: () => void;
  /** The task moved away from this team computer, and the window follows it. */
  readonly followMovedTask: (fromHostId: string) => void;
  /** The controller's Retry for the task, in this world. */
  readonly retryTask: () => void;
  /** The device copy has written, or deleted, all it was told to so far. */
  readonly journalSettles: () => Promise<void>;
  readonly bindAccount: (accountId: string | null) => void;
  readonly Bridge: BridgeModule["EpicSessionLifecycleBridge"];
  readonly authStore: AuthModule["useAuthStore"];
}

/** Loads what a world is started on, and starts none. */
export async function loadWorldModules(): Promise<void> {
  await import("@/lib/registries/test-support/epic-session-held-body-release-rig");
  await import("@/providers/auth-lifecycle-bridge");
}

/** One app instance, started on modules no other world has used. */
export async function startWorld(options: WorldOptions): Promise<World> {
  nextFakeWebLocksClient();
  vi.resetModules();
  const rigModule =
    await import("@/lib/registries/test-support/epic-session-held-body-release-rig");
  const registryModule = await import("@/lib/registries/epic-session-registry");
  const bridgeModule = await import("@/providers/auth-lifecycle-bridge");
  const authModule = await import("@/stores/auth/auth-store");
  const tabsModule =
    await import("@/lib/registries/test-support/epic-session-controller-test-support");
  const controllerModule =
    await import("@/lib/registries/epic-session-controller");
  const preferencesModule = await import("@/lib/persist/preference-storage");
  const journalModule = await import("@/lib/persist/held-body-journal");
  if (options.observeHeldBodyTake !== undefined) {
    const observeHeldBodyTake = options.observeHeldBodyTake;
    const take = journalModule.heldBodyJournal.take.bind(
      journalModule.heldBodyJournal,
    );
    journalModule.heldBodyJournal.take = (account, epic) => {
      const pending = take(account, epic);
      if (account === options.userId && epic === `epic-${options.name}`)
        observeHeldBodyTake(pending);
      return pending;
    };
  }
  restoreWorld = rigModule.prepareHeldBodyReleaseWorld();
  const open = () =>
    rigModule.openReleaseRig({
      name: options.name,
      paragraphs: line(),
      ...(options.companionParagraphs === undefined
        ? {}
        : { companionParagraphs: options.companionParagraphs }),
      minors: options.minors ?? MINORS,
      staysOnComputer: options.staysOnComputer === true,
      ...(options.unreadRecords === undefined
        ? {}
        : { unreadRecords: options.unreadRecords }),
      ...(options.startsOnPool === true ? { startsOnPool: true } : {}),
      ...(options.afterRestart === true ? { afterRestart: true } : {}),
      userId: options.userId,
      ...(options.makeBody === undefined ? {} : { makeBody: options.makeBody }),
      ...(options.sessionRecords === undefined
        ? {}
        : { sessionRecords: options.sessionRecords }),
      ...(options.deliverSessionRecords === undefined
        ? {}
        : { deliverSessionRecords: options.deliverSessionRecords }),
      ...(options.typeOnceShown === undefined
        ? {}
        : { typeOnceShown: options.typeOnceShown }),
      ...(options.editorDrain === undefined
        ? {}
        : { editorDrain: options.editorDrain }),
      ...(options.onEditorHandoff === undefined
        ? {}
        : { onEditorHandoff: options.onEditorHandoff }),
      ...(options.seedGate === undefined ? {} : { seedGate: options.seedGate }),
      ...(options.beforeFirstDocument === undefined
        ? {}
        : { beforeFirstDocument: options.beforeFirstDocument }),
      ...(options.tapWorkerFatals === undefined
        ? {}
        : { tapWorkerFatals: options.tapWorkerFatals }),
    });
  const rig = await open();
  return {
    rig,
    edits: rigModule.edits,
    occurrences: rigModule.occurrences,
    paragraphBodyDoc: rigModule.paragraphBodyDoc,
    makeBodyFromUpdate: rigModule.makeBodyFromUpdate,
    open,
    epicId: `epic-${options.name}`,
    artifactId: `spec-${options.name}`,
    companionArtifactId: rig.companionArtifactId,
    registry: registryModule,
    peekHandle: () =>
      registryModule
        .__getOpenEpicRegistryForTests()
        .peek(`epic-${options.name}`),
    peekSession: (epicId) =>
      registryModule.__getOpenEpicRegistryForTests().peek(epicId),
    followMovedTask: (fromHostId) => {
      tabsModule.setTestEffectiveHost(fromHostId, true);
      controllerModule
        .getEpicSessionController()
        .followMovedTask(`epic-${options.name}`, fromHostId);
    },
    retryTask: () =>
      controllerModule.getEpicSessionController().retry(`epic-${options.name}`),
    journalSettles: () => journalModule.heldBodyJournal.flush(),
    closeTab: () => tabsModule.closeTestEpicTab(`tab-${options.name}`),
    bindAccount: (accountId) =>
      preferencesModule.bindAccountPreferences(
        accountId === null ? null : { accountId, legacyEmail: null },
      ),
    Bridge: bridgeModule.EpicSessionLifecycleBridge,
    authStore: authModule.useAuthStore,
  };
}

/** Every write any server lane of the world received. */
export function writesToServers(rig: ReleaseRig): number {
  return rig.transportSpy.sessions.reduce(
    (total, session) =>
      total +
      session.bodyLanes.reduce((sum, lane) => sum + lane.updates.length, 0),
    0,
  );
}
