/**
 * The story the held-body release tests tell: a window shows a task on the
 * server pool, types words there, and the task returns to the person's
 * computer. Only the servers' frames are scripted (the pool's, then the
 * computer's); the registry, controller, stores and runtime workers are real.
 *
 * The window is "w2". It never saw the other window's word `vn2a`, which sits
 * at the end of the same paragraph on the pool. Its own word `vn2b` reached the
 * pool and was answered, and then the pool went away. The computer's copy
 * holds `a`, and `b` reaches it later as the pool's saved revision.
 */
import { act, waitFor } from "@testing-library/react";
import { z } from "zod";
import { expect, onTestFinished } from "vitest";
import * as Y from "yjs";
import {
  artifactSubscribeServerFrameSchemaV15,
  artifactSubscribeServerFrameSchemaV18,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import type { ArtifactSeedCoverage } from "@traycer/protocol/host/epic/artifact-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  decodeBase64,
  encodeBase64,
  encodeDocStateVectorBase64,
} from "@/stores/epics/open-epic/runtime/dirty-watermark";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { observeArtifactBodyEditorMount } from "@/lib/registries/epic-session-body-carry";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  registerRecordingBodyEditorHandoff,
  type RecordingBodyEditorHandoff,
} from "@/lib/registries/test-support/recording-body-editor-handoff";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { tapRuntimeWorkerFatals } from "@/lib/registries/test-support/runtime-worker-fatal-tap";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import {
  fakeDurableStreamTransports,
  resetFakeDurableStreamTransports,
} from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  type TestEpicSessionEnvironment,
  openTestEpicTab,
  setTestEffectiveHost,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertPoolTaskLanes,
  assertTestFixture,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  poolStatusLaneSnapshot,
  type CapturedPoolBodyLane,
  type CapturedPoolTaskSession,
  type PoolTaskTransportSpy,
} from "@/lib/registries/test-support/epic-session-pool-test-support";

/** The paragraphs of a server's copy of the document. */
export function paragraphBodyDoc(
  artifactId: string,
  texts: readonly string[],
  clientId: number,
): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  doc.getXmlFragment(artifactBodyFragmentName(artifactId)).insert(
    0,
    texts.map((text) => paragraphElement(text)),
  );
  return doc;
}

function paragraphElement(text: string): Y.XmlElement {
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  return paragraph;
}

function textWithin(element: Y.XmlFragment): string {
  const parts: string[] = [];
  for (let index = 0; index < element.length; index += 1) {
    const child: unknown = element.get(index);
    if (child instanceof Y.XmlText) parts.push(contentOf(child));
    else if (child instanceof Y.XmlElement) parts.push(textWithin(child));
  }
  return parts.join("|");
}

function contentOf(text: Y.XmlText): string {
  const content: unknown = text.toJSON();
  if (typeof content !== "string")
    throw new Error("expected paragraph text content");
  return content;
}

export function paragraphTexts(fragment: Y.XmlFragment): string[] {
  const paragraphs: string[] = [];
  for (let index = 0; index < fragment.length; index += 1) {
    const paragraph: unknown = fragment.get(index);
    if (!(paragraph instanceof Y.XmlElement)) {
      throw new Error("expected a body paragraph");
    }
    const text: unknown = paragraph.get(0);
    // A block that is not a paragraph reads as the text of all it holds.
    paragraphs.push(
      text instanceof Y.XmlText ? contentOf(text) : textWithin(paragraph),
    );
  }
  return paragraphs;
}

function paragraphTextAt(fragment: Y.XmlFragment, index: number): Y.XmlText {
  const paragraph = fragment.get(index);
  if (!(paragraph instanceof Y.XmlElement)) {
    throw new Error(`expected paragraph ${String(index)}`);
  }
  const text = paragraph.get(0);
  if (!(text instanceof Y.XmlText)) {
    throw new Error(`expected text in paragraph ${String(index)}`);
  }
  return text;
}

/** A change to the body, made where the words it names are found. */
export type BodyEdit = (fragment: Y.XmlFragment) => void;

function locate(text: Y.XmlText, word: string): number {
  const at = contentOf(text).indexOf(word);
  if (at < 0) throw new Error(`expected "${word}" in the paragraph`);
  return at;
}

/** Every edit names the paragraph it changes, counting from 0. */
export const edits = {
  applyUpdate:
    (update: Uint8Array): BodyEdit =>
    (fragment) => {
      assertTestFixture(fragment.doc, "expected an integrated body");
      Y.applyUpdate(fragment.doc, update);
    },
  /** A word at the end of the line. */
  append:
    (paragraph: number, word: string): BodyEdit =>
    (fragment) => {
      const text = paragraphTextAt(fragment, paragraph);
      text.insert(text.length, ` ${word}`);
    },
  suffix:
    (paragraph: number, suffix: string): BodyEdit =>
    (fragment) => {
      const text = paragraphTextAt(fragment, paragraph);
      text.insert(text.length, suffix);
    },
  /** A word right after `anchor`, in the middle of the line. */
  after:
    (paragraph: number, anchor: string, word: string): BodyEdit =>
    (fragment) => {
      const text = paragraphTextAt(fragment, paragraph);
      text.insert(locate(text, anchor) + anchor.length, ` ${word}`);
    },
  /** A word removed, with the space before it. */
  remove:
    (paragraph: number, word: string): BodyEdit =>
    (fragment) => {
      const text = paragraphTextAt(fragment, paragraph);
      text.delete(locate(text, word) - 1, word.length + 1);
    },
  /** A word typed over. */
  replace:
    (paragraph: number, from: string, to: string): BodyEdit =>
    (fragment) => {
      const text = paragraphTextAt(fragment, paragraph);
      const at = locate(text, from);
      text.delete(at, from.length);
      text.insert(at, to);
    },
  /** A whole paragraph deleted. */
  removeParagraph:
    (paragraph: number): BodyEdit =>
    (fragment) =>
      fragment.delete(paragraph, 1),
  /** A new paragraph, so that it is paragraph `paragraph` afterwards. */
  insertParagraph:
    (paragraph: number, text: string): BodyEdit =>
    (fragment) =>
      fragment.insert(paragraph, [paragraphElement(text)]),
} as const;

/** What `readBodyDelivery` answers for one document. */
export interface BodyDeliveryReading {
  readonly inFlight: boolean;
  readonly owed: boolean;
  readonly confirmed: {
    readonly publishedSeq: number | null;
    readonly revision: number;
  } | null;
}

const bodyDeliverySchema = z.object({
  inFlight: z.boolean(),
  owed: z.boolean(),
  confirmed: z
    .object({
      publishedSeq: z.number().nullable(),
      revision: z.number(),
    })
    .nullable(),
});

/** A method of the session handle that the base does not have, called by name. */
function callHandle(
  handle: OpenEpicStoreHandle,
  method: string,
  args: readonly unknown[],
): unknown {
  const member: unknown = Reflect.get(handle, method);
  if (typeof member !== "function") {
    throw new Error(`expected the session handle to offer ${method}`);
  }
  const answer: unknown = Reflect.apply(member, handle, args);
  return answer;
}

/** The same structured check the n2 rig makes: a state the person could see. */
export interface ReleaseRigSnapshot {
  /** What the window shows. */
  readonly shown: readonly string[] | null;
  /** What the computer holds. */
  readonly computer: readonly string[];
  /** What the pool holds. */
  readonly pool: readonly string[];
  /** The host of the body the window keeps showing in place of the new copy. */
  readonly held: string | null;
  /** The pill: the window owes something. */
  readonly unsynced: boolean;
  readonly poolWrites: number;
  readonly computerWrites: number;
  /** The body writer's suspend/resume calls, as `<host>:<suspended>`. */
  readonly suspensions: readonly string[];
  /** Handles kept alive for the document beside the current one. */
  readonly retained: number;
  readonly carrySources: number;
}

type ReleaseBodyFactory = (
  artifactId: string,
  paragraphs: readonly string[],
  clientId: number,
) => Y.Doc;

export function makeBodyFromUpdate(update: Uint8Array): ReleaseBodyFactory {
  return (_artifactId, _paragraphs, clientId) => {
    const doc = new Y.Doc();
    doc.clientID = clientId;
    Y.applyUpdate(doc, update);
    return doc;
  };
}

function unavailableFrame(lane: CapturedPoolBodyLane, terminal: boolean) {
  const frame = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "unavailable",
    hasBinaryPayload: false,
    authorityEpoch: lane.authorityEpoch,
    artifactId: lane.artifactId,
    code: "bodyUnavailable",
    reason: terminal ? "synthetic terminal refusal" : "synthetic retry",
    terminal,
  });
  if (frame.kind !== "unavailable")
    throw new Error("expected unavailable frame");
  return frame;
}

export function refuseBodyLane(lane: CapturedPoolBodyLane): void {
  const frame = unavailableFrame(lane, true);
  act(() => lane.callbacks.onUnavailable(frame));
}

/**
 * The first server of a world, before the rig serves its document. Everything
 * it sends goes out on the document stream the app has open at that moment.
 */
export interface FirstServer {
  /** Serves the document. */
  readonly serve: () => Promise<void>;
  /** States that the document cannot be served for now. The stream stays. */
  readonly withdraw: () => Promise<void>;
  /**
   * From the app's next request for the document on, its messages to its
   * worker stay on their way, in order, until the returned release.
   */
  readonly holdRequests: () => () => Promise<void>;
  /** States that this server no longer has access to the task. */
  readonly revokeAccess: () => Promise<void>;
  /** States that it has access again. The document is not served by this. */
  readonly restoreAccess: () => Promise<void>;
}

export interface SeedOptions {
  readonly makeBody?: ReleaseBodyFactory;
  readonly beforeSeed?: (context: {
    readonly lane: CapturedPoolBodyLane;
    readonly guid: string;
  }) => Promise<{ readonly lane: CapturedPoolBodyLane; readonly guid: string }>;
  readonly afterSeedBeforeReact?: (handle: OpenEpicStoreHandle) => void;
  /** The paragraphs of the computer's copy. */
  readonly paragraphs: readonly string[];
  readonly companionParagraphs?: readonly string[];
  readonly position?: number;
  /** The computer's seed states that it holds the pool's document up to now. */
  readonly receipt?: "pool-document";
  readonly readOnly?: true;
  /** Typed in the window after the computer's handle is installed, before its seed arrives. */
  readonly typedBeforeSeed?: BodyEdit;
}

interface SavedSourceSeed {
  readonly position: number;
  readonly update: Uint8Array;
  readonly receipt: ArtifactSeedCoverage;
}

