// @vitest-environment node
import { globSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  bypass,
  breakRequirement,
  callsOf,
  importsName,
  mutateGuard,
  nearestNamed,
  onlyThrough,
  parse,
  scanSource,
  walk,
  type Requirement,
  type Site,
} from "./wake-release-scan-engine";

/**
 * Every effect that follows a sandbox wake must be released by the proof of
 * that wake (`releaseSandboxAction` and the gates built on it), in the same
 * function, before it happens, and only on a gate YES. The engine reads the
 * AST of the real sources, so deleting a gate call, inverting it, or adding
 * `|| true` fails here even when the gate is still imported.
 *
 * A sink that is not registered below, and not classified as unrelated, fails
 * as well: a new place that sends, mints a tile or opens a terminal cannot be
 * added without saying which gate guards it.
 */

// Vitest runs from clients/gui-app, so the clients root is its parent.
const CLIENTS = resolve(process.cwd(), "..");
const read = (file: string): string =>
  readFileSync(join(CLIENTS, file), "utf8");

const SANDBOX_SENDS =
  "gui-app/src/components/sandboxes/pending-sandbox-sends.tsx";
const STAGED_SEND =
  "gui-app/src/components/composer/use-staged-sandbox-send.tsx";
const STAGED_RUN = "gui-app/src/lib/sandboxes/staged-sandbox-run.ts";
const POOL = "gui-app/src/lib/sandboxes/pool-sandbox-start.ts";
const TERMINALS_SUBPAGE =
  "gui-app/src/lib/commands/sources/open/terminals-subpage.ts";
const LANDING_COMPOSER =
  "gui-app/src/components/home/composer/landing-composer.tsx";
const LANDING_PANEL =
  "gui-app/src/components/home/terminal-panel/landing-terminal-panel.tsx";
const LANDING_STORE = "gui-app/src/stores/home/landing-panel-store.ts";
const CHAT_STORE = "gui-app/src/stores/chats/chat-session-store.ts";
const DISPATCH = "gui-app/src/lib/sandboxes/pending-sandbox-dispatch.ts";
const SEND_STORE = "gui-app/src/stores/sandboxes/pending-sandbox-send-store.ts";
const PENDING_STAGE_STORAGE =
  "gui-app/src/lib/sandboxes/pending-stage-storage.ts";
const CHAT_MUTATIONS = "gui-app/src/hooks/epic/use-epic-chat-mutations.ts";
const CLI_SANDBOX = "traycer-cli/src/internal/task-sandbox.ts";
const CLI_PLACEMENT = "traycer-cli/src/internal/task-placement.ts";

const CONTROL = "shared/host-client/sandbox-control.ts";
const BRIDGES = [
  "shared/platform/runner-host.ts",
  "desktop/src/renderer-shell/desktop-runner-host.ts",
  "desktop/src/electron-preload/auth-bridge.ts",
];

function wakeContract(source: ts.SourceFile) {
  const hiddenArguments: string[] = [];
  const transportFlags: string[] = [];
  const cancellation: boolean[] = [];
  const optIns: string[] = [];
  walk(source, (node) => {
    if (
      ts.isParameter(node) &&
      node.type &&
      ts.isUnionTypeNode(node.type) &&
      node.type.types.some((type) => type.kind === ts.SyntaxKind.VoidKeyword)
    )
      hiddenArguments.push(node.name.getText(source));
    if (
      ts.isIdentifier(node) &&
      node.text === ["supports", "CapacityWait"].join("")
    )
      transportFlags.push(node.text);
    if (
      ts.isMethodSignature(node) &&
      node.name.getText(source) === "cancelSandboxWake"
    )
      cancellation.push(!node.questionToken);
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText(source) === "waitForCapacity" &&
      node.initializer
    )
      optIns.push(node.initializer.getText(source).replace(/\s+/g, " "));
  });
  return { hiddenArguments, transportFlags, cancellation, optIns };
}

describe("capacity waiting on the packaged clients", () => {
  it.each([
    ...BRIDGES,
    CONTROL,
    STAGED_SEND,
    STAGED_RUN,
    LANDING_STORE,
    CLI_SANDBOX,
    "gui-app/src/lib/auth/auth-service.ts",
    "gui-app/src/lib/sandboxes/sandbox-wake.ts",
    "gui-app/src/hooks/sandboxes/use-sandbox-list-query.ts",
    "gui-app/src/stores/composer/staged-sandbox-store.ts",
    "gui-app/src/lib/commands/sources/open/__tests__/open-subpages.test.tsx",
    "shared/host-client/mock/mock-runner-host.ts",
    "mobile/src/mobile-runner-host.ts",
  ])("requires explicit arguments and no transport flag in %s", (file) => {
    const contract = wakeContract(parse(read(file), file));
    expect(contract.hiddenArguments).toEqual([]);
    expect(contract.transportFlags).toEqual([]);
    if (BRIDGES.includes(file)) expect(contract.cancellation).toEqual([true]);
  });

  it("distinguishes a callback return from an omitted argument", () => {
    const fixture = parse(
      "type F = (hidden: boolean | " +
        "void, prepare: () => void | boolean) => void",
      "fixture.ts",
    );
    expect(wakeContract(fixture).hiddenArguments).toEqual(["hidden"]);
  });

  it("requires the person and the advertised row, excluding creation", () => {
    const { optIns } = wakeContract(parse(read(CONTROL), CONTROL));
    expect(optIns).toEqual([
      'deps.initiator === "user" && initial.capacityWaitSupported === true && initial.state !== "creating"',
    ]);
  });
});

/** The deferred landing terminal passes the stage's release as the third argument. */
const RELEASE_ARGUMENT = { index: 2, pattern: /^release$/ } as const;

