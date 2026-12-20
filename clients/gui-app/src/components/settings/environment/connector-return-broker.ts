import {
  retireUnreplacedConnectorRead,
  type ConnectorServicesFencedRead,
} from "@/hooks/environment/use-connector-services";
import type { QueryClient } from "@tanstack/react-query";
import { connectorCatalogueName } from "@traycer/protocol/environment/connector-catalogue";
import type {
  ConnectorAttemptRecord,
  ConnectorAttemptScope,
  ConnectorReturnStore,
  ConnectorReturnDelivery,
} from "@traycer-clients/shared/platform/connector-return";
import {
  deriveCodeChallenge,
  generateCodeVerifier,
} from "@traycer-clients/shared/auth/pkce";
import {
  ConnectorReturnRefusal,
  type ConnectorReturnAdmission,
  cancelConnectorReturn,
  chooseConnectorReturn,
  prepareConnectorReturn,
  previewConnectorReturn,
  readConnectorReturnStatus,
  redeemConnectorReturn,
  relaunchConnectorReturn,
  requireConnectorReturnCapability,
  startConnectorReturn,
} from "@traycer-clients/shared/environment/configuration-connector-returns";
import { ConnectorStartRefusal } from "@traycer-clients/shared/environment/configuration-connectors";
import {
  listConfigurationMcpServers,
  type ConfigurationConnectorServer,
} from "@traycer-clients/shared/environment/configuration-settings";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import type {
  EnvironmentConnectorSummary,
  ConnectorServiceActionSnapshot,
} from "@traycer/protocol/environment/connector-installs";
import type {
  ConnectorReturnEnvelope,
  ConnectorReturnResult,
  ConnectorReturnSelection,
} from "@traycer/protocol/environment/connector-returns";
import { CONNECT_FAILED, connectRefusalLine } from "./connector-refusal";
import {
  createToolsRow,
  readService,
  sameActionSnapshot,
  sameOffer,
  selectedPart,
  SetupRefusal,
  unifiedConnectStep,
} from "./connector-selection";
import { runConnectorOperation } from "./connector-return-operation";

export interface ConnectorRuntime {
  readonly client: QueryClient;
  readonly scope: ConnectorAttemptScope;
  readonly store: ConnectorReturnStore;
  readonly scheme: string | null;
  readonly openLaunch: (
    nonce: string,
    current: () => boolean,
  ) => Promise<boolean>;
  readonly copyLaunch: (nonce: Promise<string | null>) => Promise<void>;
  readonly openGithubTeam: (environmentId: string) => Promise<void>;
  readonly stillCurrent: (cloud: EnvironmentCloud) => boolean;
  readonly refresh: (
    environmentId: string,
    connected: boolean,
  ) => Promise<void>;
  readonly handOver: (environmentId: string) => Promise<unknown>;
}

export interface ConnectorPress {
  readonly environmentId: string;
  readonly cloud: EnvironmentCloud;
  readonly name: string;
  readonly current: () => boolean;
  readonly lifetime: () => boolean;
  readonly refused: (
    code: string,
    serverId: string | null,
    failed: ReturnView | null,
  ) => void;
  readonly read: ConnectorServicesFencedRead | null;
  readonly target:
    | { kind: "service"; row: EnvironmentConnectorSummary }
    | { kind: "custom"; serverId: string; updatedAt: string };
}

type Sites = Extract<ConnectorReturnResult, { kind: "choose-site" }>["sites"];
type State =
  | { kind: "starting" }
  | { kind: "cancel-retry" }
  | { kind: "waiting"; copied: boolean }
  | { kind: "pending" }
  | { kind: "sites"; sites: Sites }
  | { kind: "failed" };

export interface ReturnView {
  readonly key: string;
  readonly name: string;
  readonly phase: number;
  readonly state: State;
  readonly busy: boolean;
  readonly exhausted: boolean;
  readonly copyLimit: boolean;
  readonly line: string | null;
}

type Attempt = ConnectorAttemptRecord;
const RETENTION_MS = 86_400_000;

export function connectorKey(
  environmentId: string,
  catalogueId: string | null,
  serverId: string | null,
): string {
  return JSON.stringify([
    environmentId,
    catalogueId,
    catalogueId === null ? serverId : null,
  ]);
}

