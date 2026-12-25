import {
  connectorServiceConnection,
  type ConnectorServiceActionSnapshot,
  type EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import {
  connectorFailureLine,
  type ConnectorFailure,
  type ConnectorFailureLine,
} from "@traycer/protocol/environment/connector-list";
import {
  canCancelReturn,
  connectorKey,
  dismissFailedReturn,
  returnActions,
  returnView,
  subscribeReturns,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import {
  readService,
  sameInstallSnapshot,
  type GithubChoice,
} from "@/components/settings/environment/connector-selection";
import { connectFromSettings } from "@/components/settings/environment/unified-connector-connect";
import type { Remote } from "../../../../live/directory/rpc";
import { onAccountLeft } from "../../../auth/account-scope";
import { authService } from "../../../auth/session";
import { startConnectorReturns } from "./returns";

export interface ConnectedConnector {
  /** The account that can start bots, `null` where the service has none. */
  readonly installKey: string | null;
  readonly github: GithubChoice | null;
}

export type VisitStep =
  | { readonly kind: "reading" }
  | { readonly kind: "attempt"; readonly view: ReturnView }
  | { readonly kind: "failed"; readonly failure: ConnectorFailureLine }
  /** GitHub sent the request to an owner of the account. */
  | { readonly kind: "requested" }
  | { readonly kind: "closed" };

function connectedInstallKey(row: EnvironmentConnectorSummary): string | null {
  const key = row.actionSnapshot.install?.installKey;
  if (row.events?.status !== "connected" || key === undefined) return null;
  return row.events.installs.some(
    ({ id, status }) => id === key && status === "connected",
  )
    ? key
    : null;
}

const open = new Set<ConnectorVisit>();

/** One press of Connect, from the service's sign-in page to its answer. */
export class ConnectorVisit {
  private step: VisitStep = { kind: "reading" };
  private readonly listeners = new Set<() => void>();
  private readonly key: string;
  private readonly unsubscribe: () => void;
  /** An attempt was seen, so its absence means that it ended. */
  private attempted = false;
  private settling = false;
  /** The install of a service that was connected when the visit began. */
  private before:
    | ConnectorServiceActionSnapshot["install"]
    | "unconnected"
    | "unread" = "unread";

  constructor(
    private readonly target: {
      readonly environmentId: string;
      readonly catalogueId: string;
      readonly name: string;
      readonly remote: Remote | null;
      /** Opens the service's page even where it is connected already. */
      readonly reconnect: boolean;
    },
    private readonly answered: (answer: ConnectedConnector | null) => void,
  ) {
    this.key = connectorKey(target.environmentId, target.catalogueId, null);
    this.unsubscribe = subscribeReturns(() => this.follow());
    open.add(this);
  }

  readonly get = (): VisitStep => this.step;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  async start(): Promise<void> {
    const { environmentId, catalogueId, name, remote, reconnect } = this.target;
    this.attempted = false;
    this.show({ kind: "reading" });
    this.forgetFailure();
    try {
      await startConnectorReturns(remote);
      const cloud = authService.environmentCloud();
      const row = await readService(cloud, environmentId, catalogueId);
      if (!this.live()) return;
      if (row === undefined) {
        this.refuse("connector_not_ready");
        return;
      }
      const connected =
        !("github" in row) && connectorServiceConnection(row) === "connected";
      if (this.before === "unread")
        this.before = connected ? row.actionSnapshot.install : "unconnected";
      if (connected && this.renewed(row)) {
        this.finish({ installKey: connectedInstallKey(row), github: null });
        return;
      }
      await connectFromSettings({
        environmentId,
        cloud,
        name,
        read: null,
        current: () => this.live(),
        lifetime: () => this.live(),
        refused: (code, _serverId, failed) => {
          // A failed attempt says so itself.
          if (failed === null) this.refuse(code);
        },
        target:
          "github" in row
            ? {
                kind: "github",
                row,
                account: null,
                connected: (github) =>
                  this.finish({ installKey: github.installKey, github }),
              }
            : { kind: "service", row, reconnect },
      });
      // An attempt begun elsewhere, as in Settings, is taken up as it stands.
      this.follow();
    } catch {
      this.refuse("connector_return_unavailable");
    }
  }

  /** The person left. A connection that is being made is left to finish. */
  close(): void {
    const view = returnView(this.key);
    const cancels = this.live() && view !== null && canCancelReturn(view);
    this.finish(null);
    if (cancels) returnActions(view).cancel();
    else this.forgetFailure();
  }

  private forgetFailure(): void {
    const view = returnView(this.key);
    if (view !== null) dismissFailedReturn(view);
  }

  /** A reconnect is done once another install has taken the first one's place. */
  private renewed(row: EnvironmentConnectorSummary): boolean {
    return (
      !this.target.reconnect ||
      this.before === "unread" ||
      this.before === "unconnected" ||
      !sameInstallSnapshot(row.actionSnapshot.install, this.before)
    );
  }

  private live(): boolean {
    return this.step.kind !== "closed";
  }

  private show(step: VisitStep): void {
    if (!this.live()) return;
    this.step = step;
    for (const listener of this.listeners) listener();
  }

  private finish(answer: ConnectedConnector | null): void {
    if (!this.live()) return;
    this.unsubscribe();
    open.delete(this);
    this.show({ kind: "closed" });
    this.answered(answer);
  }

  private refuse(code: string): void {
    this.fail({ code, reason: null, approvalUrl: null });
  }

  private fail(failure: ConnectorFailure): void {
    const { catalogueId, name } = this.target;
    this.show({
      kind: "failed",
      failure: connectorFailureLine(failure, {
        catalogueId,
        name,
        environment: null,
      }),
    });
  }

  private follow(): void {
    const view = returnView(this.key);
    if (view === null) {
      if (this.attempted) void this.settle();
      return;
    }
    this.attempted = true;
    if (view.state.kind === "failed")
      this.fail(
        view.failure ?? { code: "unknown", reason: null, approvalUrl: null },
      );
    else this.show({ kind: "attempt", view });
  }

  /** An attempt that ended without failing leaves its result with the service. */
  private async settle(): Promise<void> {
    if (this.settling || !this.live()) return;
    this.settling = true;
    this.show({ kind: "reading" });
    const { environmentId, catalogueId } = this.target;
    try {
      const row = await readService(
        authService.environmentCloud(),
        environmentId,
        catalogueId,
      );
      if (returnView(this.key) !== null) return;
      if (
        row !== undefined &&
        connectorServiceConnection(row) === "connected" &&
        this.renewed(row)
      )
        this.finish({ installKey: connectedInstallKey(row), github: null });
      else if (row?.events?.status === "awaiting_approval")
        this.show({ kind: "requested" });
      else this.finish(null);
    } catch {
      this.refuse("connector_return_unavailable");
    } finally {
      this.settling = false;
    }
  }
}

onAccountLeft(() => {
  for (const visit of open) visit.close();
});