const SITES: readonly Site[] = [
  // Create chat: both claims, after the upload, at the transport's issue boundary.
  {
    file: SANDBOX_SENDS,
    fn: "create",
    sink: "createSandboxChat",
    form: "arg-call",
    gates: ["wakeCurrent"],
  },
  {
    file: SANDBOX_SENDS,
    fn: "createSandboxChat",
    sink: "createChat",
    form: "arg-value",
    gates: ["issueCurrent"],
  },
  {
    file: SANDBOX_SENDS,
    fn: "useDispatchWakeCurrent",
    sink: "usePendingWakeAuthority",
    form: "arg-call",
    gates: ["dispatchClaimCurrent"],
    exactArg: {
      index: 3,
      text: "(auth) => handoffRelease?.() !== false && dispatchClaimCurrent(send, auth, handoffWakeId, retry)",
    },
  },
  // An existing chat's message, through `sendAction`.
  {
    file: SANDBOX_SENDS,
    fn: "PendingMessageDispatchSession",
    sink: "sendPendingMessage",
    form: "scoped",
    gates: ["dispatchIsCurrent"],
  },
  {
    file: SANDBOX_SENDS,
    fn: "sendPendingMessage",
    sink: "sendSeededUserMessage",
    form: "arg-value",
    gates: ["dispatchIsCurrent"],
  },
  // Retry: accepted only through its beforePublish, and its wake only on a proof.
  {
    file: SANDBOX_SENDS,
    fn: "PendingDispatchItem",
    sink: "requestDispatchRetry",
    form: "arg-call",
    gates: ["beginDispatchWake"],
  },
  {
    file: SANDBOX_SENDS,
    fn: "wake",
    sink: "startSandboxWake",
    form: "early",
    gates: ["canIssueRetryWake"],
  },
  {
    file: SANDBOX_SENDS,
    fn: "askMarkedRecord",
    sink: "wakeMarkedClaim",
    form: "scoped",
    gates: ["canIssueRetryWake"],
  },
  {
    file: SANDBOX_SENDS,
    fn: "usePendingDispatchLifecycle",
    sink: "startSandboxWake",
    form: "early",
    gates: ["canIssueRetryWake"],
    after: { call: "holdObservation" },
  },
  {
    file: SEND_STORE,
    fn: "requestDispatchRetry",
    sink: "requestPendingDispatchRetry",
    form: "arg-value",
    gates: ["beforePublish"],
  },
  {
    file: DISPATCH,
    fn: "retryMarkedPendingDispatch",
    sink: "retry",
    receiver: /^proof$/,
    form: "stmt-before",
    gates: ["beforeRetry"],
  },
  {
    file: SEND_STORE,
    fn: "dispatchEvent",
    sink: "set",
    argsMatch: /retryHandledId:\s*ack/,
    form: "stmt-before",
    gates: ["beforeRetry"],
    branchOn: ["ack"],
  },
  // The pending line's terminal: the mint, and the click that leads to it.
  {
    file: SANDBOX_SENDS,
    fn: "open",
    sink: "mintPendingSandboxTerminalTile",
    form: "early",
    gates: ["terminalCurrent"],
  },
  {
    file: SANDBOX_SENDS,
    fn: "openTerminal",
    sink: "open",
    form: "scoped",
    gates: ["terminalCurrent"],
  },
  // Staged Send and draft Send: the submit, and the effect that issues it.
  {
    file: STAGED_SEND,
    fn: "issueResubmit",
    sink: "submit",
    form: "arg-call",
    gates: ["issueCurrent"],
  },
  {
    // The third argument is the issue callback itself, nothing standing in for it.
    file: STAGED_SEND,
    fn: "issueResubmit",
    sink: "submit",
    form: "arg-value",
    gates: ["issueCurrent"],
    exactArg: { index: 2, text: "issueCurrent" },
  },
  {
    file: STAGED_SEND,
    fn: "issueResubmit",
    sink: "submit",
    form: "early",
    gates: ["release"],
    // A stage with no release is an ordinary Create: there is no wake to prove.
    applicable: ["release"],
  },
  {
    file: STAGED_SEND,
    fn: "useStagedSandboxHandoff",
    sink: "finishDraftPreparation",
    form: "early",
    gates: ["stagedReleaseCurrent"],
  },
  {
    file: STAGED_SEND,
    fn: "useStagedSandboxHandoff",
    sink: "issueResubmit",
    form: "early",
    gates: ["stagedReleaseCurrent"],
  },
  {
    // After the stage is marked in use, the open itself sits in the check.
    file: STAGED_SEND,
    fn: "onOpenTerminal",
    sink: "open",
    receiver: /^terminal$/,
    after: { call: "markStagedSandboxInUse" },
    form: "scoped",
    gates: ["release"],
  },
  {
    file: STAGED_SEND,
    fn: "openLandingStagedTerminal",
    sink: "requestTerminal",
    form: "early",
    gates: ["release", "stagedReleaseCurrent"],
    // The last check comes after the pin is set, not only before it.
    after: { call: "setSelection" },
    argFrom: RELEASE_ARGUMENT,
  },
  // The run's handoff to the landing composer and to the deferred terminal.
  {
    file: STAGED_RUN,
    fn: "finishConfiguredStage",
    sink: "handOff",
    form: "early",
    gates: ["release"],
  },
  {
    file: STAGED_RUN,
    fn: "handOff",
    sink: "setSelection",
    form: "scoped",
    gates: ["release"],
  },
  {
    file: STAGED_RUN,
    fn: "handOff",
    sink: "requestTerminal",
    form: "early",
    gates: ["release"],
    argFrom: RELEASE_ARGUMENT,
  },
  {
    file: LANDING_COMPOSER,
    // `prepareSandboxHandoff` is a `useCallback` body, so it has no name of its own.
    fn: "ComputerLandingComposer",
    sink: "requestTerminal",
    form: "arg-value",
    gates: ["release"],
    argFrom: RELEASE_ARGUMENT,
  },
  {
    file: LANDING_PANEL,
    fn: "LandingTerminalPanel",
    sink: "createTerminalTab",
    argsMatch: /launchWorkspacePath: null/,
    form: "early",
    gates: ["release"],
  },
  // Pool: the composer's onReady after a wake, and the fresh/legacy path.
  {
    file: POOL,
    fn: "captureWakeHandoff",
    sink: "onReady",
    form: "scoped",
    gates: ["releaseSandboxAction"],
  },
  {
    file: POOL,
    fn: "finishPoolSandboxStart",
    sink: "onReady",
    form: "scoped",
    gates: ["connectionOnly"],
    ordinary:
      "a fresh Create, or an already-running legacy host, has no wake to prove: needsOnlyConnection",
  },
  // The command palette's workspace launch on a woken sandbox.
  {
    file: TERMINALS_SUBPAGE,
    fn: "run",
    sink: "openTileIntoTargetGroup",
    form: "early",
    gates: ["releaseSandboxAction"],
    // A launch with no wake (a host the person simply picked) has nothing to prove.
    applicable: ["wake"],
  },
  {
    file: TERMINALS_SUBPAGE,
    fn: "run",
    sink: "mintNewEpicTerminalTile",
    form: "early",
    gates: ["releaseSandboxAction"],
    applicable: ["wake"],
  },
  // Existing-message dispatch: the chat store re-asks the owner at every step.
  {
    // The guarded frame is what reaches the client, after the last check,
    // which comes after the optimistic writes (`input.set`).
    file: CHAT_STORE,
    fn: "sendAction",
    sink: "sendAction",
    receiver: /^client$/,
    argsMatch: /^frame$/,
    form: "early",
    gates: ["dispatchIsCurrent"],
    after: { call: "set", receiver: /^input$/ },
  },
  {
    file: CHAT_STORE,
    fn: "sendAction",
    sink: "guardHostDispatch",
    form: "arg-value",
    gates: ["dispatchIsCurrent"],
  },
  // The create's transport check rides a guarded signal built on the issue callback.
  {
    file: CHAT_MUTATIONS,
    fn: "dispatchSignalFor",
    sink: "guardHostDispatch",
    form: "arg-call",
    gates: ["issueCurrent"],
    exactArg: { index: 1, text: "() => issueCurrent(client)" },
  },
  {
    file: CHAT_MUTATIONS,
    fn: "resolveResponse",
    sink: "putDraftBlobs",
    form: "stmt-before",
    gates: ["refuseStaleIssue"],
  },
  // CLI: the host is released before it is waited on; the attach is proved
  // again, awaited and unconditionally, before the request seals its frame.
  {
    file: CLI_SANDBOX,
    fn: "connectedTaskSandbox",
    sink: "waitForTaskHost",
    form: "early",
    gates: ["releaseSandboxAction"],
  },
  {
    file: CLI_PLACEMENT,
    fn: "request",
    sink: "request",
    receiver: /transport\.messenger$/,
    form: "stmt-before",
    gates: ["guardAttachedWake"],
    awaited: true,
    branchOn: ["confirmSandboxWake", "attachment"],
  },
  {
    file: CLI_PLACEMENT,
    fn: "request",
    sink: "requestWithResponseTimeout",
    receiver: /transport\.messenger$/,
    form: "stmt-before",
    gates: ["guardAttachedWake"],
    awaited: true,
    branchOn: ["confirmSandboxWake", "attachment"],
  },
  {
    file: CLI_PLACEMENT,
    fn: "guardAttachedWake",
    sink: "guardHostDispatch",
    form: "stmt-before",
    gates: ["confirm"],
    awaited: true,
  },
  {
    file: CLI_PLACEMENT,
    fn: "beforeLocalRequest",
    sink: "throwIfAborted",
    form: "stmt-before",
    awaited: true,
    gates: ["confirmSandboxWake"],
  },
  // The local host: the wake is proved first, and again under the attempt's authority.
  {
    file: CLI_PLACEMENT,
    fn: "request",
    sink: "request",
    receiver: /^placement$/,
    form: "stmt-before",
    gates: ["verifyTaskWake"],
    awaited: true,
  },
  {
    file: CLI_PLACEMENT,
    fn: "request",
    sink: "request",
    receiver: /^placement$/,
    form: "arg-key",
    gates: ["beforeLocalRequest"],
  },
];