export interface ReleaseRig {
  readonly transportSpy: PoolTaskTransportSpy;
  readonly artifactId: string;
  readonly companionArtifactId: string | null;
  /** Change the effective host through the selection-authority fixture. */
  readonly retargetTo: (hostId: string) => CapturedPoolTaskSession;
  readonly stageSecondPool: () => Promise<() => void>;
  readonly seedStagedSecondPool: (
    paragraphs: readonly string[],
    position: number | undefined,
  ) => Promise<void>;
  readonly holdSourceCapture: (observed: () => void) => () => void;
  readonly publishSourcePosition: (position: number) => Promise<void>;
  readonly saveSourceSeed: (position: number) => SavedSourceSeed;
  readonly openPoolFromComputer: (seed: SavedSourceSeed) => Promise<{
    deliverSeed: () => Promise<void>;
    readerUpdates: (edit: BodyEdit, position: number) => Promise<void>;
    writes: () => number;
    saved: () => readonly string[];
    acknowledgeWrites: () => Promise<void>;
  }>;
  /** The window's edit, made in the editor the tile shows. */
  readonly type: (edit: BodyEdit) => Promise<void>;
  readonly typeCompanion: (edit: BodyEdit) => Promise<void>;
  readonly releaseCompanionLease: () => void;
  readonly acquireCompanionLease: () => void;
  /** The same edit, with the worker not yet told: typed and not sent. */
  readonly typeWithoutSending: (edit: BodyEdit) => void;
  /** Set the mounted editor's Yjs identity before its next local edit. */
  readonly setEditorClientId: (clientId: number) => void;
  /** The worker is told, and sends. */
  readonly send: () => Promise<void>;
  /** The other window's word, at the end of the line on the pool. */
  readonly otherWindowTypesOnPool: (word: string) => void;
  /**
   * Someone else's edit on the pool, which reaches the window, with the last
   * saved version where the pool states one.
   */
  readonly poolEdits: (edit: BodyEdit) => Promise<void>;
  readonly poolEditsAt: (edit: BodyEdit, version: number) => Promise<void>;
  /**
   * The pool built the document again from its text, and serves that copy under
   * the same identity. `typed` is made as soon as the window knows the version
   * of that copy, while it still shows the old one.
   */
  readonly poolServesRebuiltCopy: (
    seed: { readonly paragraphs: readonly string[]; readonly position: number },
    typed: BodyEdit,
  ) => Promise<void>;
  /** The pool takes what w2 sent and answers it. */
  readonly poolAnswers: (
    position: number | undefined,
    /** How many of the window's batches the pool takes first; all by default. */
    take: number | undefined,
  ) => Promise<void>;
  /** Acknowledge each real pool write until this window has nothing owed. */
  readonly poolAnswersUntilSettled: () => Promise<void>;
  /** What the window's session for the pool says about the document's delivery. */
  readonly poolDelivery: () => BodyDeliveryReading;
  readonly poolUndeliveredBodyIds: () => readonly string[];
  readonly observePoolDelivery: (listener: () => void) => () => void;
  /**
   * The pool's lanes drop and its session fails: the pool is gone. While its
   * connection only reconnects, a window that owes it something stays.
   */
  readonly poolLeaves: () => Promise<void>;
  readonly beginComputerReturn: () => Promise<void>;
  readonly abandonComputerReturn: () => Promise<void>;
  readonly sealPool: () => Promise<void>;
  readonly poolRevokesAccess: () => Promise<void>;
  /** The task is served by the computer; its seed arrives. */
  readonly computerSeeds: (seed: SeedOptions) => Promise<void>;
  readonly computerRevokesAccess: () => Promise<void>;
  /** Initial computer revokes access while staying on that handle. */
  readonly sourceRevokesAccess: () => Promise<void>;
  /** Initial computer restores access on the same handle and re-serves its doc. */
  readonly sourceRestoresAccess: () => Promise<void>;
  /**
   * The pool is replaced: it announces a new authority and the task is served
   * by a new pool, whose seed is a new document. The window never went to a
   * computer.
   */
  readonly newPoolSeeds: (
    seed: Pick<SeedOptions, "paragraphs" | "position" | "receipt">,
  ) => Promise<void>;
  /** Another computer serves the task instead of the one it was opened on. */
  readonly otherComputerSeeds: (seed: SeedOptions) => Promise<void>;
  /** The same computer restarts and serves a fresh snapshot on a new session. */
  readonly restartComputer: (
    seed: Pick<SeedOptions, "paragraphs" | "position" | "makeBody">,
  ) => Promise<void>;
  /** The computer the window is on takes what was sent and answers it. */
  readonly sameComputerAnswers: () => Promise<void>;
  /** The pool ends the document: a terminal answer on its subscription. */
  readonly poolEndsDocument: () => Promise<void>;
  /** The person opens the tile again, and its editor mounts as the app's tile mounts it. */
  readonly reopenTileAsItsEditorMounts: () => void;
  /**
   * The pool serves its copy on a subscription the window opened after the
   * pool ended the document. False when the window opened none.
   */
  readonly poolServesAgain: (position: number) => Promise<boolean>;
  /** The pool ends the document again, on the newest subscription the window opened. */
  readonly poolEndsNewestSubscription: () => Promise<void>;
  /**
   * As `poolServesAgain`, but the pool serves a document rebuilt from its
   * saved content: another `docGuid` and a fresh history. The window opens
   * the task again for it, and the pool serves the rebuilt document there.
   */
  readonly poolServesAgainRebuilt: (position: number) => Promise<boolean>;
  /** The pool's connection drops; the session stays. */
  readonly poolConnectionDrops: () => Promise<void>;
  /** The pool's connection comes back, on the same session. */
  readonly poolConnectionComesBack: () => Promise<void>;
  /**
   * The pool's subscription, still open after a dropped connection, is
   * connected again and the pool serves its copy on it.
   */
  readonly poolSubscriptionReturns: (position: number) => Promise<void>;
  /** The pool saves what the window sent; its answer never arrives. */
  readonly poolSavesWithoutAnswering: () => Promise<void>;
  /** The sizes, in bytes, of the writes the window sent on the pool's current subscription. */
  readonly poolWriteSizes: () => readonly number[];
  /** For each of those writes, whether it stated what it places of earlier documents. */
  readonly poolWriteStatements: () => readonly boolean[];
  /**
   * For each write on the pool's and on the computer's current line: its
   * size, and how far its statement says each earlier document it names is
   * placed, as the sum of the clocks it gives; null where it stated nothing.
   */
  readonly writeStatements: () => Record<
    "pool" | "computer",
    readonly {
      readonly bytes: number;
      readonly placed: Readonly<Record<string, number>> | null;
    }[]
  >;
  /** That computer's lane drops. */
  readonly sameComputerAway: () => void;
  /** Its lane comes back and serves the same document, as it is there now. */
  readonly sameServerComesBack: () => Promise<void>;
  /**
   * That computer comes back with `paragraphs`, which may lack words it had
   * confirmed, on a new document, in a new authority epoch or the same one.
   */
  readonly sameComputerReturns: (
    paragraphs: readonly string[],
    epoch: "same" | "new",
    catchUpOrder:
      | "after-visible-wait"
      | "before-first-proof-read"
      | "seed-only",
    answerSuccessor: boolean,
  ) => Promise<void>;
  /** The successor's writes on its current body lane. */
  readonly computerWriteUpdates: () => readonly Uint8Array[];
  /** The exact older Yjs seed served on the returning computer lane. */
  readonly computerSeedUpdate: () => Uint8Array;
  /** The distinct update ACKed by the original computer before it left. */
  readonly confirmedSourceUpdate: () => Uint8Array;
  /** Reapplies the last observed write after a lost ACK, then ACKs once. */
  readonly computerReplayLastWriteAndAcknowledge: () => Promise<void>;
  readonly successorAcknowledgementCount: () => number;
  /** The computer sends the previously confirmed edit on its current body lane. */
  readonly sameComputerPublishesConfirmedEdit: () => Promise<void>;
  /** From now on the computer takes what it is sent and never answers. */
  readonly computerStopsAnswering: () => void;
  /**
   * The computer refuses the next placing: another server's version, `edit`,
   * reached it first. It takes nothing of the refused message, and nothing the
   * window sends on that lane afterwards, and serves its document again.
   * `typed` is typed in the window before the refusal arrives, and reaches the
   * worker before it or only after it.
   */
  readonly computerRefusesNextPlacing: (
    edit: BodyEdit,
    typed: PlacingTyping | null,
  ) => void;
  /**
   * Asked for its records, the computer first takes in another server's
   * version, `edit`, and only then answers. Returns its position at each
   * question.
   */
  readonly computerMergesBeforeItAnswers: (edit: BodyEdit) => readonly number[];
  /** That computer's lane drops. */
  readonly computerAway: () => void;
  /** The same computer's lane comes back, with what it saved; it answers again. */
  readonly computerComesBack: (
    position: number,
    autoAnswer: boolean | undefined,
  ) => Promise<void>;
  /** What the computer has saved, paragraph by paragraph. */
  readonly computerSaved: () => readonly string[];
  readonly computerSavedUpdate: () => Uint8Array;
  /**
   * From now on a server says that it took in all that the pool and the
   * computer hold at this moment. With `sent` the pool also took what the
   * window sent and it never answered. Without it, no server keeps a record.
   */
  readonly serversRecordWhatArrived: (pool: "answered" | "sent") => void;
  readonly poolSaved: () => readonly string[];
  /**
   * The other servers took in the pool's document only as far as `update`:
   * their record of it names nothing typed after that.
   */
  readonly serversTookPoolOnlyUpTo: (update: Uint8Array) => void;
  /**
   * From now on a computer cannot read its records, and says whether asking
   * again may help: of one earlier document, or of every document it is asked
   * about.
   */
  readonly computerCouldNotReadRecords: (unread: {
    readonly askAgain: boolean;
    readonly of: "first-computer" | "pool" | "computer" | "all";
  }) => void;
  /** From now on a computer reads its records again. */
  readonly computerReadsRecordsAgain: () => void;
  /** Another computer (`host-c`) takes over after a second computer already served. */
  readonly anotherComputerSeeds: (seed: SeedOptions) => Promise<void>;
  /** The current computer serves a fresh `doc` frame on its open body lane. */
  readonly computerServesNewDocument: (seed: {
    readonly paragraphs: readonly string[];
    readonly position?: number;
  }) => Promise<string>;
  /** The current computer states a higher position on its current document. */
  readonly computerStatesPosition: (position: number) => Promise<void>;
  readonly poolSavedUpdate: () => Uint8Array;
  /**
   * The pool sends its document again while the old editor stays mounted long
   * enough for `typedWhileReseeding` to be refused on the old hold and placed
   * onto the new install.
   */
  readonly poolReseedsWhileTyping: (
    typedWhileReseeding: readonly BodyEdit[],
    options: {
      readonly position?: number;
      readonly seedUpdate?: Uint8Array;
    },
  ) => Promise<void>;
  /** The person closes the document's tile, or opens it again. */
  readonly closeTile: () => void;
  readonly openTile: () => Promise<void>;
  /**
   * The task moves to a pool again, with a new session. Its copy of the
   * document is `paragraphs` at `position`; from here it is the server the
   * window is served by.
   */
  readonly secondPoolSeeds: (
    seed: readonly string[] | Pick<SeedOptions, "paragraphs" | "makeBody">,
    position: number | undefined,
  ) => Promise<void>;
  /** One trigger per spawned runtime worker, in spawn order; empty without `tapWorkerFatals`. */
  readonly workerFatals: readonly (() => void)[];
  /**
   * The pool serves a session that replaced the window's, opened after
   * `sessionsBefore` sessions existed: its seed is `paragraphs` at `position`.
   */
  readonly replacementPoolSeeds: (
    sessionsBefore: number,
    paragraphs: readonly string[],
    position: number | undefined,
  ) => Promise<void>;
  /**
   * The same up to the moment the window waits for the pool's document, which
   * the answer sends.
   */
  readonly replacementPoolOpens: (
    sessionsBefore: number,
  ) => Promise<
    (
      paragraphs: readonly string[],
      position: number | undefined,
    ) => Promise<void>
  >;
  readonly holdSecondPoolAnswer: () => void;
  /**
   * Keeps the computer's document, with all it takes in from here on, for
   * `serveAgain`: the pool that serves then is gone, and the computer serves
   * that same document on a new session.
   */
  readonly keepComputerDocument: () => {
    readonly serveAgain: (position: number) => Promise<void>;
  };
  readonly answerCurrentServer: () => Promise<void>;
  /** The computer takes in the pool's saved revision of w2's word. */
  readonly computerEdits: (
    edit: BodyEdit,
    position: number | undefined,
    delivery: "now" | "frame-only",
  ) => Promise<void>;
  /** The computer's frame is processed. */
  readonly drive: () => Promise<void>;
  readonly snapshot: () => ReleaseRigSnapshot;
  /** The computer session's active body lanes. */
  readonly computerBodyLanes: () => readonly CapturedPoolBodyLane[];
  readonly flushComputerWorker: () => Promise<void>;
  readonly reconnectComputerControl: () => Promise<void>;
  /**
   * Drive the servers until the window reaches `goal`, or fail with the last
   * difference. Nothing here waits for a time to pass.
   */
  readonly reaches: (goal: {
    readonly text: readonly string[];
    /** `any`: the same paragraphs, wherever they sit. */
    readonly order: "exact" | "any";
  }) => Promise<void>;
}