// This module lives in one renderer. Only the presentation crosses into React.
const owners = new Map<string, Connection>();
export async function restoreConnectorReturns(
  app: ConnectorRuntime,
  cloud: EnvironmentCloud,
): Promise<void> {
  await runConnectorOperation(app.client, async () => {
    if (!app.stillCurrent(cloud)) return;
    let records: readonly Attempt[];
    try {
      records = await app.store.restore(app.scope);
    } catch {
      return;
    }
    for (const record of records) {
      if (!app.stillCurrent(cloud)) return;
      const { environmentId, selection } = record;
      const key = connectorKey(
        environmentId,
        selection.catalogueId,
        selection.serverId,
      );
      if (owners.has(key)) continue;
      if (record.expiresAtMs + RETENTION_MS <= Date.now()) {
        await app.store
          .remove(app.scope, record.attemptId)
          .catch(() => undefined);
        continue;
      }
      let name =
        selection.catalogueId === null
          ? null
          : connectorCatalogueName(selection.catalogueId);
      if (selection.catalogueId === null) {
        const listed = await listConfigurationMcpServers(
          cloud,
          environmentId,
        ).catch(() => null);
        name =
          listed?.servers.find(
            (server) => server.serverId === selection.serverId,
          )?.name ?? null;
      }
      if (!name || !app.stillCurrent(cloud) || owners.has(key)) continue;
      const current = () => app.stillCurrent(cloud);
      const owner = new Connection(
        key,
        {
          cloud,
          environmentId,
          name,
          current,
          lifetime: current,
          read: null,
          refused: () => {},
        },
        app,
      );
      owners.set(key, owner);
      await owner.restore(record);
    }
  });
}
const listeners = new Set<() => void>();
let sequence = 0;
function publish(): void {
  for (const listener of listeners) listener();
}
export function subscribeReturns(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function returnView(key: string): ReturnView | null {
  const owner = owners.get(key);
  return owner?.live() ? owner.view : null;
}
export function dismissFailedReturn(view: ReturnView): void {
  const owner = owners.get(view.key);
  if (view.state.kind === "failed" && owner?.view === view && owner.live())
    owner.remove();
}
export function ownedAttempts(): string[] {
  return Array.from(owners.values()).flatMap((owner) =>
    owner.live() && owner.attempt ? [owner.attempt.attemptId] : [],
  );
}
export function retireSignedOutConnections(): void {
  for (const owner of owners.values()) if (!owner.live()) owner.remove();
}
export function refreshConnectorReturns(): void {
  for (const owner of owners.values()) owner.refresh();
}
export function deliverConnectorReturn(
  delivery: ConnectorReturnDelivery,
): boolean {
  for (const owner of owners.values()) {
    if (owner.attempt?.attemptId !== delivery.attemptId || !owner.live())
      continue;
    owner.deliver(delivery.receipt);
    return true;
  }
  return false;
}

function refusalCode(error: unknown): string {
  if (
    error instanceof ConnectorReturnRefusal ||
    error instanceof ConnectorStartRefusal ||
    error instanceof SetupRefusal
  )
    return error.code;
  if (error instanceof EnvironmentCloudError) {
    if (error.kind === "not_readable") return "environment_not_found";
    if (error.kind === "unavailable" || error.kind === "no_response")
      return "connector_return_unavailable";
    return error.kind;
  }
  return "invalid";
}

const WRONG_CODE =
  "This code doesn't match this connection. Check the code in your browser.";
const EXHAUSTED = "Too many incorrect codes. Start again from Connectors.";

export type ConnectorPreview =
  | { kind: "verified"; label: string | null }
  | { kind: "wrong_code" | "error"; line: string };

function refuseCapability(error: unknown): never {
  // Older deployments answer the capabilities read with an untyped 404.
  const code = refusalCode(error);
  if (
    code === "connector_app_update_required" ||
    code === "oauth_client_unconfigured" ||
    code === "environment_not_found" ||
    code === "connector_callback_forbidden" ||
    code === "connector_authority_changed" ||
    code === "environment_action_forbidden"
  )
    throw error;
  if (
    error instanceof EnvironmentCloudError &&
    (error.kind === "unauthorized" || error.kind === "forbidden")
  )
    throw new SetupRefusal(error.kind, null);
  throw new SetupRefusal("connector_return_unavailable", null);
}

type ReturnSource = "start" | "status" | "claim" | "cancel" | CopyRequest;

function requireCurrentOffer(
  row: EnvironmentConnectorSummary,
  read: EnvironmentConnectorSummary | undefined,
  current: () => boolean,
): void {
  if (!current() || !read || !sameOffer(row, read))
    throw new SetupRefusal("revision_conflict", null);
}

async function selectStart(
  target: ConnectorPress["target"],
  admission: ConnectorReturnAdmission,
  current: () => boolean,
): Promise<ConnectorReturnSelection> {
  if (target.kind === "custom") {
    const { serverId, updatedAt } = target;
    return {
      catalogueId: null,
      part: "tools",
      serverId,
      offer: { tools: "disconnected", events: null },
      actionSnapshot: { tools: { serverId, updatedAt }, install: null },
    };
  }
  const { cloud, environmentId, provider } = admission;
  const tools = provider === "mcp";
  let row = target.row;
  if (tools && row.tools?.serverId === null) {
    row = await createToolsRow({ cloud, environmentId, row, current });
    if (!current()) throw new SetupRefusal("revision_conflict", null);
  }
  return selectedPart(row, tools);
}

function startFailure(
  error: unknown,
  selection: ConnectorReturnSelection | null,
) {
  return {
    code: refusalCode(error),
    serverId:
      error instanceof SetupRefusal
        ? error.serverId
        : (selection?.serverId ?? null),
  };
}

function matchesCommittedInstall(
  row: EnvironmentConnectorSummary,
  expected: ConnectorServiceActionSnapshot["install"],
): boolean {
  const observed = row.actionSnapshot.install;
  if (
    !expected ||
    !observed ||
    expected.installKey !== observed.installKey ||
    expected.ownershipGeneration !== observed.ownershipGeneration ||
    observed.credentialRevision < expected.credentialRevision
  )
    return false;
  return (
    row.events?.status === "connected" &&
    row.events.installs.some(
      (install) =>
        install.status === "connected" && install.id === expected.installKey,
    )
  );
}

function matchesCommittedTools(
  row: EnvironmentConnectorSummary,
  expected: ConnectorServiceActionSnapshot["tools"],
): boolean {
  const observed = row.actionSnapshot.tools;
  if (
    !expected ||
    !observed ||
    observed.serverId !== expected.serverId ||
    Date.parse(observed.updatedAt) < Date.parse(expected.updatedAt)
  )
    return false;
  return (
    row.tools?.status === "connected" &&
    row.tools.serverId === expected.serverId
  );
}

function matchesCommittedService(
  selection: ConnectorReturnSelection,
  committed: ConnectorServiceActionSnapshot,
  row: EnvironmentConnectorSummary | undefined,
): boolean {
  return (
    row !== undefined &&
    (selection.part === "tools" ||
      matchesCommittedInstall(row, committed.install)) &&
    (selection.part === "events" || matchesCommittedTools(row, committed.tools))
  );
}

function matchesCommittedServer(
  servers: readonly ConfigurationConnectorServer[],
  expected: NonNullable<ConnectorServiceActionSnapshot["tools"]>,
): boolean {
  const server = servers.find((item) => item.serverId === expected.serverId);
  if (
    !server?.oauthConnected ||
    !server.item ||
    server.updatedAt === undefined ||
    server.updatedAt < Date.parse(expected.updatedAt)
  )
    return false;
  return true;
}

function claimAllowed(
  action: Claim,
  view: ReturnView,
  copies: number,
): boolean {
  const { state } = view;
  if (action.kind === "jira")
    return (
      state.kind === "sites" &&
      state.sites.some((site) => site.cloudId === action.cloudId)
    );
  if (state.kind !== "waiting") return false;
  if (action.kind === "code" && view.exhausted) return false;
  return action.kind !== "copy" || copies < 5;
}

class Connection {
  view: ReturnView;
  attempt: Attempt | null = null;
  private epoch = 0;
  private cancelling = false;
  private cancelOnly = false;
  private retirement: number | undefined;
  private queuedReceipt: string | null = null;
  private claimingReceipt: string | null = null;
  private checking: number | null = null;
  private restored = false;
  private previewing: number | null = null;
  private readonly cloud: EnvironmentCloud;
  private readonly environmentId: string;

  constructor(
    readonly key: string,
    private readonly press: Omit<ConnectorPress, "target">,
    private readonly app: ConnectorRuntime,
  ) {
    this.cloud = press.cloud;
    this.environmentId = press.environmentId;
    this.view = {
      key,
      name: press.name,
      phase: ++sequence,
      exhausted: false,
      copyLimit: false,
      state: { kind: "starting" },
      busy: true,
      line: null,
    };
  }
  live(): boolean {
    return (
      owners.get(this.key) === this &&
      this.cloud.onOriginSignIn() &&
      this.app.stillCurrent(this.cloud)
    );
  }
  private update(state: State, busy: boolean, line: string | null): void {
    if (!this.live()) return;
    this.view = {
      ...this.view,
      state,
      busy,
      line,
      copyLimit: (this.attempt?.copies ?? 0) >= 5,
    };
    publish();
  }
  private retain(attempt: Attempt): void {
    this.attempt = attempt;
    window.clearTimeout(this.retirement);
    this.retirement = window.setTimeout(
      () => {
        if (this.attempt === attempt) this.remove();
      },
      Math.max(0, attempt.expiresAtMs + RETENTION_MS - Date.now()),
    );
  }
  private forget(): void {
    window.clearTimeout(this.retirement);
    this.retirement = undefined;
    const attempt = this.attempt;
    this.attempt = null;
    this.claimingReceipt = null;
    if (attempt && this.live()) {
      const { store, scope, client } = this.app;
      void runConnectorOperation(client, async () => {
        await store.remove(scope, attempt.attemptId).catch(() => undefined);
      });
    }
  }
  remove(): void {
    if (owners.get(this.key) !== this) return;
    this.forget();
    this.queuedReceipt = null;
    owners.delete(this.key);
    publish();
  }
  private fail(code: string, serverId: string | null): void {
    if (!this.live()) return;
    this.forget();
    this.queuedReceipt = null;
    const line =
      code === "connector_app_update_required"
        ? `Update Traycer to connect ${this.press.name}.`
        : connectRefusalLine(code);
    this.update({ kind: "failed" }, false, line);
    if (this.press.lifetime()) this.press.refused(code, serverId, this.view);
    const read = this.press.read;
    void this.app.refresh(this.environmentId, false).then(async () => {
      if (read) await retireUnreplacedConnectorRead(read);
    });
  }
  private async admitStart(
    target: ConnectorPress["target"],
    current: () => boolean,
  ): Promise<ConnectorReturnAdmission | null> {
    const { environmentId, cloud } = this;
    const row = target.kind === "service" ? target.row : null;
    const step = row === null ? null : unifiedConnectStep(row);
    if (step?.kind === "done") {
      this.remove();
      return null;
    }
    if (step?.kind === "unavailable")
      throw new SetupRefusal("connector_not_ready", null);
    if (row) {
      const read = await readService(cloud, environmentId, row.catalogueId);
      requireCurrentOffer(row, read, current);
    }
    if (step?.kind === "github-team") {
      await this.app.openGithubTeam(environmentId);
      this.remove();
      return null;
    }
    return requireConnectorReturnCapability(
      cloud,
      environmentId,
      step?.kind === "start" ? step.provider : "mcp",
      false,
      row?.catalogueId ?? null,
    ).catch(refuseCapability);
  }

  private async prepareStart(input: {
    readonly admission: ConnectorReturnAdmission;
    readonly selection: ConnectorReturnSelection;
    readonly current: () => boolean;
    readonly epoch: number;
  }): Promise<{ attempt: Attempt; expiresAtMs: number } | null> {
    const { admission, selection, current, epoch } = input;
    if (!current()) throw new SetupRefusal("revision_conflict", null);
    const { provider, environmentId } = admission;
    const verifier = generateCodeVerifier();
    const attemptId = crypto.randomUUID();
    const challenge = await deriveCodeChallenge(verifier);
    if (!current()) throw new SetupRefusal("revision_conflict", null);
    const attempt: Attempt = {
      environmentId,
      provider,
      attemptId,
      verifier,
      selection,
      phaseId: null,
      expiresAtMs: Date.now() + 60_000,
      copies: 0,
    };
    this.retain(attempt);
    await this.app.store.save(this.app.scope, { ...attempt });
    if (!current()) {
      if (this.live() && epoch === this.epoch) this.remove();
      return null;
    }
    publish();
    if (!current()) {
      if (this.live() && epoch === this.epoch) this.remove();
      return null;
    }
    const draft = await prepareConnectorReturn(admission, {
      attemptId,
      challenge,
      scheme: this.app.scheme,
      purpose: provider === "mcp" ? "tools" : "install",
      selection,
    });
    return { attempt, expiresAtMs: draft.expiresAtMs };
  }

  async start(
    target: ConnectorPress["target"],
    initial: boolean,
  ): Promise<void> {
    const epoch = ++this.epoch;
    const owned = () => this.live() && epoch === this.epoch;
    const current = () =>
      owned() && this.press.lifetime() && (!initial || this.press.current());
    let selection: ConnectorReturnSelection | null = null;
    let starting = false;
    try {
      if (!current()) {
        this.remove();
        return;
      }
      const admission = await this.admitStart(target, current);
      if (!admission) return;
      if (!current()) throw new SetupRefusal("revision_conflict", null);
      selection = await selectStart(target, admission, current);
      const prepared = await this.prepareStart({
        admission,
        selection,
        current,
        epoch,
      });
      if (!prepared) return;
      const { attempt, expiresAtMs } = prepared;
      if (!current() || expiresAtMs <= Date.now()) {
        if (owned()) this.cancel();
        return;
      }
      starting = true;
      const answer = await startConnectorReturn(admission, {
        attemptId: attempt.attemptId,
        verifier: attempt.verifier,
      });
      if (!owned()) return;
      if (!current() && answer.result.kind === "authorize") {
        this.cancel();
        return;
      }
      await this.accept(attempt, answer, "start");
    } catch (error) {
      if (!owned()) return;
      if (
        starting &&
        this.attempt &&
        !(error instanceof ConnectorReturnRefusal)
      ) {
        await this.reconcile(this.attempt);
        return;
      }
      const failure = startFailure(error, selection);
      this.fail(failure.code, failure.serverId);
    }
  }

  private eventsContinuation(
    selection: ConnectorReturnSelection,
    row: EnvironmentConnectorSummary | undefined,
  ): EnvironmentConnectorSummary | undefined {
    if (
      !this.restored &&
      !this.cancelling &&
      selection.part === "tools" &&
      selection.offer.events === "disconnected" &&
      row?.events?.status === "disconnected" &&
      this.press.lifetime() &&
      sameActionSnapshot(
        { ...selection.actionSnapshot, tools: null },
        { ...row.actionSnapshot, tools: null },
      )
    )
      return row;
    return undefined;
  }

  private async connected(
    attempt: Attempt,
    result: Extract<ConnectorReturnResult, { kind: "connected" }>,
  ): Promise<void> {
    const { cloud, environmentId } = this;
    const { selection } = attempt;
    const committed = result.actionSnapshot;
    const epoch = this.epoch;
    const current = () =>
      this.live() && this.attempt === attempt && epoch === this.epoch;
    let row: EnvironmentConnectorSummary | undefined;
    if (selection.catalogueId !== null) {
      row = await readService(cloud, environmentId, selection.catalogueId);
      if (!current()) return;
      if (!matchesCommittedService(selection, committed, row)) {
        this.fail("revision_conflict", null);
        return;
      }
    }
    if (selection.part !== "events") {
      if (
        !committed.tools ||
        (selection.serverId !== null &&
          selection.serverId !== committed.tools.serverId)
      ) {
        this.fail("revision_conflict", null);
        return;
      }
      const { servers } = await listConfigurationMcpServers(
        cloud,
        environmentId,
      );
      if (!current()) return;
      if (!matchesCommittedServer(servers, committed.tools)) {
        this.fail("revision_conflict", null);
        return;
      }
      await this.app.handOver(environmentId);
      if (!current()) return;
    }
    await this.app.refresh(environmentId, true);
    if (!current()) return;
    const continuation = this.eventsContinuation(selection, row);
    if (continuation) {
      const next = unifiedConnectStep(continuation);
      if (next.kind === "start" || next.kind === "github-team") {
        this.forget();
        this.queuedReceipt = null;
        this.update({ kind: "starting" }, true, null);
        await this.start({ kind: "service", row: continuation }, false);
        return;
      }
    }
    this.remove();
  }

  private recoverCancellation(
    attempt: Attempt,
    envelope: ConnectorReturnEnvelope,
    source: ReturnSource,
  ): "stop" | "continue" {
    const { result, expiresAtMs } = envelope;
    // Only a live status can release an uncertain cancellation. A lost
    // initial launch can be cancelled again but must never be replayed.
    if (
      source === "status" &&
      (result.kind === "waiting" || result.kind === "choose-site") &&
      expiresAtMs > Date.now()
    ) {
      const cancelled = this.cancelling;
      this.cancelling = false;
      if (result.kind === "waiting" && attempt.phaseId === null) {
        if (!cancelled && !this.cancelOnly) {
          this.cancel();
          return "stop";
        }
        this.cancelOnly = true;
        this.update({ kind: "cancel-retry" }, false, null);
        return "stop";
      }
    }
    return "continue";
  }

  private adoptPhase(
    attempt: Attempt,
    envelope: ConnectorReturnEnvelope,
    source: ReturnSource,
  ) {
    const { result, phaseId, expiresAtMs } = envelope;
    const samePhase = attempt.phaseId === phaseId;
    if (!samePhase) {
      this.view = { ...this.view, phase: ++sequence };
      attempt.phaseId = phaseId;
    }
    const deadlineMoved = attempt.expiresAtMs !== expiresAtMs;
    attempt.expiresAtMs = expiresAtMs;
    if (deadlineMoved) this.retain(attempt);
    if (typeof source === "object" && result.kind === "authorize")
      attempt.copies++;
    const save =
      !this.cancelling &&
      (!samePhase || deadlineMoved) &&
      (result.kind === "authorize" ||
        result.kind === "waiting" ||
        result.kind === "choose-site" ||
        result.kind === "pending");
    return { samePhase, save };
  }

  private async authorize(
    attempt: Attempt,
    envelope: ConnectorReturnEnvelope,
    launchNonce: string,
    source: ReturnSource,
  ): Promise<void> {
    const { expiresAtMs, phaseId } = envelope;
    if (expiresAtMs <= Date.now()) {
      this.cancel();
      return;
    }
    const epoch = this.epoch;
    const owned = () =>
      this.live() &&
      this.epoch === epoch &&
      this.attempt === attempt &&
      !this.cancelling &&
      attempt.phaseId === phaseId;
    const current = () =>
      owned() && (source !== "start" || this.press.lifetime());
    if (!current()) {
      if (owned()) this.cancel();
      return;
    }

    this.update({ kind: "waiting", copied: false }, true, null);
    try {
      if (typeof source === "object") {
        source.resolve(launchNonce);
        if (!(await source.written)) throw new Error(CONNECT_FAILED);
      } else if (!(await this.app.openLaunch(launchNonce, current))) {
        if (owned()) this.cancel();
        return;
      }
      if (owned())
        this.update(
          { kind: "waiting", copied: typeof source === "object" },
          false,
          null,
        );
    } catch {
      if (owned())
        this.update({ kind: "waiting", copied: false }, false, CONNECT_FAILED);
    }
    this.drainReceipt();
  }

  private showWaiting(samePhase: boolean, expiresAtMs: number): void {
    if (!this.cancelling && expiresAtMs > Date.now()) {
      this.update(
        {
          kind: "waiting",
          copied:
            samePhase &&
            this.view.state.kind === "waiting" &&
            this.view.state.copied,
        },
        false,
        this.view.exhausted ? EXHAUSTED : null,
      );
      this.drainReceipt();
      return;
    }
    this.update({ kind: "pending" }, false, null);
  }

  private async accept(
    attempt: Attempt,
    envelope: ConnectorReturnEnvelope,
    source: ReturnSource,
  ): Promise<void> {
    if (!this.live() || this.attempt !== attempt) return;
    if (this.recoverCancellation(attempt, envelope, source) === "stop") return;
    const { samePhase, save } = this.adoptPhase(attempt, envelope, source);
    if (save) {
      const epoch = this.epoch;
      await this.app.store.save(this.app.scope, { ...attempt });
      if (!this.live() || epoch !== this.epoch || this.attempt !== attempt)
        return;
    }
    const { result } = envelope;
    switch (result.kind) {
      case "connected":
        this.update({ kind: "pending" }, true, null);
        await this.connected(attempt, result);
        return;
      case "refused":
        this.fail(result.code, attempt.selection.serverId);
        return;
      case "cancelled":
      case "awaiting_approval":
        this.remove();
        await this.app.refresh(this.environmentId, false);
        return;
      case "choose-site":
        this.update({ kind: "sites", sites: result.sites }, false, null);
        return;
      case "authorize":
        await this.authorize(attempt, envelope, result.launchNonce, source);
        return;
      case "waiting":
        this.showWaiting(samePhase, envelope.expiresAtMs);
        return;
      case "pending":
        break;
      default:
        this.fail("connector_not_ready", null);
        return;
    }
    this.update({ kind: "pending" }, false, null);
  }

  async restore(attempt: Attempt): Promise<void> {
    this.restored = true;
    this.retain(attempt);
    this.update({ kind: "pending" }, true, null);
    await this.reconcile(attempt);
  }
  private async reconcile(attempt: Attempt): Promise<void> {
    const epoch = this.epoch;
    if (this.checking === epoch || !this.live()) return;
    this.checking = epoch;
    try {
      const answer = await readConnectorReturnStatus(this.cloud, attempt, {
        verifier: attempt.verifier,
      });
      if (this.live() && this.attempt === attempt && epoch === this.epoch)
        await this.accept(attempt, answer, "status");
    } catch (error) {
      if (!this.live() || epoch !== this.epoch || this.attempt !== attempt)
        return;
      if (
        error instanceof ConnectorReturnRefusal &&
        [
          "connector_callback_forbidden",
          "connector_app_update_required",
        ].includes(error.code)
      ) {
        this.fail(error.code, null);
      } else {
        this.update({ kind: "pending" }, false, null);
      }
    } finally {
      if (this.checking === epoch) this.checking = null;
    }
  }

  refresh(): void {
    const attempt = this.attempt;
    if (
      !attempt ||
      this.view.busy ||
      !this.live() ||
      this.checking === this.epoch ||
      this.previewing === this.epoch
    )
      return;
    const epoch = this.epoch;
    void runConnectorOperation(this.app.client, async () => {
      if (epoch === this.epoch && this.attempt === attempt)
        await this.reconcile(attempt);
    });
  }

  cancel(): void {
    if (!this.live() || this.cancelling) return;
    const attempt = this.attempt;
    this.cancelling = true;
    this.claimingReceipt = null;
    this.epoch++;
    this.queuedReceipt = null;
    if (!attempt) {
      this.remove();
      return;
    }
    this.update({ kind: "pending" }, true, null);
    void runConnectorOperation(this.app.client, async () => {
      if (!this.live() || this.attempt !== attempt) return;
      try {
        const answer = await cancelConnectorReturn(this.cloud, attempt, {
          verifier: attempt.verifier,
        });
        await this.accept(attempt, answer, "cancel");
      } catch {
        await this.reconcile(attempt);
      }
    });
  }

  private drainReceipt(): void {
    const receipt = this.queuedReceipt;
    this.queuedReceipt = null;
    if (receipt !== null) this.deliver(receipt);
  }
  deliver(receipt: string): void {
    if (this.cancelling || this.claimingReceipt === receipt) return;
    if (this.view.state.kind === "pending") {
      this.queuedReceipt ??= receipt;
      this.refresh();
      return;
    }
    if (this.view.busy) {
      this.queuedReceipt ??= receipt;
      return;
    }
    this.submit({ kind: "receipt", receipt });
  }

  preview(
    code: string,
    current: () => boolean,
    report: (result: ConnectorPreview) => void,
  ): number | null {
    const attempt = this.attempt;
    const phaseId = attempt?.phaseId;
    if (
      !attempt ||
      !phaseId ||
      this.view.state.kind !== "waiting" ||
      this.view.busy ||
      this.view.exhausted
    )
      return null;
    if (attempt.expiresAtMs <= Date.now()) {
      this.refresh();
      return null;
    }
    const epoch = ++this.epoch;
    this.previewing = epoch;
    const live = () =>
      current() &&
      this.live() &&
      this.attempt === attempt &&
      epoch === this.epoch &&
      this.view.state.kind === "waiting";
    void runConnectorOperation(this.app.client, async () => {
      try {
        if (!live()) return;
        // The browser can advance without focusing the app. Bind the typed
        // proof to the phase the authenticated read actually observed.
        const status = await readConnectorReturnStatus(this.cloud, attempt, {
          verifier: attempt.verifier,
        });
        if (!live()) return;
        if (
          status.result.kind !== "waiting" ||
          status.expiresAtMs <= Date.now()
        ) {
          await this.accept(attempt, status, "status");
          return;
        }
        if (
          status.phaseId !== attempt.phaseId ||
          status.expiresAtMs !== attempt.expiresAtMs
        ) {
          const record = {
            ...attempt,
            phaseId: status.phaseId,
            expiresAtMs: status.expiresAtMs,
          };
          await this.app.store.save(this.app.scope, record);
          if (!live()) return;
          attempt.phaseId = record.phaseId;
          attempt.expiresAtMs = record.expiresAtMs;
          this.retain(attempt);
        }
        const answer = await previewConnectorReturn(this.cloud, attempt, {
          verifier: attempt.verifier,
          phaseId: status.phaseId,
          code,
        });
        if (!live()) return;
        if (answer.result.kind === "preview") {
          report({ kind: "verified", label: answer.result.workspaceLabel });
        } else {
          await this.accept(attempt, answer, "claim");
        }
      } catch (error) {
        if (!live()) return;
        this.previewFailed(error, report);
      } finally {
        if (this.previewing === epoch) this.previewing = null;
      }
    });
    return epoch;
  }

  private previewFailed(
    error: unknown,
    report: (result: ConnectorPreview) => void,
  ): void {
    if (
      error instanceof ConnectorReturnRefusal &&
      error.reason === "code_exhausted"
    ) {
      this.exhaust();
      return;
    }
    if (
      error instanceof ConnectorReturnRefusal &&
      error.reason === "wrong_code"
    )
      report({ kind: "wrong_code", line: WRONG_CODE });
    else
      report({
        kind: "error",
        line: connectRefusalLine(refusalCode(error)),
      });
  }

  previewDeadline(epoch: number): number | null {
    const attempt = this.attempt;
    return this.epoch === epoch &&
      attempt &&
      this.view.state.kind === "waiting" &&
      !this.view.busy &&
      !this.view.exhausted &&
      attempt.expiresAtMs > Date.now()
      ? attempt.expiresAtMs
      : null;
  }

  private exhaust(): void {
    this.view = { ...this.view, exhausted: true };
    this.update({ kind: "waiting", copied: false }, false, EXHAUSTED);
  }

  submit(action: Claim): void {
    const attempt = this.attempt;
    const phaseId = attempt?.phaseId;
    if (
      !this.live() ||
      !attempt ||
      !phaseId ||
      this.cancelling ||
      this.view.busy
    )
      return;
    const state = this.view.state;
    if (!claimAllowed(action, this.view, attempt.copies)) return;
    if (attempt.expiresAtMs <= Date.now()) {
      this.refresh();
      return;
    }
    const epoch = ++this.epoch;
    this.claimingReceipt = action.kind === "receipt" ? action.receipt : null;
    const copy = action.kind === "copy" ? requestCopy(this.app) : null;
    this.update(state, true, null);
    void runConnectorOperation(this.app.client, async () => {
      const current = () =>
        this.live() && epoch === this.epoch && this.attempt === attempt;
      const { verifier } = attempt;
      try {
        if (!current()) return;
        let answer: ConnectorReturnEnvelope;
        if (action.kind === "copy") {
          answer = await relaunchConnectorReturn(this.cloud, attempt, {
            verifier,
            phaseId,
          });
        } else if (action.kind === "jira") {
          answer = await chooseConnectorReturn(this.cloud, attempt, {
            verifier,
            phaseId,
            choice: action,
          });
        } else {
          answer = await redeemConnectorReturn(this.cloud, attempt, {
            verifier,
            proof: action.kind === "code" ? { ...action, phaseId } : action,
          });
        }
        if (current()) await this.accept(attempt, answer, copy ?? "claim");
      } catch (error) {
        if (!current()) return;
        if (error instanceof ConnectorReturnRefusal) {
          if (error.reason === "code_exhausted") {
            this.exhaust();
            return;
          }
          if (error.reason === "wrong_code") {
            this.update(state, false, WRONG_CODE);
            return;
          }
          if (
            action.kind === "copy" &&
            error.code === "connector_return_limited"
          ) {
            this.update(
              state,
              false,
              connectRefusalLine("connector_return_unavailable"),
            );
            return;
          }
        }
        await this.reconcile(attempt);
      } finally {
        copy?.resolve(null);
        if (epoch === this.epoch) this.claimingReceipt = null;
      }
    });
  }
}

interface CopyRequest {
  readonly resolve: (nonce: string | null) => void;
  readonly written: Promise<boolean>;
}

function requestCopy(app: ConnectorRuntime): CopyRequest {
  const { promise, resolve } = Promise.withResolvers<string | null>();
  // Begin in the user gesture, observing failure even before the response.
  const written = (async () => {
    try {
      await app.copyLaunch(promise);
      return true;
    } catch {
      return false;
    }
  })();
  return { resolve, written };
}

type Claim =
  | { kind: "copy" }
  | { kind: "receipt"; receipt: string }
  | { kind: "jira"; cloudId: string }
  | { kind: "code"; code: string };

export function returnActions(view: ReturnView) {
  const current = () => {
    const owner = owners.get(view.key);
    return owner?.live() && owner.view.phase === view.phase ? owner : null;
  };
  return {
    cancel: () => current()?.cancel(),
    refresh: () => current()?.refresh(),
    submit: (action: Exclude<Claim, { kind: "receipt" }>) =>
      current()?.submit(action),
    preview: (
      code: string,
      valid: () => boolean,
      report: (result: ConnectorPreview) => void,
    ) => current()?.preview(code, valid, report) ?? null,
    previewDeadline: (epoch: number) =>
      current()?.previewDeadline(epoch) ?? null,
  };
}

export async function beginConnector(
  press: ConnectorPress,
  app: ConnectorRuntime,
): Promise<void> {
  if (!press.current() || !press.lifetime() || !app.stillCurrent(press.cloud))
    return;
  const row = press.target.kind === "service" ? press.target.row : null;
  const key = connectorKey(
    press.environmentId,
    row?.catalogueId ?? null,
    press.target.kind === "custom" ? press.target.serverId : null,
  );
  const prior = owners.get(key);
  if (prior?.live() && prior.view.state.kind !== "failed") {
    prior.refresh();
    return;
  }
  const owner = new Connection(key, press, app);
  owners.set(key, owner);
  publish();
  await runConnectorOperation(app.client, () =>
    owner.start(press.target, true),
  );
}