const REQUIREMENTS: readonly Requirement[] = [
  // The gate handed to the existing-message send is built on the wake's own.
  {
    kind: "calls",
    file: SANDBOX_SENDS,
    name: "dispatchIsCurrent",
    contains: ["wakeCurrent"],
  },
  {
    kind: "in-fn",
    file: SANDBOX_SENDS,
    fn: "beginDispatchWake",
    call: "dispatchRetryAccepted(send.id, retryId)",
  },
  // The wake authority needs BOTH releases: the expected row and the listed row.
  {
    kind: "conjuncts",
    file: SANDBOX_SENDS,
    fn: "usePendingWakeAuthority",
    calls: [
      "releaseSandboxAction(action, expected)",
      "releaseSandboxAction(action, row)",
    ],
  },
  {
    kind: "conjuncts",
    file: SANDBOX_SENDS,
    fn: "canIssueRetryWake",
    calls: ["dispatchRetryAccepted(send.id, proof.retryId)"],
  },
  {
    kind: "conjuncts",
    file: SANDBOX_SENDS,
    fn: "dispatchClaimCurrent",
    calls: ["dispatchRetryAccepted(send.id, retry.retryId)"],
  },
  // The terminal authority asks the wake's authority, and the stage's release.
  {
    kind: "calls",
    file: SANDBOX_SENDS,
    name: "usePendingTerminalAuthority",
    contains: ["authority"],
  },
  {
    kind: "calls",
    file: SANDBOX_SENDS,
    name: "usePendingTerminalAuthority",
    contains: ["release"],
  },
  // Both Retry drivers announce the wake before it is acknowledged.
  {
    kind: "has-key",
    file: SANDBOX_SENDS,
    fn: "askMarkedRecord",
    key: "beforeRetry",
    value: /setWake/,
  },
  {
    kind: "has-key",
    file: SANDBOX_SENDS,
    fn: "usePendingDispatchLifecycle",
    key: "beforeRetry",
    value: /setWake/,
  },
  // A staged handoff's current-ness is the stage's own release.
  {
    kind: "calls",
    file: STAGED_SEND,
    name: "stagedReleaseCurrent",
    contains: ["release"],
  },
  // The issue callback the submit gets is gated on the release, by its definition.
  {
    kind: "derives",
    file: STAGED_SEND,
    name: "issueCurrent",
    from: ["release"],
  },
  // The deferred landing terminal's proof survives the store, and the bind.
  {
    kind: "has-key",
    file: LANDING_STORE,
    fn: "requestTerminal",
    key: "release",
    value: /release/,
  },
  {
    kind: "spread-of",
    file: LANDING_STORE,
    fn: "bindTerminalRequest",
    text: "state.terminalRequest",
  },
  // The storage layer calls beforePublish before any write.
  {
    kind: "calls",
    file: PENDING_STAGE_STORAGE,
    name: "requestPendingDispatchRetry",
    contains: ["beforePublish"],
  },
  // The chat store forwards the caller's owner check to the action it sends.
  {
    kind: "has-key",
    file: CHAT_STORE,
    fn: "sendSeededUserMessage",
    key: "dispatchIsCurrent",
    value: /input\.dispatchIsCurrent/,
  },
  // Each stage release and the CLI's post-wait recheck call the one gate, as a link of their own.
  {
    kind: "in-fn",
    file: STAGED_RUN,
    fn: "stageRelease",
    call: "releaseSandboxAction(action, row)",
  },
  {
    kind: "in-fn",
    file: CLI_SANDBOX,
    fn: "confirmSandboxWake",
    call: "releaseSandboxAction(action, row)",
  },
  // The retry's veto is consulted before either storage path writes.
  {
    kind: "veto-before",
    file: PENDING_STAGE_STORAGE,
    fn: "requestPendingDispatchRetry",
    call: "beforePublish",
    args: "allocated",
    veto: "request === null",
    before: ["writeRetryRequest", "setItem"],
  },
  // The local attempt's own check is the wake's confirmation.
  {
    kind: "calls",
    file: CLI_PLACEMENT,
    name: "beforeLocalRequest",
    contains: ["confirmSandboxWake"],
  },
];

/** Sink names that must be registered wherever they are called in these files. */
const SINK_FAMILIES = [
  "mintPendingSandboxTerminalTile",
  "mintNewEpicTerminalTile",
  "openTileIntoTargetGroup",
  "requestTerminal",
  "sendSeededUserMessage",
  "createSandboxChat",
  "createChat",
  "sendPendingMessage",
  "handOff",
  "finishDraftPreparation",
  "issueResubmit",
  "waitForTaskHost",
  "guardAttachedWake",
];

const FILE_FAMILIES: Readonly<Record<string, readonly string[]>> = {
  [SANDBOX_SENDS]: [...SINK_FAMILIES, "startSandboxWake"],
  [STAGED_SEND]: SINK_FAMILIES,
  [STAGED_RUN]: SINK_FAMILIES,
  [POOL]: ["onReady"],
  [TERMINALS_SUBPAGE]: SINK_FAMILIES,
  [LANDING_COMPOSER]: SINK_FAMILIES,
  [LANDING_PANEL]: SINK_FAMILIES,
  [CLI_SANDBOX]: ["waitForTaskHost"],
  // guardAttachedWake is the gate there; the sinks are the transport requests.
  [CLI_PLACEMENT]: ["requestWithResponseTimeout"],
};

/**
 * Sinks outside the gated files that the census found, and why none of them
 * follows a wake. `via` names a call that must be in the file, for a sink that
 * is gated by a shared hook rather than by its own gate.
 */
const UNRELATED: Readonly<
  Record<
    string,
    {
      readonly reason: string;
      /** The families this file may call: each is classified, not the file. */
      readonly families: readonly string[];
      readonly functions: readonly string[];
      readonly delegate?: readonly [string, string, string];
      /** Names this file passes along but never calls directly. */
    }
  >