export interface ReleaseRigOptions {
  readonly resolveHostClient?: TestEpicSessionEnvironment["resolveHostClient"];
  readonly name: string;
  /** The document before anyone typed. */
  readonly paragraphs: readonly string[];
  readonly companionParagraphs?: readonly string[];
  /**
   * The minor each host agreed for `artifact.subscribe` on its connection. A
   * real server always agrees on one; the app reads it before it decides
   * whether a new server's copy may be taken. From 7 on a server says which
   * edits it took in.
   */
  readonly minors: { readonly pool: number; readonly computer: number };
  /** Keep the initial computer installed until the test moves the window. */
  readonly staysOnComputer: boolean;
  readonly startsOnPool?: true;
  /** The servers serve other documents than those of the run before. */
  readonly afterRestart?: true;
  readonly sourcePosition?: number;
  /** A test-owned recording handoff is registered separately when false. */
  readonly recordMountedEditor?: boolean;
  /** Advertise the cloud durability needed by real comment-room tests. */
  readonly cloudDurability?: boolean;
  readonly makeBody?: ReleaseBodyFactory;
  /** The signed-in account the window runs as; `synthetic-user` when absent. */
  readonly userId?: string;
  /** Typed in the editor as soon as the pool's body is shown, before anything else runs. */
  /** What the servers say they took in, by the document it was made in. */
  readonly sessionRecords?: ReadonlyMap<string, Y.Snapshot>;
  /** Gets the delivery of each answer about that, which is otherwise made at once. */
  readonly deliverSessionRecords?: (deliver: () => void) => void;
  /** From the start, a server cannot read records of any asked document. */
  readonly unreadRecords?: {
    readonly askAgain: boolean;
    readonly of: "all";
  };
  readonly typeOnceShown?: BodyEdit;
  /** What the mounted editor's hand-off answers to `drain`; true when absent. */
  readonly editorDrain?: () => boolean;
  /** Called with each mounted editor hand-off the rig registers. */
  readonly onEditorHandoff?: (editor: RecordingBodyEditorHandoff) => void;
  /** The computer's body is not served until this settles: its first install waits. */
  readonly seedGate?: Promise<void>;
  /** Gets the first server before the rig serves its document. */
  readonly beforeFirstDocument?: (server: FirstServer) => void;
  /** The rig reports the `fatal` of each runtime worker it spawns, as `workerFatals`. */
  readonly tapWorkerFatals?: true;
}

interface PlacingTyping {
  readonly edit: BodyEdit;
  readonly reachesWorker: "before" | "after";
  /** The window is shown the newer version before it is typed. */
  readonly seesNewerVersion?: true;
}

/** Reset what the registry, workers and stores keep between tests. */
export function prepareHeldBodyReleaseWorld(): () => void {
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  __setAgentActivityPlaneAnsweringForTests();
  resetFakeDurableStreamTransports();
  installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
  setTestEffectiveHost("host-a", true);
  const previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  return () => {
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    useSelectionAuthorityStore.getState().reset();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    setDesktopEpicOwnershipBridge(null);
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
  };
}

function prepareSessionRecords(
  spy: PoolTaskTransportSpy,
  { sessionRecords, deliverSessionRecords, unreadRecords }: ReleaseRigOptions,
): void {
  for (const [docGuid, record] of sessionRecords ?? [])
    spy.sessionRecords.set(docGuid, record);
  if (deliverSessionRecords !== undefined)
    spy.deliverSessionRecords = deliverSessionRecords;
  if (unreadRecords !== undefined)
    spy.unreadRecords = { askAgain: unreadRecords.askAgain, only: null };
}