> = {
  "gui-app/src/components/epic-canvas/canvas/search-run-view.tsx": {
    functions: ["openArtifactMatch", "openCodeMatch"],
    families: ["openTileIntoTargetGroup"],
    reason: "opens a search-run tile",
  },
  "gui-app/src/lib/commands/sources/open/diff-subpage.ts": {
    functions: ["run"],
    families: ["openTileIntoTargetGroup"],
    reason: "opens a diff tile",
  },
  "gui-app/src/lib/commands/sources/open/deleted-artifacts-leaf.ts": {
    functions: ["run"],
    families: ["openTileIntoTargetGroup"],
    reason: "opens a deleted-artifacts tile",
  },
  "gui-app/src/lib/commands/sources/open/simulators-subpage.ts": {
    functions: ["place"],
    families: ["openTileIntoTargetGroup"],
    reason: "opens a simulator tile",
  },
  "gui-app/src/lib/commands/sources/open/comm-graph-leaf.ts": {
    functions: ["run"],
    families: ["openTileIntoTargetGroup"],
    reason: "opens a communication-graph tile",
  },
  "gui-app/src/lib/commands/sources/open/chats-subpage.ts": {
    functions: ["run"],
    families: ["openTileIntoTargetGroup"],
    reason: "opens a listed chat tile",
  },
  "gui-app/src/lib/commands/sources/open/browser-subpage.ts": {
    functions: ["openNewTab"],
    families: ["openTileIntoTargetGroup"],
    reason: "opens a browser tile",
  },
  "gui-app/src/lib/commands/sources/open/files-subpage.ts": {
    functions: ["run", "run", "run"],
    families: ["openTileIntoTargetGroup"],
    reason: "opens a file tile",
  },
  "gui-app/src/lib/commands/sources/open/open-leaf.ts": {
    functions: ["run"],
    families: ["openTileIntoTargetGroup"],
    reason: "the canonical delegate every ordinary open leaf calls",
  },
  "gui-app/src/components/epic-canvas/sidebar/agent-host-section.tsx": {
    functions: ["openTerminal"],
    families: ["mintNewEpicTerminalTile"],
    reason: "a terminal on a connected host the section lists",
  },
  "gui-app/src/components/epic-canvas/sidebar/new-terminal-picker.tsx": {
    functions: ["NewTerminalPicker"],
    families: ["mintNewEpicTerminalTile"],
    reason:
      "a picked connected host; a staged sandbox launches through NewTerminalStagedHandoff",
  },
  "gui-app/src/components/epic-canvas/sidebar/new-conversation-modal.tsx": {
    functions: ["open"],
    families: ["mintNewEpicTerminalTile"],
    delegate: ["stagedTerminal", "terminal", "useStagedSandboxSend"],
    reason:
      "The staged terminal is passed to useStagedSandboxSend for release.",
  },
  "gui-app/src/components/epic-canvas/mobile/mobile-new-terminal-dialog.tsx": {
    functions: ["MobileNewTerminalDialog"],
    families: ["mintNewEpicTerminalTile"],
    reason:
      "a picked connected host; a staged launch arrives from NewTerminalStagedHandoff",
  },
  "gui-app/src/hooks/sandboxes/use-bound-sandbox-remedies.ts": {
    functions: ["onOpenTerminalInstead"],
    families: ["mintNewEpicTerminalTile"],
    reason: "an explicit press on a chat's own bound host; it claims no wake",
  },
  "gui-app/src/components/epic-canvas/sidebar/new-terminal-staged-handoff.tsx":
    {
      functions: ["NewTerminalStagedHandoff"],
      families: ["mintNewEpicTerminalTile"],
      reason:
        "its launch is the submit of useStagedSandboxHandoff, gated there",
      delegate: ["launch", "submit", "useStagedSandboxHandoff"],
      // `launch` is only handed to the gated submit, never called on its own.
    },
  "gui-app/src/components/settings/panels/use-open-sandbox-on-landing.ts": {
    functions: ["useOpenSandboxOnLanding"],
    families: ["requestTerminal"],
    reason: "a settings row with no resting verb: nothing was woken for it",
  },
  "gui-app/src/hooks/chats/use-initial-chat-handoff-driver.ts": {
    functions: ["applyInitialChatHandoffStep", "deliverFollowUps"],
    families: ["sendSeededUserMessage"],
    reason: "seeds the first message of a chat created on a connected host",
  },
};

const GLOBAL_FAMILIES = [
  "mintPendingSandboxTerminalTile",
  "mintNewEpicTerminalTile",
  "openTileIntoTargetGroup",
  "requestTerminal",
  "sendSeededUserMessage",
];

function classified(
  input: { source: ts.SourceFile; used: readonly string[] },
  entry: (typeof UNRELATED)[string],
): boolean {
  const { source, used } = input;
  if (used.length !== entry.families.length) return false;
  for (const family of used) {
    if (!entry.families.includes(family)) return false;
    const fns = callsOf(source, family).map(nearestNamed).sort();
    if (JSON.stringify(fns) !== JSON.stringify(entry.functions)) return false;
  }
  return !entry.delegate || onlyThrough(source, ...entry.delegate);
}
const SOURCE_ROOTS = ["gui-app/src", "shared", "traycer-cli/src"];

function labelOf(site: Site): string {
  return `${site.file} ${site.sink} in ${site.fn} (${site.form} via ${site.gates.join("|")})`;
}

const files = [
  ...new Set([...SITES, ...REQUIREMENTS].map((item) => item.file)),
];

function scanFile(file: string, text: string, sites: readonly Site[]) {
  return scanSource({
    file,
    text,
    sites,
    requirements: REQUIREMENTS.filter((item) => item.file === file),
    families: FILE_FAMILIES[file] ?? [],
  }).map((violation) => violation.message);
}

/** The scan of one site alone, on a mutated source. */
function siteMessages(site: Site, text: string): readonly string[] {
  return scanSource({
    file: site.file,
    text,
    sites: [site],
    families: [],
  }).map((violation) => violation.message);
}

describe("wake release scan: the real sources", () => {
  it.each(files)(
    "%s: every registered sink is released and none is unclassified",
    (file) => {
      expect(
        scanFile(
          file,
          read(file),
          SITES.filter((site) => site.file === file),
        ),
      ).toEqual([]);
    },
  );

  it("classifies every other sink in the tree as unrelated, by file and family, with a reason", () => {
    const gated = new Set(files);
    const unclassified: string[] = [];
    const stale: string[] = [];
    const seen = new Set<string>();
    for (const root of SOURCE_ROOTS) {
      const paths = globSync(["**/*.ts", "**/*.tsx"], {
        cwd: join(CLIENTS, root),
        exclude: [
          "**/node_modules",
          "**/__tests__",
          "**/test-support",
          "**/*.test.ts",
          "**/*.test.tsx",
          "**/*.spec.ts",
          "**/*.spec.tsx",
        ],
      });
      for (const path of paths) {
        const file = join(root, path).split(sep).join("/");
        if (gated.has(file)) continue;
        // No text prefilter: a call spaced or broken across lines still counts.
        const contents = read(file);
        if (!GLOBAL_FAMILIES.some((family) => contents.includes(family)))
          continue;
        const source = parse(contents, file);
        const used = GLOBAL_FAMILIES.filter(
          (family) => callsOf(source, family).length > 0,
        );
        if (used.length === 0) continue;
        seen.add(file);
        const entry = Object.hasOwn(UNRELATED, file)
          ? UNRELATED[file]
          : undefined;
        if (entry === undefined) {
          unclassified.push(`${file}: ${used.join(", ")}`);
          continue;
        }
        if (!classified({ source, used }, entry)) unclassified.push(file);
      }
    }
    for (const file of Object.keys(UNRELATED))
      if (!seen.has(file)) stale.push(`${file} no longer holds a sink`);
    expect({ unclassified, stale }).toEqual({ unclassified: [], stale: [] });
  });

  describe("a bypass fails even when the gate is still imported", () => {
    it.each(SITES.map((site) => [labelOf(site), site] as const))(
      "%s",
      (_name, site) => {
        const text = read(site.file);
        const mutated = bypass(text, site.file, site);
        expect(mutated).not.toBe(text);
        for (const gate of site.gates)
          if (importsName(text, site.file, gate))
            expect(importsName(mutated, site.file, gate)).toBe(true);
        expect(siteMessages(site, mutated)).toContainEqual(
          expect.stringContaining("ungated"),
        );
      },
    );
  });

  describe("a wrong guard fails: inverted, or let through by `|| true` / `&& false`", () => {
    const guarded = SITES.filter(
      (site) => site.form === "early" || site.form === "scoped",
    );
    it.each(guarded.map((site) => [labelOf(site), site] as const))(
      "%s",
      (_name, site) => {
        const text = read(site.file);
        for (const how of ["invert", "weaken"] as const) {
          const mutated = mutateGuard(text, site.file, site, how);
          expect(mutated, how).not.toBe(text);
          expect(siteMessages(site, mutated), how).toContainEqual(
            expect.stringContaining("ungated"),
          );
        }
      },
    );
  });

  describe("every link around the sinks is required", () => {
    it.each(
      REQUIREMENTS.map(
        (requirement, index) =>
          [
            `${requirement.kind} ${index}: ${requirement.file}`,
            requirement,
          ] as const,
      ),
    )("%s", (_name, requirement) => {
      const text = read(requirement.file);
      const mutated = breakRequirement(text, requirement.file, requirement);
      expect(mutated).not.toBe(text);
      expect(
        scanSource({
          file: requirement.file,
          text: mutated,
          sites: [],
          requirements: [requirement],
          families: [],
        }),
      ).not.toEqual([]);
    });
  });

  describe("isolated mutations of the real sources", () => {
    const only = (
      file: string,
      sink: string,
      fn: string,
      form: string | null,
    ) => {
      const site = SITES.find(
        (item) =>
          item.file === file &&
          item.sink === sink &&
          item.fn === fn &&
          (form === null || item.form === form),
      );
      if (site === undefined)
        throw new Error(`${sink} in ${fn} not registered`);
      return site;
    };
    const replaced = (
      file: string,
      from: string | RegExp,
      to: string,
    ): string => {
      const text = read(file);
      const next = text.replace(from, to);
      expect(next).not.toBe(text);
      return next;
    };

    it("issueCurrent: null in the create call is not the gate", () => {
      const text = read(SANDBOX_SENDS).replaceAll(
        "createChat({ request: input, issueCurrent })",
        "createChat({ request: input, issueCurrent: null })",
      );
      expect(text).not.toBe(read(SANDBOX_SENDS));
      expect(
        siteMessages(
          only(SANDBOX_SENDS, "createChat", "createSandboxChat", null),
          text,
        ),
      ).toContainEqual(expect.stringContaining("ungated"));
    });

    it("Pool onReady on an inverted release is not released", () => {
      const text = replaced(
        POOL,
        "if (releaseSandboxAction(action, row)) input.onReady();",
        "if (!releaseSandboxAction(action, row)) input.onReady();",
      );
      expect(
        siteMessages(only(POOL, "onReady", "captureWakeHandoff", null), text),
      ).toContainEqual(expect.stringContaining("ungated"));
    });

    it("an early exit on the release answer turned around is not a guard", () => {
      const text = replaced(
        STAGED_RUN,
        /(report\(surfaceKey, "delivering", deps.now\(\)\);\s*)if \(!release\(\)\) \{/,
        "$1if (release()) {",
      );
      expect(
        siteMessages(
          only(STAGED_RUN, "handOff", "finishConfiguredStage", null),
          text,
        ),
      ).toContainEqual(expect.stringContaining("ungated"));
    });

    it("the CLI proof after attach, removed alone, leaves the pre-attach proof unable to stand in", () => {
      const original = read(CLI_PLACEMENT);
      const proof = "await untilAborted(confirm(signal), signal);";
      const last = original.lastIndexOf(proof);
      expect(last).toBeGreaterThan(original.indexOf(proof));
      const text =
        original.slice(0, last) + original.slice(last + proof.length);
      expect(
        siteMessages(
          only(CLI_PLACEMENT, "guardHostDispatch", "guardAttachedWake", null),
          text,
        ),
      ).toContainEqual(expect.stringContaining("ungated"));
    });

    it("the CLI request, with its awaited attach proof removed, is not released", () => {
      const text = replaced(
        CLI_PLACEMENT,
        /await guardAttachedWake\([^)]*\);/,
        "",
      );
      expect(
        siteMessages(
          only(CLI_PLACEMENT, "request", "request", "stmt-before"),
          text,
        ),
      ).toContainEqual(expect.stringContaining("ungated"));
    });

    it("the local placement request is separate from the remote one", () => {
      const withoutVerify = replaced(
        CLI_PLACEMENT,
        /await verifyTaskWake\(confirmSandboxWake, dispatch\.signal \?\? null\);/,
        "",
      );
      const local = SITES.find(
        (item) =>
          item.file === CLI_PLACEMENT &&
          item.receiver?.source === "^placement$" &&
          item.form === "stmt-before",
      );
      if (local === undefined) throw new Error("local site missing");
      expect(siteMessages(local, withoutVerify)).toContainEqual(
        expect.stringContaining("ungated"),
      );
      // The same mutation leaves the remote request site as it was.
      expect(
        siteMessages(
          only(CLI_PLACEMENT, "request", "request", "stmt-before"),
          withoutVerify,
        ),
      ).toEqual([]);
    });

    it("the local attempt's own check, dropped from the request, is not passed on", () => {
      const text = replaced(
        CLI_PLACEMENT,
        /beforeLocalRequest: async/,
        "ignoredCheck: async",
      );
      expect(
        siteMessages(
          only(CLI_PLACEMENT, "request", "request", "arg-key"),
          text,
        ),
      ).toContainEqual(expect.stringContaining("ungated"));
    });

    it("the landing store dropping the release spread leaves both callers and the panel guard, and still fails", () => {
      const text = replaced(
        LANDING_STORE,
        /\.\.\.\(typeof release === "function" \? \{ release \} : \{\}\),?/,
        "",
      );
      const requirement = REQUIREMENTS.find(
        (item) =>
          item.kind === "has-key" &&
          item.file === LANDING_STORE &&
          item.fn === "requestTerminal",
      );
      if (requirement === undefined) throw new Error("requirement missing");
      expect(
        scanSource({
          file: LANDING_STORE,
          text,
          sites: [],
          requirements: [requirement],
          families: [],
        }).map((violation) => violation.message),
      ).toEqual(["requestTerminal does not carry release"]);
    });

    it("binding a request without spreading it drops the stored release", () => {
      const text = replaced(
        LANDING_STORE,
        "terminalRequest: { ...state.terminalRequest, landingPageId },",
        "terminalRequest: { surfaceKey: state.terminalRequest.surfaceKey, hostId: state.terminalRequest.hostId, landingPageId },",
      );
      const requirement = REQUIREMENTS.find(
        (item) => item.kind === "spread-of" && item.file === LANDING_STORE,
      );
      if (requirement === undefined) throw new Error("requirement missing");
      expect(
        scanSource({
          file: LANDING_STORE,
          text,
          sites: [],
          requirements: [requirement],
          families: [],
        }).map((violation) => violation.message),
      ).toEqual([
        "bindTerminalRequest no longer spreads state.terminalRequest",
      ]);
    });
  });
});