export async function openReleaseRig(
  options: ReleaseRigOptions,
): Promise<ReleaseRig> {
  const { name, paragraphs: initialParagraphs } = options;
  const epicId = `epic-${name}`;
  const tabId = `tab-${name}`;
  const artifactId = `spec-${name}`;
  const companionArtifactId =
    options.companionParagraphs === undefined ? null : `spec-${name}-companion`;
  const base = 3000;
  let rebuilds = 0;
  const userId = options.userId ?? "synthetic-user";
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: userId },
    contextMetadata: { userId, username: userId },
  });
  const minorOf = (hostId: string): number =>
    hostId === POOL_HOST_ID ? options.minors.pool : options.minors.computer;
  installTestEpicSessionEnvironment({
    ...defaultTestEpicSessionEnvironment(),
    ...(options.resolveHostClient && {
      resolveHostClient: options.resolveHostClient,
    }),
    openTransport: (hostId) => {
      const transport = fakeDurableStreamTransports().opener(hostId);
      const minor = minorOf(hostId);
      return {
        ...transport,
        wsStreamClient: {
          ...transport.wsStreamClient,
          getMethodSchemaVersion: (method) =>
            method === "artifact.subscribe" ? { major: 1, minor } : null,
        },
      };
    },
  });
  const controller = getEpicSessionController();
  const registry = __getOpenEpicRegistryForTests();
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
  prepareSessionRecords(spy, options);
  const workerFatals =
    options.tapWorkerFatals === true ? tapRuntimeWorkerFatals() : [];
  const statusSnapshot = (epoch: string) => {
    const frame = poolStatusLaneSnapshot(epoch);
    return options.cloudDurability === true
      ? { ...frame, durability: "cloud" as const }
      : frame;
  };

  const bodyOf = (doc: Y.Doc) =>
    doc.getXmlFragment(artifactBodyFragmentName(artifactId));
  const served = (
    clientId: number,
    paragraphs: readonly string[],
    makeBody: ReleaseBodyFactory | undefined,
  ) => {
    const doc = (makeBody ?? options.makeBody ?? paragraphBodyDoc)(
      artifactId,
      paragraphs,
      clientId,
    );
    onTestFinished(() => doc.destroy());
    return doc;
  };
  const stateSnapshot = (authorityEpoch: string) => {
    const frame = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      basis: "cold",
      authorityEpoch,
      position: 0,
      reconciledWithCloud: false,
      epicMeta: {
        revision: 0,
        meta: { title: "Release task", updatedAt: 1000 },
      },
      artifactRecords: (companionArtifactId === null
        ? [artifactId]
        : [artifactId, companionArtifactId]
      ).map((id) => ({
        kind: "spec",
        id,
        folderName: `${id}-folder`,
        title: "Synthetic artifact",
        createdAt: 1000,
        updatedAt: 1000,
        createdManually: true,
        parentId: null,
        revision: 1,
      })),
      deletedArtifacts: [],
      commentThreads: [],
    });
    if (frame.kind !== "snapshot") throw new Error("expected state snapshot");
    return frame;
  };

  // The frames a server sends on the document stream, with a position where
  // the server states one.
  const sendDoc = (
    lane: CapturedPoolBodyLane,
    guid: string,
    doc: Y.Doc,
    extra: {
      readonly position: number | undefined;
      readonly receipt: ArtifactSeedCoverage | undefined;
      readonly readOnly?: true;
    },
  ) => {
    const frame = artifactSubscribeServerFrameSchemaV15.parse({
      kind: "doc",
      hasBinaryPayload: true,
      authorityEpoch: lane.authorityEpoch,
      artifactId: lane.artifactId,
      docGuid: guid,
      stateVectorBase64: encodeDocStateVectorBase64(doc),
      ...(extra.position === undefined ? {} : { publishedSeq: extra.position }),
      ...(extra.receipt === undefined ? {} : { seedCoverage: extra.receipt }),
      ...(extra.readOnly === undefined ? {} : { readOnly: true }),
    });
    if (frame.kind !== "doc") throw new Error("expected artifact doc frame");
    const session = spy.sessions.find((entry) =>
      entry.bodyLanes.includes(lane),
    );
    lane.callbacks.onDoc(
      session ? { ...frame, servedMinor: session.artifactMinor } : frame,
      Y.encodeStateAsUpdate(doc),
    );
  };
  const sendUpdate = (
    lane: CapturedPoolBodyLane,
    guid: string,
    update: Uint8Array,
    position: number | undefined,
  ) => {
    const frame = artifactSubscribeServerFrameSchemaV15.parse({
      kind: "docUpdate",
      hasBinaryPayload: true,
      authorityEpoch: lane.authorityEpoch,
      artifactId,
      docGuid: guid,
      ...(position === undefined ? {} : { publishedSeq: position }),
    });
    if (frame.kind !== "docUpdate") throw new Error("expected update frame");
    lane.callbacks.onDocUpdate(frame, update);
  };
  const sendAck = (
    lane: CapturedPoolBodyLane,
    guid: string,
    doc: Y.Doc,
    position: number | undefined,
  ) => {
    const frame = artifactSubscribeServerFrameSchemaV15.parse({
      kind: "docAck",
      hasBinaryPayload: false,
      authorityEpoch: lane.authorityEpoch,
      artifactId,
      docGuid: guid,
      coverageStateVectorBase64: encodeDocStateVectorBase64(doc),
      ...(position === undefined ? {} : { publishedSeq: position }),
    });
    if (frame.kind !== "docAck") throw new Error("expected ack frame");
    lane.callbacks.onDocAck(frame);
  };

  // The tile: it shows and writes the held body while one is held, and the
  // current handle's otherwise.
  const tile: {
    handle: OpenEpicStoreHandle | null;
    release: () => void;
    ensureHandoff: () => void;
    /** The mounted editor binds again to the body its store shows now. */
    rebindHandoff: () => void;
    readonly suspensions: string[];
  } = {
    handle: null,
    release: () => {},
    ensureHandoff: () => {},
    rebindHandoff: () => {},
    suspensions: [],
  };
  // The person closed the document's tile: nothing shows or writes the body.
  const tileClosed = { now: false };
  // From the first `reopenTileAsItsEditorMounts` on, the tile mounts its
  // editor through the app's own function, as the app's tile does.
  const mountsAsTheTile = { now: false };
  const followTile = () => {
    if (tileClosed.now) return;
    const current = registry.peek(epicId);
    const heldSource = registry.heldArtifactBody(epicId, artifactId)?.source;
    const shownBy = heldSource ?? current;
    if (shownBy === null) return;
    if (shownBy === tile.handle) {
      tile.ensureHandoff();
      return;
    }
    const releasePrevious = tile.release;
    const releaseLease = shownBy.store
      .getState()
      .acquireArtifactBodyLease(artifactId);
    // The tile shows the seeded spec as a spec.
    // The app's tile mounts an editor only for a body it has.
    const unmount =
      mountsAsTheTile.now &&
      current !== null &&
      shownBy.store.getState().getArtifactFragment(artifactId) !== null
        ? observeArtifactBodyEditorMount(
            artifactId,
            "spec",
            current,
            heldSource,
          )
        : shownBy.observeMountedBody?.(artifactId, "spec");
    let unregisterHandoff: (() => void) | null = null;
    let unsubscribeForBody: (() => void) | null = null;
    const ensureHandoff = (): boolean => {
      if (options.recordMountedEditor === false || unregisterHandoff !== null)
        return true;
      if (shownBy.store.getState().getArtifactFragment(artifactId) === null)
        return false;
      const registration = registerRecordingBodyEditorHandoff(
        shownBy,
        artifactId,
        options.editorDrain ?? (() => true),
      );
      options.onEditorHandoff?.(registration);
      unregisterHandoff = () => registration.unregister();
      unsubscribeForBody?.();
      unsubscribeForBody = null;
      return true;
    };
    if (!ensureHandoff()) {
      const subscribe = shownBy.store.subscribe;
      unsubscribeForBody = subscribe.call(shownBy.store, ensureHandoff);
      ensureHandoff();
    }
    const stopWriter = shownBy.registerBodyWriter?.(artifactId, (suspended) =>
      tile.suspensions.push(`${shownBy.hostId}:${String(suspended)}`),
    );
    tile.handle = shownBy;
    tile.ensureHandoff = ensureHandoff;
    tile.rebindHandoff = () => {
      unregisterHandoff?.();
      unregisterHandoff = null;
      ensureHandoff();
    };
    tile.release = () => {
      unsubscribeForBody?.();
      unregisterHandoff?.();
      stopWriter?.();
      unmount?.();
      releaseLease();
    };
    releasePrevious();
    tile.ensureHandoff();
  };
  onTestFinished(() => tile.release());
  const shownFragment = () => {
    followTile();
    const fragment = tile.handle?.store
      .getState()
      .getArtifactFragment(artifactId);
    assertTestFixture(fragment, "expected the tile's body");
    return fragment;
  };
  const readShown = (): readonly string[] | null => {
    followTile();
    const fragment = tile.handle?.store
      .getState()
      .getArtifactFragment(artifactId);
    return fragment === null || fragment === undefined
      ? null
      : paragraphTexts(fragment);
  };

  const flushAll = async () => {
    for (let pass = 0; pass < 6; pass += 1)
      await act(async () => {
        for (const worker of spy.workers) await worker.flush();
      });
    followTile();
  };

  // The window opens on the person's computer, holds nothing, and is moved to
  // the pool.
  const startsOnPool = options.startsOnPool === true;
  const initialHostId = startsOnPool ? POOL_HOST_ID : "host-a";
  setTestEffectiveHost(initialHostId, true);
  openTestEpicTab(tabId, epicId, "Release task");
  controller.attachSurface(epicId, tabId);
  const openHost = async (hostId: string, index: number, epoch: string) => {
    const previous = index === 0 ? null : registry.peek(epicId);
    setTestEffectiveHost(hostId, true);
    await waitFor(() => expect(spy.sessions).toHaveLength(index + 1));
    const session = spy.sessions.at(index);
    assertPoolTaskLanes(session, "expected the host's task lanes");
    session.artifactMinor = minorOf(hostId);
    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
      session.status.onSnapshot(statusSnapshot(epoch), true);
      session.state.onSnapshot(stateSnapshot(epoch));
    });
    await waitFor(() => {
      const current = registry.peek(epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(previous);
    });
    const handle = registry.peek(epicId);
    assertTestFixture(handle, "expected the host's handle");
    // The first host's body is demanded by a lease alone; later hosts' by the tile.
    const releaseFirstLease =
      index === 0
        ? handle.store.getState().acquireArtifactBodyLease(artifactId)
        : () => {};
    if (index > 0) followTile();
    const liveLane = () =>
      session.bodyLanes.find(
        (lane) =>
          lane.artifactId === artifactId &&
          lane.authorityEpoch === epoch &&
          !lane.closed,
      );
    await waitFor(() => expect(liveLane()).toBeDefined());
    const lane = liveLane();
    assertTestFixture(lane, "expected the host's body lane");
    const worker = spy.workers.at(index);
    assertTestFixture(worker, "expected the host's worker");
    return {
      session,
      handle,
      lane,
      worker,
      epoch,
      guid: `${epoch}-guid${options.afterRestart === true ? "-next" : ""}`,
      releaseFirstLease,
    };
  };

  let releaseCompanionLease: () => void = () => {};
  let companionHandle: OpenEpicStoreHandle | null = null;
  onTestFinished(() => releaseCompanionLease());
  const prepareCompanionSeed = async (
    opened: {
      readonly session: CapturedPoolTaskSession;
      readonly handle: OpenEpicStoreHandle;
      readonly epoch: string;
      readonly guid: string;
    },
    paragraphs: readonly string[] | undefined,
    clientId: number,
    initial: boolean,
  ): Promise<() => void> => {
    if (companionArtifactId === null || paragraphs === undefined)
      return () => {};
    if (initial) {
      companionHandle = opened.handle;
      releaseCompanionLease = opened.handle.store
        .getState()
        .acquireArtifactBodyLease(companionArtifactId);
    }
    const liveLane = () =>
      opened.session.bodyLanes.find(
        (lane) =>
          lane.artifactId === companionArtifactId &&
          lane.authorityEpoch === opened.epoch &&
          !lane.closed,
      );
    await waitFor(() => expect(liveLane()).toBeDefined());
    const lane = liveLane();
    assertTestFixture(lane, "expected the companion document's body lane");
    const doc = paragraphBodyDoc(companionArtifactId, paragraphs, clientId);
    onTestFinished(() => doc.destroy());
    return () =>
      sendDoc(lane, `${opened.guid}-companion`, doc, {
        position: undefined,
        receipt: undefined,
      });
  };

  const source = await openHost(
    initialHostId,
    0,
    startsOnPool ? `${name}-pool` : `${name}-first-epoch`,
  );
  const sourceDoc = served(
    startsOnPool ? base + 1 : base,
    initialParagraphs,
    undefined,
  );
  const sourceBaseUpdate = Y.encodeStateAsUpdate(sourceDoc);
  const confirmedSourceUpdates: Uint8Array[] = [];
  let returnedComputerSeedUpdate: Uint8Array | null = null;
  let successorAcks = 0;
  // The app closes its document stream when it gives a document up and opens
  // another when it wants it again. A server answers the one that is open.
  const openSourceLane = async (): Promise<CapturedPoolBodyLane> => {
    const find = () =>
      source.session.bodyLanes.findLast(
        (lane) =>
          lane.artifactId === artifactId &&
          lane.authorityEpoch === source.epoch &&
          !lane.closed,
      );
    await waitFor(() => expect(find()).toBeDefined());
    const lane = find();
    assertTestFixture(lane, "expected the first server's open document stream");
    source.lane = lane;
    return lane;
  };
  const serveSource = async (): Promise<void> => {
    const lane = await openSourceLane();
    await act(async () => {
      sendDoc(lane, source.guid, sourceDoc, {
        position: startsOnPool ? 70 : options.sourcePosition,
        receipt: undefined,
      });
      await source.worker.flush();
    });
  };
  const sendSourcePermission = async (
    securityEpoch: number,
    permissionRole: "editor" | null,
  ): Promise<void> => {
    const { session, epoch } = source;
    assertPoolTaskLanes(session, "expected the source task lanes");
    const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "permissionChanged",
      hasBinaryPayload: false,
      authorityEpoch: epoch,
      securityEpoch,
      permissionRole,
    });
    if (frame.kind !== "permissionChanged")
      throw new Error("expected permission change");
    act(() => session.status.onTransition(frame, true));
    await flushAll();
  };
  const revokeSourceAccess = async (): Promise<void> => {
    await sendSourcePermission(2, null);
    await waitFor(() =>
      expect(source.handle.store.getState().accessLost).toBe(true),
    );
  };
  const regrantSourceAccess = async (): Promise<void> => {
    const priorState = source.session.state;
    await sendSourcePermission(3, "editor");
    await waitFor(() => {
      expect(source.session.state).not.toBeNull();
      expect(source.session.state).not.toBe(priorState);
    });
    const reopenedState = source.session.state;
    assertTestFixture(reopenedState, "expected reopened records lane");
    act(() => {
      reopenedState.onConnectionStatus("open", null, null, null);
      reopenedState.onSnapshot(stateSnapshot(source.epoch));
    });
    await flushAll();
    await waitFor(() =>
      expect(source.handle.store.getState().accessLost).toBe(false),
    );
  };
  options.beforeFirstDocument?.({
    serve: serveSource,
    revokeAccess: revokeSourceAccess,
    restoreAccess: regrantSourceAccess,
    withdraw: async () => {
      const lane = await openSourceLane();
      await act(async () => {
        lane.callbacks.onUnavailable(unavailableFrame(lane, false));
        await source.worker.flush();
      });
    },
    holdRequests: () => {
      const release = source.worker.holdMainFramesFrom(
        (message) =>
          isMainToWorkerFrame(message) &&
          message.frame === "call" &&
          message.call.kind === "body/materialize",
      );
      return async () => {
        await act(async () => {
          release();
          await source.worker.flush();
        });
      };
    },
  });
  await options.seedGate;
  await serveSource();
  await waitFor(() =>
    expect(
      source.handle.store.getState().getArtifactBodyAvailability(artifactId),
    ).toBe("ready"),
  );
  if (startsOnPool || options.staysOnComputer) followTile();
  source.releaseFirstLease();

  // w2 on the pool.
  let poolDoc = startsOnPool
    ? sourceDoc
    : served(base + 1, initialParagraphs, undefined);
  const poolBeforeOtherWindow = { vector: Y.encodeStateVector(poolDoc) };
  const openOnPool = async () => {
    const opened = await openHost(POOL_HOST_ID, 1, `${name}-pool`);
    const seedCompanion = await prepareCompanionSeed(
      opened,
      options.companionParagraphs,
      base + 10,
      true,
    );
    await act(async () => {
      sendDoc(opened.lane, opened.guid, poolDoc, {
        position: 70,
        receipt: undefined,
      });
      seedCompanion();
      await opened.worker.flush();
    });
    await waitFor(() =>
      expect(
        opened.handle.store.getState().getArtifactBodyAvailability(artifactId),
      ).toBe("ready"),
    );
    if (companionArtifactId !== null && options.editorDrain !== undefined) {
      const editor = registerRecordingBodyEditorHandoff(
        opened.handle,
        companionArtifactId,
        options.editorDrain,
      );
      options.onEditorHandoff?.(editor);
    }
    options.typeOnceShown?.(shownFragment());
    await flushAll();
    expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull();
    expect(tile.handle).toBe(opened.handle);
    return opened;
  };
  let poolSession: typeof source | null = startsOnPool ? source : null;
  if (!startsOnPool && !options.staysOnComputer)
    poolSession = await openOnPool();
  const pool = () => {
    assertTestFixture(poolSession, "the window never moved to the pool");
    return poolSession;
  };
  const poolCoverage = (
    receipt: SeedOptions["receipt"],
  ): ArtifactSeedCoverage | undefined =>
    receipt === undefined
      ? undefined
      : {
          docGuid: pool().guid,
          snapshotBase64: btoa(
            Array.from(Y.encodeSnapshot(Y.snapshot(poolDoc)), (byte) =>
              String.fromCharCode(byte),
            ).join(""),
          ),
        };

  let poolTaken = 0;
  let sourceTaken = 0;
  let computerSession: CapturedPoolTaskSession | null = null;
  let secondPoolAnswers = true;
  const computerRef: {
    doc: Y.Doc | null;
    lane: CapturedPoolBodyLane | null;
    worker: { flush: () => Promise<void> } | null;
    epoch: string;
    guid: string;
    taken: number;
    /** Whether the server acknowledges what it takes. */
    answers: boolean;
    /** The position the server's copy stated. */
    position: number | undefined;
    /** The versions that each make the server refuse one placing. */
    readonly newerVersions: {
      readonly edit: BodyEdit;
      readonly typed: PlacingTyping | null;
    }[];
  } = {
    newerVersions: [],
    answers: true,
    position: undefined,
    doc: null,
    lane: null,
    worker: null,
    epoch: "",
    guid: "",
    taken: 0,
  };

  const refusePlacing = async (
    placedId: string,
    { edit, typed }: (typeof computerRef.newerVersions)[number],
  ) => {
    const { lane, doc, worker, epoch, guid } = computerRef;
    assertTestFixture(lane, "the server has no lane");
    assertTestFixture(doc, "the server has no copy");
    assertTestFixture(worker, "the server has no worker");
    const before = Y.encodeStateVector(doc);
    edit(bodyOf(doc));
    if (typed?.seesNewerVersion) {
      await act(async () => {
        const update = Y.encodeStateAsUpdate(doc, before);
        sendUpdate(lane, guid, update, (computerRef.position ?? 0) + 1);
        await worker.flush();
      });
      await flushAll();
    }
    typed?.edit(shownFragment());
    if (typed?.reachesWorker === "before") await flushAll();
    const frame = artifactSubscribeServerFrameSchemaV18.parse({
      kind: "placedRefused",
      hasBinaryPayload: false,
      authorityEpoch: epoch,
      artifactId,
      docGuid: guid,
      placedId,
    });
    if (frame.kind !== "placedRefused")
      throw new Error("expected a refused placing");
    await act(async () => {
      lane.callbacks.onPlacedRefused(frame);
      await worker.flush();
    });
    await flushAll();
    const session = spy.sessions.at(-1);
    const reopened = session?.bodyLanes.findLast(
      (body) => body.artifactId === artifactId && !body.closed,
    );
    assertTestFixture(reopened, "expected the document to be opened again");
    expect(reopened).not.toBe(lane);
    computerRef.lane = reopened;
    computerRef.taken = 0;
    computerRef.position = (computerRef.position ?? 0) + 1;
    await act(async () => {
      sendDoc(reopened, guid, doc, {
        position: computerRef.position,
        receipt: undefined,
      });
      await worker.flush();
    });
  };

  // The computer takes and acknowledges whatever w2 sends it.
  const serveComputer = async () => {
    const { lane, doc, worker } = computerRef;
    if (lane === null || doc === null || worker === null) return;
    for (;;) {
      await flushAll();
      const writes = lane.updates.slice(computerRef.taken);
      if (writes.length === 0) return;
      computerRef.taken = lane.updates.length;
      const placing = writes.find(({ placed }) => placed !== null)?.placed;
      const newerVersion = placing ? computerRef.newerVersions.shift() : null;
      if (placing && newerVersion) {
        await refusePlacing(placing.placedId, newerVersion);
        await serveComputer();
        return;
      }
      for (const { update } of writes) Y.applyUpdate(doc, update);
      if (!computerRef.answers) continue;
      await act(async () => {
        sendAck(lane, computerRef.guid, doc, undefined);
        await worker.flush();
      });
    }
  };

  /** The pool's lanes drop and its session fails. */
  const failPool = async (
    session: CapturedPoolTaskSession,
    lane: CapturedPoolBodyLane,
  ) => {
    assertPoolTaskLanes(session, "expected the pool's task lanes");
    act(() => {
      lane.callbacks.onConnectionStatus("reconnecting", null, null, null);
      session.state.onConnectionStatus("reconnecting", null, null, null);
      session.status.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "UNAUTHORIZED",
            reason: "test host refusal",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
    });
    await flushAll();
  };

  const seedSecondPool = async (
    next: {
      readonly lane: CapturedPoolBodyLane;
      readonly worker: { flush: () => Promise<void> };
      readonly epoch: string;
      readonly guid: string;
    },
    seed: readonly string[] | Pick<SeedOptions, "paragraphs" | "makeBody">,
    position: number | undefined,
  ) => {
    const doc =
      "paragraphs" in seed
        ? served(base + 5, seed.paragraphs, seed.makeBody)
        : served(base + 5, seed, undefined);
    computerRef.doc = doc;
    computerRef.lane = next.lane;
    computerRef.worker = next.worker;
    computerRef.epoch = next.epoch;
    computerRef.guid = next.guid;
    computerRef.taken = 0;
    computerRef.answers = secondPoolAnswers;
    computerRef.position = position;
    await act(async () => {
      sendDoc(next.lane, next.guid, doc, { position, receipt: undefined });
      await next.worker.flush();
    });
    await serveComputer();
  };

  const replacementPoolOpens: ReleaseRig["replacementPoolOpens"] = async (
    sessionsBefore,
  ) => {
    await waitFor(() =>
      expect(spy.sessions.length).toBeGreaterThan(sessionsBefore),
    );
    const index = spy.sessions.length - 1;
    const next = await openHost(
      POOL_HOST_ID,
      index,
      `${name}-pool-${String(index)}`,
    );
    return (paragraphs, position) => seedSecondPool(next, paragraphs, position);
  };

  const snapshot = (): ReleaseRigSnapshot => ({
    shown: readShown(),
    computer:
      computerRef.doc === null ? [] : paragraphTexts(bodyOf(computerRef.doc)),
    pool: paragraphTexts(bodyOf(poolDoc)),
    held: registry.heldArtifactBody(epicId, artifactId)?.source.hostId ?? null,
    unsynced: registry.hasUnsyncedEdits(epicId),
    poolWrites: poolSession?.lane.updates.length ?? 0,
    computerWrites: computerRef.lane?.updates.length ?? 0,
    suspensions: [...tile.suspensions],
    retained: registry.retainedCountForTests(epicId),
    carrySources: registry.bodyCarrySources(epicId).length,
  });

  const poolDelivery = () =>
    bodyDeliverySchema.parse(
      callHandle(pool().handle, "readBodyDelivery", [artifactId]),
    );
  const answerAvailablePoolWrites = async (
    position: number | undefined,
    take: number | undefined,
  ): Promise<void> => {
    const writes = pool().lane.updates.slice(
      poolTaken,
      take === undefined ? undefined : poolTaken + take,
    );
    poolTaken += writes.length;
    for (const { update } of writes) Y.applyUpdate(poolDoc, update);
    await act(async () => {
      sendAck(pool().lane, pool().guid, poolDoc, position);
      await pool().worker.flush();
    });
    await flushAll();
  };
  const answerOwedPoolWrites = async (): Promise<void> => {
    do {
      await spy.waitForBodyUpdates(
        startsOnPool ? 0 : 1,
        artifactId,
        poolTaken + 1,
      );
      // The transport sees the update before the worker finishes recording
      // its send. Let the worker finish before delivering the acknowledgement.
      await pool().worker.flush();
      await answerAvailablePoolWrites(undefined, undefined);
    } while (poolDelivery().owed);
  };

  /** A computer serves the task from here on, with a document of its own. */
  const serveFrom = async (
    hostId: string,
    epoch: string,
    seed: SeedOptions,
  ): Promise<void> => {
    const next = await openHost(hostId, 1, epoch);
    const doc = served(base + 6, seed.paragraphs, seed.makeBody);
    computerSession = next.session;
    computerRef.doc = doc;
    computerRef.lane = next.lane;
    computerRef.worker = next.worker;
    computerRef.epoch = next.epoch;
    computerRef.guid = next.guid;
    computerRef.taken = 0;
    computerRef.answers = true;
    computerRef.position = seed.position;
    await seed.beforeSeed?.({ lane: next.lane, guid: next.guid });
    await act(async () => {
      sendDoc(next.lane, next.guid, doc, {
        position: seed.position,
        receipt: undefined,
      });
      await next.worker.flush();
    });
    await serveComputer();
  };

  const poolEditsAt = async (edit: BodyEdit, version: number | undefined) => {
    const before = Y.encodeStateVector(poolDoc);
    edit(bodyOf(poolDoc));
    await act(async () => {
      sendUpdate(
        pool().lane,
        pool().guid,
        Y.encodeStateAsUpdate(poolDoc, before),
        version,
      );
      await pool().worker.flush();
    });
    await flushAll();
  };

  return {
    transportSpy: spy,
    artifactId,
    companionArtifactId,
    typeCompanion: async (edit) => {
      assertTestFixture(companionHandle, "the companion document is not open");
      assertTestFixture(
        companionArtifactId,
        "the task has no companion document",
      );
      const fragment = companionHandle.store
        .getState()
        .getArtifactFragment(companionArtifactId);
      assertTestFixture(fragment, "the companion document has no editor");
      edit(fragment);
      await flushAll();
    },
    releaseCompanionLease: () => {
      releaseCompanionLease();
      releaseCompanionLease = () => {};
    },
    acquireCompanionLease: () => {
      assertTestFixture(companionHandle, "the companion document is not open");
      assertTestFixture(
        companionArtifactId,
        "the task has no companion document",
      );
      releaseCompanionLease = companionHandle.store
        .getState()
        .acquireArtifactBodyLease(companionArtifactId);
    },
    retargetTo: (hostId) => {
      const priorCount = spy.sessions.length;
      setTestEffectiveHost(hostId, true);
      expect(spy.sessions).toHaveLength(priorCount + 1);
      const session = spy.sessions.at(priorCount);
      assertPoolTaskLanes(session, "expected a newly retargeted session");
      session.artifactMinor = minorOf(hostId);
      return session;
    },
    stageSecondPool: async () => {
      setTestEffectiveHost(POOL_HOST_ID, true);
      await waitFor(() => expect(spy.sessions).toHaveLength(4));
      const session = spy.sessions.at(3);
      assertPoolTaskLanes(session, "expected the next pool task lanes");
      session.artifactMinor = minorOf(POOL_HOST_ID);
      const epoch = `${name}-pool-2`;
      return () => {
        session.status.onConnectionStatus("open", null, null, null);
        session.state.onConnectionStatus("open", null, null, null);
        session.status.onSnapshot(statusSnapshot(epoch), true);
        session.state.onSnapshot(stateSnapshot(epoch));
      };
    },
    seedStagedSecondPool: async (paragraphs, position) => {
      const session = spy.sessions.at(3);
      assertPoolTaskLanes(session, "expected the staged pool task lanes");
      const epoch = `${name}-pool-2`;
      const findLane = () =>
        session.bodyLanes.find(
          (lane) =>
            lane.artifactId === artifactId &&
            lane.authorityEpoch === epoch &&
            !lane.closed,
        );
      await waitFor(() => expect(findLane()).toBeDefined());
      const lane = findLane();
      const worker = spy.workers.at(3);
      assertTestFixture(lane, "expected the staged pool body lane");
      assertTestFixture(worker, "expected the staged pool worker");
      const guid = `${epoch}-guid`;
      await seedSecondPool({ lane, worker, epoch, guid }, paragraphs, position);
    },
    holdSourceCapture: (observed) =>
      source.worker.holdMainFramesFrom((message) => {
        const match = z
          .object({
            frame: z.literal("call"),
            call: z.object({
              kind: z.literal("body/read-carry"),
              request: z.object({ artifactId: z.literal(artifactId) }),
            }),
          })
          .safeParse(message);
        if (match.success) observed();
        return match.success;
      }),
    publishSourcePosition: async (position) => {
      await act(async () => {
        sendUpdate(
          source.lane,
          source.guid,
          Y.encodeStateAsUpdate(sourceDoc),
          position,
        );
        await source.worker.flush();
      });
    },
    saveSourceSeed: (position) => ({
      position,
      update: Y.encodeStateAsUpdate(sourceDoc),
      receipt: {
        docGuid: source.guid,
        snapshotBase64: encodeBase64(Y.encodeSnapshot(Y.snapshot(sourceDoc))),
      },
    }),
    openPoolFromComputer: async (seed) => {
      const next = await openHost(POOL_HOST_ID, 1, `${name}-pool`);
      const doc = served(base + 5, [], makeBodyFromUpdate(seed.update));
      let taken = 0;
      return {
        deliverSeed: async () => {
          await act(async () => {
            sendDoc(next.lane, next.guid, doc, seed);
            await next.worker.flush();
          });
        },
        readerUpdates: async (edit, position) => {
          const before = Y.encodeStateVector(doc);
          edit(bodyOf(doc));
          await act(async () => {
            sendUpdate(
              next.lane,
              next.guid,
              Y.encodeStateAsUpdate(doc, before),
              position,
            );
            await next.worker.flush();
          });
        },
        writes: () => next.lane.updates.length,
        saved: () => paragraphTexts(bodyOf(doc)),
        acknowledgeWrites: async () => {
          const writes = next.lane.updates.slice(taken);
          if (writes.length > 0) {
            taken += writes.length;
            for (const { update } of writes) Y.applyUpdate(doc, update);
            await act(async () => {
              sendAck(next.lane, next.guid, doc, undefined);
              await next.worker.flush();
            });
          }
        },
      };
    },
    computerBodyLanes: () => computerSession?.bodyLanes ?? [],
    reconnectComputerControl: async () => {
      const session = computerSession ?? undefined;
      assertPoolTaskLanes(session, "expected the computer's task lanes");
      act(() => {
        session.status.onConnectionStatus("reconnecting", null, null, null);
        session.status.onConnectionStatus("open", null, null, null);
        session.status.onSnapshot(statusSnapshot(computerRef.epoch), true);
      });
      await flushAll();
    },
    flushComputerWorker: async () => {
      assertTestFixture(computerRef.worker, "the computer has no worker");
      await act(async () => computerRef.worker?.flush());
    },
    type: async (edit) => {
      edit(shownFragment());
      await serveComputer();
      await flushAll();
    },
    typeWithoutSending: (edit) => edit(shownFragment()),
    setEditorClientId: (clientId) => {
      const fragment = shownFragment();
      assertTestFixture(fragment.doc, "expected the editor's integrated body");
      fragment.doc.clientID = clientId;
    },
    send: async () => {
      await flushAll();
    },
    otherWindowTypesOnPool: (word) => {
      const otherWindow = new Y.Doc();
      otherWindow.clientID = base + 2;
      onTestFinished(() => otherWindow.destroy());
      Y.applyUpdate(otherWindow, Y.encodeStateAsUpdate(poolDoc));
      edits.append(0, word)(bodyOf(otherWindow));
      Y.applyUpdate(
        poolDoc,
        Y.encodeStateAsUpdate(otherWindow, poolBeforeOtherWindow.vector),
      );
    },
    poolEdits: (edit) => poolEditsAt(edit, undefined),
    poolEditsAt,
    poolServesRebuiltCopy: async ({ paragraphs, position }, typed) => {
      const { lane, handle, worker, guid } = pool();
      const doc = served(base + 7, paragraphs, undefined);
      const shown = shownFragment();
      const shownWhenTyped: Y.XmlFragment[] = [];
      const stop = handle.store.subscribe(({ artifactRooms }) => {
        if (
          shownWhenTyped.length > 0 ||
          artifactRooms.bodyPublishedSeqByArtifactId?.[artifactId] !== position
        )
          return;
        shownWhenTyped.push(shownFragment());
        typed(shown);
      });
      await act(async () => {
        sendDoc(lane, guid, doc, { position, receipt: undefined });
        await worker.flush();
      });
      await flushAll();
      stop();
      expect(shownWhenTyped.length).toBe(1);
      expect(shownWhenTyped[0] === shown).toBe(true);
      // The editor mounts again on the copy that is shown now.
      tile.handle = null;
      followTile();
    },
    poolAnswers: async (position, take) => {
      await waitFor(() =>
        expect(pool().lane.updates.length).toBeGreaterThan(poolTaken),
      );
      await answerAvailablePoolWrites(position, take);
    },
    poolAnswersUntilSettled: answerOwedPoolWrites,
    poolDelivery,
    poolUndeliveredBodyIds: () =>
      z
        .array(z.string())
        .parse(callHandle(pool().handle, "undeliveredBodyIds", [])),
    observePoolDelivery: (listener) => {
      const stop = callHandle(pool().handle, "observeBodyDelivery", [listener]);
      if (typeof stop !== "function") {
        throw new Error(
          "expected observeBodyDelivery to return a stop function",
        );
      }
      return () => {
        Reflect.apply(stop, undefined, []);
      };
    },
    computerStopsAnswering: () => {
      computerRef.answers = false;
    },
    computerRefusesNextPlacing: (edit, typed) => {
      computerRef.newerVersions.push({ edit, typed });
    },
    computerMergesBeforeItAnswers: (edit) => {
      const askedAt: number[] = [];
      spy.beforeRecordsAnswer = (lane) => {
        const { doc, guid, position } = computerRef;
        if (lane !== computerRef.lane || doc === null || position === undefined)
          return;
        askedAt.push(position);
        if (askedAt.length > 1) return;
        const before = Y.encodeStateVector(doc);
        edit(bodyOf(doc));
        computerRef.position = position + 1;
        sendUpdate(
          lane,
          guid,
          Y.encodeStateAsUpdate(doc, before),
          computerRef.position,
        );
      };
      return askedAt;
    },
    computerAway: () => {
      const { lane } = computerRef;
      assertTestFixture(lane, "the computer has no lane");
      act(() =>
        lane.callbacks.onConnectionStatus("reconnecting", null, null, null),
      );
    },
    computerComesBack: async (position, autoAnswer) => {
      const { doc, worker } = computerRef;
      const lane =
        computerSession?.bodyLanes.findLast(
          (body) => body.artifactId === artifactId && !body.closed,
        ) ?? computerRef.lane;
      assertTestFixture(lane, "the computer has no lane");
      assertTestFixture(doc, "the computer has not seeded yet");
      assertTestFixture(worker, "the computer has no worker");
      if (computerRef.lane !== lane) {
        computerRef.lane = lane;
        computerRef.taken = 0;
      }
      computerRef.answers = autoAnswer !== false;
      await act(async () => {
        lane.callbacks.onConnectionStatus("open", null, null, null);
        sendDoc(lane, computerRef.guid, doc, { position, receipt: undefined });
        await worker.flush();
      });
      if (autoAnswer !== false) await serveComputer();
    },
    serversRecordWhatArrived: (taken) => {
      const { sessionRecords } = spy;
      const sourceHeld = new Y.Doc();
      Y.applyUpdate(sourceHeld, Y.encodeStateAsUpdate(sourceDoc));
      if (taken === "sent") {
        for (const { update } of source.lane.updates)
          Y.applyUpdate(sourceHeld, update);
      }
      sessionRecords.set(source.guid, Y.snapshot(sourceHeld));
      sourceHeld.destroy();
      if (poolSession !== null) {
        const held = new Y.Doc();
        Y.applyUpdate(held, Y.encodeStateAsUpdate(poolDoc));
        if (taken === "sent")
          for (const { update } of poolSession.lane.updates)
            Y.applyUpdate(held, update);
        sessionRecords.set(poolSession.guid, Y.snapshot(held));
        held.destroy();
      }
      if (computerRef.doc !== null)
        sessionRecords.set(computerRef.guid, Y.snapshot(computerRef.doc));
    },
    poolSaved: () => paragraphTexts(bodyOf(poolDoc)),
    serversTookPoolOnlyUpTo: (update) => {
      if (poolSession === null) throw new Error("expected a pool session");
      const taken = new Y.Doc();
      Y.applyUpdate(taken, update);
      spy.sessionRecords.set(poolSession.guid, Y.snapshot(taken));
      taken.destroy();
    },
    computerCouldNotReadRecords: ({ askAgain, of }) => {
      let only: ReadonlySet<string> | null = null;
      if (of === "first-computer") {
        only = new Set([source.guid]);
      } else if (of === "pool") {
        assertTestFixture(poolSession, "the pool has no session");
        only = new Set([poolSession.guid]);
      } else if (of === "computer") {
        assertTestFixture(computerRef.doc, "the computer has not seeded yet");
        only = new Set([computerRef.guid]);
      }
      spy.unreadRecords = { askAgain, only };
    },
    computerReadsRecordsAgain: () => {
      spy.unreadRecords = null;
    },
    anotherComputerSeeds: async (seed) => {
      const index = spy.sessions.length;
      const next = await openHost("host-c", index, `${name}-third`);
      const doc = served(base + 23, seed.paragraphs, seed.makeBody);
      computerSession = next.session;
      computerRef.doc = doc;
      computerRef.lane = next.lane;
      computerRef.worker = next.worker;
      computerRef.epoch = next.epoch;
      computerRef.guid = next.guid;
      computerRef.taken = 0;
      computerRef.answers = true;
      computerRef.position = seed.position;
      await seed.beforeSeed?.({ lane: next.lane, guid: next.guid });
      await act(async () => {
        sendDoc(next.lane, next.guid, doc, {
          position: seed.position,
          receipt: undefined,
        });
        await next.worker.flush();
      });
      await serveComputer();
    },
    computerServesNewDocument: async (seed) => {
      const { lane, worker } = computerRef;
      assertTestFixture(lane, "the computer has no lane");
      assertTestFixture(worker, "the computer has no worker");
      const sessionsBefore = spy.sessions.length;
      const nextGuid = `${computerRef.guid}-next`;
      const doc = served(base + 19, seed.paragraphs, undefined);
      computerRef.doc = doc;
      computerRef.guid = nextGuid;
      computerRef.taken = lane.updates.length;
      computerRef.answers = true;
      computerRef.position = seed.position;
      await act(async () => {
        sendDoc(lane, nextGuid, doc, {
          position: seed.position,
          receipt: undefined,
        });
        await worker.flush();
      });
      if (spy.sessions.length > sessionsBefore) {
        const index = spy.sessions.length - 1;
        const next = await openHost(
          "host-b",
          index,
          `${name}-newdoc-${String(index)}`,
        );
        computerSession = next.session;
        computerRef.lane = next.lane;
        computerRef.worker = next.worker;
        computerRef.epoch = next.epoch;
        computerRef.guid = nextGuid;
        computerRef.taken = 0;
        await act(async () => {
          sendDoc(next.lane, nextGuid, doc, {
            position: seed.position,
            receipt: undefined,
          });
          await next.worker.flush();
        });
      }
      await serveComputer();
      return nextGuid;
    },
    computerStatesPosition: async (position) => {
      const { doc, lane, worker } = computerRef;
      assertTestFixture(doc, "the computer has not seeded yet");
      assertTestFixture(lane, "the computer has no lane");
      assertTestFixture(worker, "the computer has no worker");
      computerRef.position = position;
      await act(async () => {
        sendUpdate(lane, computerRef.guid, new Uint8Array([0, 0]), position);
        await worker.flush();
      });
      await serveComputer();
    },
    poolSavedUpdate: () => Y.encodeStateAsUpdate(poolDoc),
    poolReseedsWhileTyping: async (typedWhileReseeding, reseedOptions) => {
      const currentPool = pool();
      const nextGuid = currentPool.guid;
      let seedDoc = poolDoc;
      if (reseedOptions.seedUpdate !== undefined) {
        seedDoc = new Y.Doc();
        onTestFinished(() => seedDoc.destroy());
        Y.applyUpdate(seedDoc, reseedOptions.seedUpdate);
      }
      let caught = false;
      const release = currentPool.worker.holdWorkerMessages((message) => {
        const match = z
          .object({
            frame: z.literal("result"),
            result: z.object({
              outcome: z.literal("ok"),
              value: z.object({
                docGuid: z.literal(nextGuid),
                update: z.custom((value) => ArrayBuffer.isView(value)),
              }),
            }),
          })
          .safeParse(message);
        if (match.success) caught = true;
        return match.success;
      });
      await act(async () => {
        sendDoc(currentPool.lane, nextGuid, seedDoc, {
          position: reseedOptions.position ?? 70,
          receipt: undefined,
        });
        await currentPool.worker.flush();
      });
      await waitFor(() => expect(caught).toBe(true));
      for (const edit of typedWhileReseeding) {
        act(() => edit(shownFragment()));
        await act(async () => {
          await currentPool.worker.flush();
        });
      }
      await act(async () => {
        release();
        await currentPool.worker.flush();
      });
      await flushAll();
      // The editor mounts on the document the pool sent again.
      tile.rebindHandoff();
    },
    computerSavedUpdate: () => {
      assertTestFixture(computerRef.doc, "the computer has not seeded yet");
      return Y.encodeStateAsUpdate(computerRef.doc);
    },
    computerSaved: () => {
      assertTestFixture(computerRef.doc, "the computer has not seeded yet");
      return paragraphTexts(bodyOf(computerRef.doc));
    },
    closeTile: () => {
      tileClosed.now = true;
      tile.release();
      tile.release = () => {};
      tile.handle = null;
      releaseCompanionLease();
      releaseCompanionLease = () => {};
    },
    openTile: async () => {
      tileClosed.now = false;
      followTile();
      // A tile that opens again asks the server for the body again, and the
      // server answers a new subscription with its copy.
      const { lane: lastLane, doc, worker } = computerRef;
      assertTestFixture(lastLane, "the server has no lane");
      assertTestFixture(doc, "the server has no copy");
      assertTestFixture(worker, "the server has no worker");
      const session = spy.sessions.at(-1);
      assertTestFixture(session, "the second pool has no session");
      const freshLane = () =>
        session.bodyLanes.find(
          (lane) =>
            lane.artifactId === artifactId &&
            lane.authorityEpoch === computerRef.epoch &&
            !lane.closed &&
            lane !== lastLane,
        );
      if (lastLane.closed) {
        await waitFor(() => expect(freshLane()).toBeDefined());
        const reopened = freshLane();
        assertTestFixture(reopened, "expected the reopened body lane");
        computerRef.lane = reopened;
        computerRef.taken = 0;
        await act(async () => {
          sendDoc(reopened, computerRef.guid, doc, {
            position: computerRef.position,
            receipt: undefined,
          });
          await worker.flush();
        });
      }
      await serveComputer();
    },
    secondPoolSeeds: async (seed, position) => {
      const next = await openHost(POOL_HOST_ID, 3, `${name}-pool-2`);
      await seedSecondPool(next, seed, position);
    },
    workerFatals,
    replacementPoolSeeds: async (sessionsBefore, paragraphs, position) => {
      const seeds = await replacementPoolOpens(sessionsBefore);
      await seeds(paragraphs, position);
    },
    replacementPoolOpens,
    keepComputerDocument: () => {
      const { doc, guid } = computerRef;
      assertTestFixture(doc, "the computer has not seeded yet");
      return {
        serveAgain: async (position) => {
          const index = spy.sessions.length;
          const session = spy.sessions.at(-1);
          const { lane } = computerRef;
          assertTestFixture(session, "expected the pool's session");
          assertTestFixture(lane, "expected the pool's lane");
          await failPool(session, lane);
          const next = await openHost("host-a", index, `${name}-again`);
          computerSession = next.session;
          Object.assign(computerRef, {
            doc,
            guid,
            lane: next.lane,
            worker: next.worker,
            epoch: next.epoch,
            taken: 0,
            answers: true,
            position,
          });
          await act(async () => {
            sendDoc(next.lane, guid, doc, { position, receipt: undefined });
            await next.worker.flush();
          });
          await serveComputer();
        },
      };
    },
    holdSecondPoolAnswer: () => {
      secondPoolAnswers = false;
    },
    answerCurrentServer: async () => {
      const { lane, doc, worker } = computerRef;
      assertTestFixture(lane, "expected the current server lane");
      assertTestFixture(doc, "expected the current server document");
      assertTestFixture(worker, "expected the current server worker");
      computerRef.answers = true;
      await act(async () => {
        sendAck(lane, computerRef.guid, doc, undefined);
        await worker.flush();
      });
      await serveComputer();
    },
    sameComputerAnswers: async () => {
      await waitFor(() =>
        expect(source.lane.updates.length).toBeGreaterThan(sourceTaken),
      );
      const writes = source.lane.updates.slice(sourceTaken);
      for (const { update } of writes) {
        Y.applyUpdate(sourceDoc, update);
        confirmedSourceUpdates.push(update);
      }
      sourceTaken = source.lane.updates.length;
      await act(async () => {
        sendAck(source.lane, source.guid, sourceDoc, undefined);
        await source.worker.flush();
      });
      await flushAll();
    },
    poolEndsDocument: async () => {
      const { lane, worker } = pool();
      refuseBodyLane(lane);
      await act(async () => worker.flush());
      await flushAll();
    },
    reopenTileAsItsEditorMounts: () => {
      tileClosed.now = false;
      mountsAsTheTile.now = true;
      followTile();
    },
    poolServesAgain: async (position) => {
      const current = pool();
      await flushAll();
      const reopened = current.session.bodyLanes.findLast(
        (lane) =>
          lane.artifactId === artifactId &&
          !lane.closed &&
          lane !== current.lane,
      );
      if (reopened === undefined) return false;
      poolSession = { ...current, lane: reopened };
      poolTaken = 0;
      await act(async () => {
        sendDoc(reopened, current.guid, poolDoc, {
          position,
          receipt: undefined,
        });
        await current.worker.flush();
      });
      await flushAll();
      return true;
    },
    poolServesAgainRebuilt: async (position) => {
      const current = pool();
      await flushAll();
      const reopened = current.session.bodyLanes.findLast(
        (lane) =>
          lane.artifactId === artifactId &&
          !lane.closed &&
          lane !== current.lane,
      );
      if (reopened === undefined) return false;
      const guid = `${current.guid}-rebuilt`;
      // Built from the saved content under a client id nobody held before,
      // another one for each rebuild.
      rebuilds += 1;
      poolDoc = served(
        base + 30 + rebuilds,
        paragraphTexts(bodyOf(poolDoc)),
        undefined,
      );
      const sessionsBefore = spy.sessions.length;
      await act(async () => {
        sendDoc(reopened, guid, poolDoc, { position, receipt: undefined });
        await current.worker.flush();
      });
      await flushAll();
      await waitFor(() =>
        expect(spy.sessions.length).toBeGreaterThan(sessionsBefore),
      );
      const next = await openHost(POOL_HOST_ID, sessionsBefore, current.epoch);
      poolSession = { ...next, guid };
      poolTaken = 0;
      await act(async () => {
        sendDoc(next.lane, guid, poolDoc, { position, receipt: undefined });
        await next.worker.flush();
      });
      await flushAll();
      return true;
    },
    poolConnectionDrops: async () => {
      const { session, lane } = pool();
      act(() => {
        if (!lane.closed)
          lane.callbacks.onConnectionStatus("reconnecting", null, null, null);
        session.state.onConnectionStatus("reconnecting", null, null, null);
        session.status.onConnectionStatus("reconnecting", null, null, null);
      });
      await flushAll();
    },
    poolConnectionComesBack: async () => {
      const { session, epoch } = pool();
      act(() => {
        session.status.onConnectionStatus("open", null, null, null);
        session.state.onConnectionStatus("open", null, null, null);
        session.status.onSnapshot(statusSnapshot(epoch), true);
        session.state.onSnapshot(stateSnapshot(epoch));
      });
      await flushAll();
    },
    poolSubscriptionReturns: async (position) => {
      const current = pool();
      poolTaken = current.lane.updates.length;
      act(() =>
        current.lane.callbacks.onConnectionStatus("open", null, null, null),
      );
      await act(async () => {
        sendDoc(current.lane, current.guid, poolDoc, {
          position,
          receipt: undefined,
        });
        await current.worker.flush();
      });
      await flushAll();
    },
    poolSavesWithoutAnswering: async () => {
      await waitFor(() =>
        expect(pool().lane.updates.length).toBeGreaterThan(poolTaken),
      );
      for (const { update } of pool().lane.updates.slice(poolTaken))
        Y.applyUpdate(poolDoc, update);
      poolTaken = pool().lane.updates.length;
    },
    poolWriteSizes: () =>
      pool().lane.updates.map(({ update }) => update.byteLength),
    poolWriteStatements: () =>
      pool().lane.updates.map(({ placed }) => placed !== null),
    writeStatements: () => {
      const read = (lane: CapturedPoolBodyLane | null) =>
        (lane?.updates ?? []).map(({ update, placed }) => ({
          bytes: update.byteLength,
          placed:
            placed === null
              ? null
              : Object.fromEntries(
                  placed.sessions.map(({ docGuid, snapshotBase64 }) => [
                    docGuid,
                    Array.from(
                      Y.decodeSnapshot(
                        decodeBase64(snapshotBase64),
                      ).sv.values(),
                    ).reduce((sum, clock) => sum + clock, 0),
                  ]),
                ),
        }));
      return {
        pool: read(poolSession === null ? null : poolSession.lane),
        computer: read(computerRef.lane),
      };
    },
    poolEndsNewestSubscription: async () => {
      const current = pool();
      const newest = current.session.bodyLanes.findLast(
        (lane) => lane.artifactId === artifactId && !lane.closed,
      );
      assertTestFixture(newest, "the window has no open subscription");
      refuseBodyLane(newest);
      await act(async () => current.worker.flush());
      await flushAll();
    },
    sameComputerAway: () =>
      act(() =>
        source.lane.callbacks.onConnectionStatus(
          "reconnecting",
          null,
          null,
          null,
        ),
      ),
    sameServerComesBack: async () => {
      act(() =>
        source.lane.callbacks.onConnectionStatus("open", null, null, null),
      );
      await act(async () => {
        sendDoc(source.lane, source.guid, sourceDoc, {
          position: 71,
          receipt: undefined,
        });
        await source.worker.flush();
      });
      await flushAll();
    },
    sameComputerReturns: async (
      paragraphs,
      epoch,
      catchUpOrder,
      answerSuccessor,
    ) => {
      const nextEpoch = epoch === "new" ? `${source.epoch}-2` : source.epoch;
      const oldLane = source.session.bodyLanes.findLast(
        (lane) => lane.artifactId === artifactId && !lane.closed,
      );
      assertTestFixture(oldLane, "expected the computer's outgoing body lane");
      const returned = served(
        base + 4,
        paragraphs,
        makeBodyFromUpdate(sourceBaseUpdate),
      );
      returnedComputerSeedUpdate = Y.encodeStateAsUpdate(returned);
      const returnedGuid = `${source.guid}-2`;
      if (epoch === "new") {
        act(() => {
          source.session.status.onSnapshot(statusSnapshot(nextEpoch), true);
          source.session.state.onSnapshot(stateSnapshot(nextEpoch));
        });
      } else {
        act(() =>
          oldLane.callbacks.onConnectionStatus("open", null, null, null),
        );
        sendDoc(oldLane, returnedGuid, returned, {
          position: undefined,
          receipt: undefined,
        });
        await source.worker.flush();
      }
      const next = await openHost("host-a", 1, nextEpoch);
      computerSession = next.session;
      computerRef.doc = returned;
      computerRef.lane = next.lane;
      computerRef.worker = next.worker;
      computerRef.epoch = nextEpoch;
      computerRef.guid = returnedGuid;
      computerRef.taken = 0;
      computerRef.answers = answerSuccessor;
      computerRef.position = undefined;
      await act(async () => {
        sendDoc(next.lane, returnedGuid, returned, {
          position: undefined,
          receipt: undefined,
        });
        if (catchUpOrder === "before-first-proof-read") {
          const update = confirmedSourceUpdates.at(0);
          assertTestFixture(update, "expected a previously confirmed edit");
          Y.applyUpdate(returned, update);
          sendUpdate(next.lane, returnedGuid, update, undefined);
        }
        await next.worker.flush();
      });
      await serveComputer();
    },
    computerWriteUpdates: () => {
      const lane = computerRef.lane;
      assertTestFixture(lane, "the computer has no body lane");
      return lane.updates.map(({ update }) => update.slice());
    },
    computerSeedUpdate: () => {
      assertTestFixture(
        returnedComputerSeedUpdate,
        "the returning computer has no captured seed",
      );
      return returnedComputerSeedUpdate.slice();
    },
    confirmedSourceUpdate: () => {
      const update = confirmedSourceUpdates.at(0);
      assertTestFixture(update, "the original computer has no confirmed edit");
      return update.slice();
    },
    computerReplayLastWriteAndAcknowledge: async () => {
      const { doc, lane, worker } = computerRef;
      assertTestFixture(doc, "the computer has no saved copy");
      assertTestFixture(lane, "the computer has no body lane");
      assertTestFixture(worker, "the computer has no worker");
      const update = lane.updates.at(-1)?.update;
      assertTestFixture(update, "the successor has no observed body update");
      Y.applyUpdate(doc, update);
      await act(async () => {
        sendAck(lane, computerRef.guid, doc, undefined);
        await worker.flush();
      });
      successorAcks += 1;
      await serveComputer();
    },
    successorAcknowledgementCount: () => successorAcks,
    sameComputerPublishesConfirmedEdit: async () => {
      const update = confirmedSourceUpdates.at(0);
      assertTestFixture(update, "expected a previously confirmed edit");
      const { doc, lane, worker } = computerRef;
      assertTestFixture(doc, "the computer has no saved copy");
      assertTestFixture(lane, "the computer has no body lane");
      assertTestFixture(worker, "the computer has no worker");
      Y.applyUpdate(doc, update);
      await act(async () => {
        sendUpdate(lane, computerRef.guid, update, undefined);
        await worker.flush();
      });
      await serveComputer();
    },
    poolLeaves: async () => {
      const { session, lane, handle } = pool();
      await failPool(session, lane);
      expect(handle.store.getState().poolTaskStatus).toBe("failed");
    },
    beginComputerReturn: async () => {
      setTestEffectiveHost("host-a", true);
      await waitFor(() => expect(spy.sessions).toHaveLength(3));
    },
    abandonComputerReturn: async () => {
      setTestEffectiveHost(POOL_HOST_ID, true);
      await waitFor(() =>
        expect(
          controller.readEntryStatusForTests(epicId)?.hasPendingSuccessor,
        ).toBe(false),
      );
      await flushAll();
    },
    sealPool: async () => {
      const { lane, guid, worker, handle } = pool();
      await act(async () => {
        sendDoc(lane, guid, poolDoc, {
          position: 72,
          receipt: undefined,
          readOnly: true,
        });
        await worker.flush();
      });
      await waitFor(() =>
        expect(
          handle.store.getState().artifactRooms.readOnlyByArtifactId?.[
            artifactId
          ],
        ).toBe(true),
      );
    },
    poolRevokesAccess: async () => {
      const { session, handle, epoch, worker } = pool();
      assertPoolTaskLanes(session, "expected the pool task lanes");
      const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
        kind: "permissionChanged",
        hasBinaryPayload: false,
        authorityEpoch: epoch,
        securityEpoch: 2,
        permissionRole: null,
      });
      if (frame.kind !== "permissionChanged")
        throw new Error("expected permission change");
      await act(async () => {
        session.status.onTransition(frame, true);
        await worker.flush();
      });
      await waitFor(() =>
        expect(handle.store.getState().accessLost).toBe(true),
      );
    },
    computerSeeds: async (seed) => {
      const computer = await openHost(
        "host-a",
        // Each rebuilt document made the app open a session of its own for it.
        (startsOnPool ? 1 : 2) + rebuilds,
        `${name}-computer`,
      );
      computerSession = computer.session;
      const seedCompanion = await prepareCompanionSeed(
        computer,
        seed.companionParagraphs ?? options.companionParagraphs,
        base + 11,
        false,
      );
      const doc = served(base + 3, seed.paragraphs, seed.makeBody);
      computerRef.doc = doc;
      computerRef.lane = computer.lane;
      computerRef.worker = computer.worker;
      computerRef.epoch = computer.epoch;
      computerRef.guid = computer.guid;
      computerRef.position = seed.position;
      let seedLane = computer.lane;
      let seedGuid = computer.guid;
      if (seed.beforeSeed !== undefined) {
        const selected = await seed.beforeSeed({
          lane: seedLane,
          guid: seedGuid,
        });
        seedLane = selected.lane;
        seedGuid = selected.guid;
        computerRef.lane = seedLane;
        computerRef.guid = seedGuid;
      }
      if (seed.typedBeforeSeed !== undefined) {
        seed.typedBeforeSeed(shownFragment());
        await flushAll();
      }
      await act(async () => {
        sendDoc(seedLane, seedGuid, doc, {
          position: seed.position,
          receipt: poolCoverage(seed.receipt),
          ...(seed.readOnly === undefined ? {} : { readOnly: true }),
        });
        seedCompanion();
        await computer.worker.flush();
        seed.afterSeedBeforeReact?.(computer.handle);
      });
      await serveComputer();
    },
    computerRevokesAccess: async () => {
      const session = computerSession;
      assertTestFixture(session, "expected the computer task session");
      assertPoolTaskLanes(session, "expected the computer task lanes");
      const active = registry.peek(epicId);
      assertTestFixture(active, "expected the active computer");
      const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
        kind: "permissionChanged",
        hasBinaryPayload: false,
        authorityEpoch: computerRef.epoch,
        securityEpoch: 2,
        permissionRole: null,
      });
      if (frame.kind !== "permissionChanged")
        throw new Error("expected permission change");
      act(() => session.status.onTransition(frame, true));
      await flushAll();
      await waitFor(() =>
        expect(active.store.getState().accessLost).toBe(true),
      );
    },
    sourceRevokesAccess: revokeSourceAccess,
    sourceRestoresAccess: async () => {
      const priorLanes = source.session.bodyLanes.length;
      await regrantSourceAccess();
      const findReopenedLane = () =>
        source.session.bodyLanes
          .slice(priorLanes)
          .findLast((lane) => lane.artifactId === artifactId && !lane.closed) ??
        source.session.bodyLanes.findLast(
          (lane) => lane.artifactId === artifactId && !lane.closed,
        );
      await waitFor(() => expect(findReopenedLane()).toBeDefined());
      const lane = findReopenedLane();
      assertTestFixture(lane, "expected reopened source body lane");
      await act(async () => {
        sendDoc(lane, source.guid, sourceDoc, {
          position: options.sourcePosition,
          receipt: undefined,
        });
        await source.worker.flush();
      });
      await flushAll();
    },
    restartComputer: async (seed) => {
      const nextEpoch = `${name}-computer-restart`;
      act(() => {
        source.session.status.onSnapshot(statusSnapshot(nextEpoch), true);
      });
      await serveFrom("host-a", nextEpoch, seed);
    },
    otherComputerSeeds: (seed) => serveFrom("host-b", `${name}-other`, seed),
    newPoolSeeds: async (seed) => {
      const old = pool();
      const nextEpoch = `${name}-pool-new`;
      act(() => {
        old.session.status.onSnapshot(statusSnapshot(nextEpoch), true);
      });
      const next = await openHost(POOL_HOST_ID, 2, nextEpoch);
      const doc = served(base + 6, seed.paragraphs, undefined);
      computerRef.doc = doc;
      computerRef.lane = next.lane;
      computerRef.worker = next.worker;
      computerRef.epoch = next.epoch;
      computerRef.guid = next.guid;
      await act(async () => {
        sendDoc(next.lane, next.guid, doc, {
          position: seed.position,
          receipt: poolCoverage(seed.receipt),
        });
        await next.worker.flush();
      });
      await serveComputer();
    },
    computerEdits: async (edit, position, delivery) => {
      const { doc, lane, worker } = computerRef;
      assertTestFixture(doc, "the computer has not seeded yet");
      assertTestFixture(lane, "the computer has no lane");
      assertTestFixture(worker, "the computer has no worker");
      const before = Y.encodeStateVector(doc);
      edit(bodyOf(doc));
      const update = Y.encodeStateAsUpdate(doc, before);
      if (delivery === "now") {
        await act(async () => {
          sendUpdate(lane, computerRef.guid, update, position);
          await worker.flush();
        });
        await serveComputer();
      } else {
        act(() => sendUpdate(lane, computerRef.guid, update, position));
      }
    },
    drive: async () => {
      await serveComputer();
    },
    snapshot,
    reaches: async (goal) => {
      await waitFor(
        async () => {
          await serveComputer();
          const now = snapshot();
          const arranged = (texts: readonly string[] | null) =>
            goal.order === "exact" || texts === null
              ? texts
              : [...texts].sort();
          const wanted = arranged(goal.text);
          expect({
            ...now,
            shown: arranged(now.shown),
            computer: arranged(now.computer),
          }).toMatchObject({
            shown: wanted,
            computer: wanted,
            held: null,
            unsynced: false,
            retained: 0,
            carrySources: 0,
          });
        },
        { timeout: 4000 },
      );
    },
  };
}

/** How many times `word` appears across the paragraphs. */
export function occurrences(texts: readonly string[], word: string): number {
  return texts.join(" ").split(word).length - 1;
}