describe("wake release scan: one link at a time, on the real sources", () => {
  const siteOf = (
    file: string,
    fn: string,
    sink: string,
    form: Site["form"],
  ): Site => {
    const site = SITES.find(
      (item) =>
        item.file === file &&
        item.fn === fn &&
        item.sink === sink &&
        item.form === form &&
        (form !== "stmt-before" ||
          item.receiver?.source.includes("transport") === true),
    );
    if (site === undefined) throw new Error(`${sink} in ${fn} not registered`);
    return site;
  };
  const replaced = (
    file: string,
    from: string | RegExp,
    to: string,
  ): string => {
    const text = read(file);
    const next = text.replace(from, to);
    expect(next).not.toBe(text);
    return next;
  };
  const ungated = (site: Site, text: string): void => {
    expect(siteMessages(site, text)).toContainEqual(
      expect.stringContaining("ungated"),
    );
  };
  const requirementOf = (
    file: string,
    kind: Requirement["kind"],
    fn: string,
  ): Requirement => {
    const requirement = REQUIREMENTS.find(
      (item) =>
        item.file === file &&
        item.kind === kind &&
        "fn" in item &&
        item.fn === fn,
    );
    if (requirement === undefined) throw new Error(`${kind} ${fn} missing`);
    return requirement;
  };
  const broken = (requirement: Requirement, text: string): readonly string[] =>
    scanSource({
      file: requirement.file,
      text,
      sites: [],
      requirements: [requirement],
      families: [],
    }).map((violation) => violation.message);

  const chatSend = siteOf(CHAT_STORE, "sendAction", "sendAction", "early");

  it("the chat store's second check, after the optimistic writes, is the one required", () => {
    ungated(
      chatSend,
      replaced(
        CHAT_STORE,
        /if \(input\.dispatchIsCurrent\?\.\(\) === false\) \{\s*input\.set\(/,
        "if (false) {\n      input.set(",
      ),
    );
  });

  it("inverting only that second check fails, though the first still stands", () => {
    const text = read(CHAT_STORE);
    const mutated = mutateGuard(text, CHAT_STORE, chatSend, "invert");
    expect(mutated).not.toBe(text);
    ungated(chatSend, mutated);
  });

  it("the frame the client gets must be the guarded one", () => {
    const text = replaced(
      CHAT_STORE,
      "client.sendAction(frame);",
      "client.sendAction(input.frame);",
    );
    expect(siteMessages(chatSend, text)).toContainEqual(
      expect.stringContaining("site not found"),
    );
  });

  it("the storage retry's veto, moved after the writes, is not before them", () => {
    const requirement = requirementOf(
      PENDING_STAGE_STORAGE,
      "veto-before",
      "requestPendingDispatchRetry",
    );
    const text = read(PENDING_STAGE_STORAGE);
    const mutated = breakRequirement(text, PENDING_STAGE_STORAGE, requirement);
    expect(mutated).not.toBe(text);
    const file = parse(mutated, requirement.file) as ts.SourceFile & {
      parseDiagnostics: readonly ts.Diagnostic[];
    };
    expect(file.parseDiagnostics).toHaveLength(0);
    expect(broken(requirement, mutated)).not.toEqual([]);
  });

  it("the staged submit's third argument must be the issue callback itself", () => {
    const text = replaced(
      STAGED_SEND,
      /issueCurrent,(\s*)\);(\s*)\} catch \(error\) \{\s*retireResubmit/,
      "() => true,$1);$2} catch (error) {\n    retireResubmit",
    );
    ungated(siteOf(STAGED_SEND, "issueResubmit", "submit", "arg-value"), text);
  });

  it("the terminal open after marking the stage in use must itself sit in the check", () => {
    const text = replaced(
      STAGED_SEND,
      "if (current()) terminal.open(terminalTarget, provenance);",
      "terminal.open(terminalTarget, provenance);",
    );
    ungated(siteOf(STAGED_SEND, "onOpenTerminal", "open", "scoped"), text);
  });

  it("the landing terminal's last check, after the pin is set, is the one mutated", () => {
    const site = siteOf(
      STAGED_SEND,
      "openLandingStagedTerminal",
      "requestTerminal",
      "early",
    );
    const text = read(STAGED_SEND);
    const mutated = mutateGuard(text, STAGED_SEND, site, "invert");
    expect(mutated).not.toBe(text);
    ungated(site, mutated);
  });

  it("Pool's release compared with undefined does not prove a true answer", () => {
    ungated(
      siteOf(POOL, "captureWakeHandoff", "onReady", "scoped"),
      replaced(
        POOL,
        "if (releaseSandboxAction(action, row)) input.onReady();",
        "if (releaseSandboxAction(action, row) !== undefined) input.onReady();",
      ),
    );
  });

  it("the CLI's optional proof branch with `&& false` does not authorize the request", () => {
    ungated(
      siteOf(CLI_PLACEMENT, "request", "request", "stmt-before"),
      replaced(
        CLI_PLACEMENT,
        "if (confirmSandboxWake !== undefined && attachment !== null)",
        "if (confirmSandboxWake !== undefined && attachment !== null && false)",
      ),
    );
  });

  it("the stage release's own gate call, replaced by true, is a missing link", () => {
    const requirement = requirementOf(STAGED_RUN, "in-fn", "stageRelease");
    const text = replaced(
      STAGED_RUN,
      /!releaseSandboxAction\(action, row\)\s*\)\s*retire\(\);/,
      "!true) retire();",
    );
    expect(broken(requirement, text)).not.toEqual([]);
  });

  it("the CLI's post-wait recheck, removed alone, leaves the pre-wait release standing", () => {
    const requirement = requirementOf(
      CLI_SANDBOX,
      "in-fn",
      "confirmSandboxWake",
    );
    const text = replaced(
      CLI_SANDBOX,
      /row\.lastTransitionAt < awake\.lastTransitionAt \|\|\s*!releaseSandboxAction\(action, row\)/,
      "row.lastTransitionAt < awake.lastTransitionAt",
    );
    expect(broken(requirement, text)).not.toEqual([]);
    expect(
      siteMessages(
        siteOf(CLI_SANDBOX, "connectedTaskSandbox", "waitForTaskHost", "early"),
        text,
      ),
    ).toEqual([]);
  });

  it("the create's guarded signal, with its callback replaced by () => true, is not the issue check", () => {
    ungated(
      siteOf(
        CHAT_MUTATIONS,
        "dispatchSignalFor",
        "guardHostDispatch",
        "arg-call",
      ),
      replaced(CHAT_MUTATIONS, "() => issueCurrent(client)", "() => true"),
    );
  });
});

describe("the final gate cannot be deferred or inverted", () => {
  it.each([
    [SANDBOX_SENDS, "accepted: scope", "accepted: undefined"],
    [SANDBOX_SENDS, "!dispatchRetryAccepted(send.id, retryId) ||", ""],
    [
      SANDBOX_SENDS,
      "auth.signInCurrent(chosen) &&\n            current(auth)",
      "auth.signInCurrent(chosen) ||\n            current(auth)",
    ],
    [
      SANDBOX_SENDS,
      "function canIssueRetryWake(send: PendingSandboxSend): boolean {",
      "function canIssueRetryWake(send: PendingSandboxSend): boolean { if(send.dispatch) return true;",
    ],
    [
      SANDBOX_SENDS,
      "if (send.retryHandledId !== undefined)\n    return (\n      retry?.retryId",
      "if (send.retryHandledId === undefined)\n    return (\n      retry?.retryId",
    ],
    [
      SANDBOX_SENDS,
      "handoffRelease?.() !== false &&",
      "handoffRelease?.() !== false ||",
    ],
    [
      SANDBOX_SENDS,
      "accepted = retryRequest.id;",
      "accepted = retryRequest.id; if(row.offer) return {...retryRequest,accepted:acceptRetryRow(row.offer)};",
    ],
    [
      SANDBOX_SENDS,
      "queryClient,\n                  );\n                  return scope === null",
      "queryClient,) ?? (row.offer ? acceptRetryRow(row.offer) : null);\n                  return scope === null",
    ],
    [SANDBOX_SENDS, "scope === null", "scope !== null"],
    [
      SANDBOX_SENDS,
      "actionCurrent: () => reservation() && canIssueRetryWake(send),",
      "",
    ],
    [
      SANDBOX_SENDS,
      "actionCurrent: () => granted() && canIssueRetryWake(send),",
      "",
    ],
    [SANDBOX_SENDS, "target: proof.origin,", ""],
    [
      CHAT_MUTATIONS,
      "input.issueCurrent?.(client) === false",
      "input.issueCurrent?.(client) === true",
    ],
    [
      CLI_PLACEMENT,
      "await untilAborted(confirmSandboxWake(read.signal), read.signal);",
      "void untilAborted(confirmSandboxWake(read.signal), read.signal);",
    ],
    [
      STAGED_SEND,
      "markStagedSandboxInUse(surfaceKey, terminalTarget.hostId);\n            if (current()) terminal.open(terminalTarget, provenance);",
      "if(current()){markStagedSandboxInUse(surfaceKey, terminalTarget.hostId);terminal.open(terminalTarget, provenance);}",
    ],
    [
      PENDING_STAGE_STORAGE,
      "beforePublish(allocated)",
      "queueMicrotask(() => beforePublish(allocated))",
    ],
    [
      PENDING_STAGE_STORAGE,
      "if (request === null) return null;",
      "if (false) return null;",
    ],
    [
      CHAT_STORE,
      "input.dispatchIsCurrent === undefined",
      "input.dispatchIsCurrent === undefined || input.frame.kind === 'send'",
    ],
    [
      CHAT_MUTATIONS,
      "() => issueCurrent(client)",
      "() => !issueCurrent(client)",
    ],
    [CHAT_MUTATIONS, "refuseStaleIssue(asPending(variables), client);", ""],
    [
      CLI_PLACEMENT,
      "confirmSandboxWake !== undefined && attachment !== null",
      "confirmSandboxWake !== undefined && attachment !== null && dispatch.responseTimeoutMs === null",
    ],
    [
      CLI_PLACEMENT,
      "await untilAborted(confirm(signal), signal);",
      "!attachment.seen() && await untilAborted(confirm(signal), signal);",
    ],
    [
      CLI_SANDBOX,
      "!releaseSandboxAction(action, row)",
      "releaseSandboxAction(action, row)",
    ],
    [
      STAGED_RUN,
      "!releaseSandboxAction(action, row)",
      "releaseSandboxAction(action, row)",
    ],
  ])("rejects the changed expression in %s at %s", (file, before, after) => {
    const text = read(file);
    const start =
      file === CHAT_STORE ? text.indexOf(before) : text.lastIndexOf(before);
    expect(start).toBeGreaterThan(-1);
    const mutated =
      text.slice(0, start) + after + text.slice(start + before.length);
    const tree = parse(mutated, file) as ts.SourceFile & {
      parseDiagnostics: readonly ts.Diagnostic[];
    };
    expect(tree.parseDiagnostics).toHaveLength(0);
    const sites = SITES.filter((site) => site.file === file);
    expect(scanFile(file, mutated, sites)).not.toEqual([]);
  });

  it.each(
    Object.entries(UNRELATED).filter(
      ([, entry]) => entry.delegate !== undefined,
    ),
  )("rejects direct use of the delegate in %s", (file, entry) => {
    const binding = entry.delegate?.[0];
    const source = parse(read(file) + "\n" + binding + "();", file);
    expect(classified({ source, used: entry.families }, entry)).toBe(false);
  });
  it("counts every call, including optional calls in another function", () => {
    const file = "gui-app/src/lib/commands/sources/open/browser-subpage.ts";
    const entry = UNRELATED[file];
    const source = parse(
      read(file) + "\nfunction other(){openTileIntoTargetGroup ?. ();}",
      file,
    );
    expect(classified({ source, used: entry.families }, entry)).toBe(false);
  });
});

describe("wake release scan: the engine on small fixtures", () => {
  const gated: Site = {
    file: "fixture.ts",
    fn: "send",
    sink: "effect",
    form: "early",
    gates: ["release"],
  };
  const scan = (text: string, specified: Site) =>
    scanSource({
      file: "fixture.ts",
      text,
      sites: [specified],
      families: [],
    }).map((violation) => violation.message);

  it("requires a local gate to resolve to the nearest definition", () => {
    const text =
      "function send(){const current=()=>release(); {const current=()=>true; if(!current())return; effect();}}";
    expect(scan(text, gated)).toHaveLength(1);
    const ok =
      "function send(){const current=()=>release(); if(!current())return; effect();}";
    expect(scan(ok + ok, gated)).toEqual([]);
  });
  it("accepts a gate whose branch leaves before the sink", () => {
    expect(
      scan(`function send(a) { if (!release(a)) return; effect(); }`, gated),
    ).toEqual([]);
    expect(
      scan(
        `function send(a) { if (release(a) === false) return; effect(); }`,
        gated,
      ),
    ).toEqual([]);
    expect(
      scan(
        `function send(a) { if (a || !release(a)) return; effect(); }`,
        gated,
      ),
    ).toEqual([]);
  });

  it("rejects the sink when the gate is only imported", () => {
    expect(
      scan(
        `import { release } from "./gate"; function send() { effect(); }`,
        gated,
      ),
    ).toEqual(["ungated: effect in send (early via release)"]);
  });

  it("rejects a gate called after the sink", () => {
    expect(
      scan(`function send(a) { effect(); if (!release(a)) return; }`, gated),
    ).toHaveLength(1);
  });

  it("rejects a gate named only in a comment or a string", () => {
    expect(
      scan(
        `function send() { // if (!release()) return;\n const s = "release()"; effect(); }`,
        gated,
      ),
    ).toHaveLength(1);
  });

  it("rejects a gate whose branch does not leave", () => {
    expect(
      scan(`function send(a) { if (!release(a)) { log(); } effect(); }`, gated),
    ).toHaveLength(1);
  });

  it("rejects a gate in another function, or in a callback that runs later", () => {
    expect(
      scan(
        `function other(a) { if (!release(a)) return; }
        function send() { effect(); }`,
        gated,
      ),
    ).toHaveLength(1);
    expect(
      scan(
        `function send(a) { later(() => { if (!release(a)) return; });
        effect(); }`,
        gated,
      ),
    ).toHaveLength(1);
  });

  it("rejects a gate that only guards a different branch", () => {
    expect(
      scan(
        `function send(a) { if (a) { if (!release(a)) return; } effect(); }`,
        gated,
      ),
    ).toHaveLength(1);
  });

  it("rejects the wrong polarity, and a guard let through", () => {
    // Leaves on a yes: the sink is reached on a no.
    expect(
      scan(`function send(a) { if (release(a)) return; effect(); }`, gated),
    ).toHaveLength(1);
    // Never leaves on a no.
    expect(
      scan(
        `function send(a) { if (!release(a) && a) return; effect(); }`,
        gated,
      ),
    ).toHaveLength(1);
    expect(
      scan(
        `function send(a) { if ((!release(a)) && false) return; effect(); }`,
        gated,
      ),
    ).toHaveLength(1);
    expect(
      scan(
        `function send(a) { if (release(a) === true) return; effect(); }`,
        gated,
      ),
    ).toHaveLength(1);
  });

  it("scoped: only a yes reaches the sink", () => {
    const scoped: Site = { ...gated, form: "scoped" };
    expect(
      scan(`function send(a) { if (release(a)) effect(); }`, scoped),
    ).toEqual([]);
    expect(
      scan(`function send(a) { release(a) && effect(); }`, scoped),
    ).toEqual([]);
    expect(
      scan(`function send(a) { !release(a) || effect(); }`, scoped),
    ).toEqual([]);
    expect(
      scan(`function send(a) { if (!release(a)) effect(); }`, scoped),
    ).toHaveLength(1);
    expect(
      scan(`function send(a) { if (release(a) || true) effect(); }`, scoped),
    ).toHaveLength(1);
    expect(
      scan(`function send(a) { if (a) effect(); else release(a); }`, scoped),
    ).toHaveLength(1);
    expect(
      scan(`function send(a) { if (release(a)) x(); else effect(); }`, scoped),
    ).toHaveLength(1);
    expect(
      scan(`function send(a) { effect(); if (release(a)) x(); }`, scoped),
    ).toHaveLength(1);
  });

  it("a local function that answers yes only through the gate is a gate", () => {
    expect(
      scan(
        `function send(a) {
        const current = () => owner(a) && release(a) !== false;
        if (!current()) return;
        effect();
      }`,
        gated,
      ),
    ).toEqual([]);
    expect(
      scan(
        `function send(a) {
        const current = () => owner(a) || release(a);
        if (!current()) return;
        effect();
      }`,
        gated,
      ),
    ).toHaveLength(1);
  });

  it("arg forms: a gate called, read or passed as a key in the sink's own arguments", () => {
    const call: Site = { ...gated, form: "arg-call" };
    expect(scan(`function send() { effect(() => release()); }`, call)).toEqual(
      [],
    );
    expect(scan(`function send() { effect(() => true); }`, call)).toHaveLength(
      1,
    );
    const value: Site = { ...gated, form: "arg-value" };
    expect(
      scan(`function send(release) { effect({ release }); }`, value),
    ).toEqual([]);
    expect(
      scan(`function send(release) { effect({ other: release }); }`, value),
    ).toEqual([]);
    expect(
      scan(`function send(release) { effect({ release: null }); }`, value),
    ).toHaveLength(1);
    expect(
      scan(`function send(release) { effect({ other: 1 }); }`, value),
    ).toHaveLength(1);
    const key: Site = { ...gated, form: "arg-key" };
    expect(
      scan(`function send() { effect({ release: () => 1 }); }`, key),
    ).toEqual([]);
    expect(
      scan(`function send() { effect({ other: () => 1 }); }`, key),
    ).toHaveLength(1);
  });

  it("stmt-before: an unconditional (awaited) statement, not a branch that may not run", () => {
    const awaited: Site = { ...gated, form: "stmt-before", awaited: true };
    expect(
      scan(
        `async function send(s) { await prove(release(s)); effect(); }`,
        awaited,
      ),
    ).toEqual([]);
    expect(
      scan(
        `async function send(s) { if (s.later) { await prove(release(s)); } effect(); }`,
        awaited,
      ),
    ).toHaveLength(1);
    expect(
      scan(`async function send(s) { prove(release(s)); effect(); }`, awaited),
    ).toHaveLength(1);
    const branch: Site = { ...awaited, branchOn: ["wake"] };
    expect(
      scan(
        `async function send(wake) { if (wake !== undefined) await prove(release(wake)); effect(); }`,
        branch,
      ),
    ).toEqual([]);
    expect(
      scan(
        `async function send(wake, other) { if (other) await prove(release(wake)); effect(); }`,
        branch,
      ),
    ).toHaveLength(1);
  });

  it("an ordinary classification may be an identifier, and a call is not needed", () => {
    const ordinary: Site = {
      ...gated,
      form: "scoped",
      gates: ["connectionOnly"],
      ordinary: "legacy host",
    };
    expect(
      scan(
        `function send(connectionOnly) { if (connectionOnly) effect(); }`,
        ordinary,
      ),
    ).toEqual([]);
    expect(
      scan(`function send(connectionOnly) { effect(); }`, ordinary),
    ).toHaveLength(1);
  });

  it("an applicable guard: no wake means nothing to prove, but only for the named identifier", () => {
    const site: Site = { ...gated, applicable: ["wake"] };
    expect(
      scan(
        `function send(wake) { if (wake !== null && !release(wake)) return; effect(); }`,
        site,
      ),
    ).toEqual([]);
    expect(
      scan(
        `function send(wake, other) { if (other !== null && !release(wake)) return; effect(); }`,
        site,
      ),
    ).toHaveLength(1);
  });

  it("receiver and argument filters pick one call among several", () => {
    const remote: Site = {
      ...gated,
      form: "arg-call",
      receiver: /^remote$/,
    };
    expect(
      scan(
        `function send() { local.effect(); remote.effect(() => release()); }`,
        remote,
      ),
    ).toEqual([]);
    const args: Site = { ...gated, argsMatch: /null/ };
    expect(
      scan(
        `function send(a) { effect(a); if (!release()) return; effect(null); }`,
        args,
      ),
    ).toEqual([]);
  });

  it("requirements: each link is read from the real structure", () => {
    const run = (text: string, requirement: Requirement) =>
      scanSource({
        file: "fixture.ts",
        text,
        sites: [],
        requirements: [requirement],
        families: [],
      }).map((violation) => violation.message);
    expect(
      run(`const ok = () => a() && release(b);`, {
        kind: "conjuncts",
        file: "fixture.ts",
        fn: "ok",
        calls: ["release(b)", "release(c)"],
      }),
    ).toEqual(["ok no longer requires release(c) in a returned && chain"]);
    expect(
      run(`const ok = () => { return a() && release(b) && release(c); };`, {
        kind: "conjuncts",
        file: "fixture.ts",
        fn: "ok",
        calls: ["release(b)", "release(c)"],
      }),
    ).toEqual([]);
    expect(
      run(
        `const request = (release) => ({ ...base, ...(release ? { release } : {}) });`,
        {
          kind: "has-key",
          file: "fixture.ts",
          fn: "request",
          key: "release",
          value: /release/,
        },
      ),
    ).toEqual([]);
    expect(
      run(`const bind = (s) => ({ ...s.request, page });`, {
        kind: "spread-of",
        file: "fixture.ts",
        fn: "bind",
        text: "s.request",
      }),
    ).toEqual([]);
    expect(
      run(`const bind = (s) => ({ page });`, {
        kind: "spread-of",
        file: "fixture.ts",
        fn: "bind",
        text: "s.request",
      }),
    ).toEqual(["bind no longer spreads s.request"]);
  });

  it("an unclassified sink in the census fails, a missing site fails", () => {
    expect(
      scanSource({
        file: "fixture.ts",
        text: `function a() { effect(); } function b() { effect(); }`,
        sites: [{ ...gated, fn: "a", form: "arg-call" }],
        families: ["effect"],
      }).map((violation) => violation.message),
    ).toEqual([
      "ungated: effect in a (arg-call via release)",
      "unclassified effect call in b at line 1",
    ]);
    expect(scan(`function other() {}`, gated)).toEqual([
      "site not found: effect in send (early via release)",
    ]);
  });
});
