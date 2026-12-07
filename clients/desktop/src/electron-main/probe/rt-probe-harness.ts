/**
 * probe/rt-p1 and probe/rt-p2 only (never merged, never the base of a
 * product branch). Inert unless `TRAYCER_RT_PROBE_DIR` names a folder.
 *
 * In the main process it builds what `rt-p1-electron-partition-proxy` asks
 * for, and `rt-p2-per-tab-proxy-credential` reuses:
 *  1. a fresh partition per probe (`ensureBrowserViewSessionForPartition`, so
 *     the browser-view policy and the request gate are installed), then
 *     `setProxy` with one proxy for every scheme and `<-loopback>`, awaited
 *     before the guest's gate opens;
 *  2. the app-local proxy (`@traycer-clients/shared/probe/rt-proxy-core`) on
 *     127.0.0.1, a random port, credential required;
 *  3. layer B upstream: `loopbackGrant.create` + one `loopbackTunnel.open`
 *     per connection with `openHostTunnel`, on a relay session main opens to
 *     the VM with main's own verified sign-in and host tokens (the options of
 *     `browser-sessions-transport.ts:413-456`, with no jar sign-in carried);
 *  4. modes A and B, switched per run;
 *  5. guests born through `mintAttachmentGrant` / `installWebviewAttachGuards`
 *     in a probe window, so every request but `about:blank` is cancelled
 *     until main is done;
 *  6. a `login` handler that answers only this proxy's challenges, per
 *     partition (P1) or per tab with a credential minted per webContents
 *     (P2), and leaves every other challenge to the existing handler.
 *
 * It is driven over a control socket on 127.0.0.1 whose port and token are
 * written to `<dir>/control.json` (0600). Credentials are logged by label
 * only; tokens never.
 */
import {
  app,
  BrowserWindow,
  netLog,
  session,
  webContents as electronWebContents,
  type Session,
  type WebContents,
} from "electron";
import http from "node:http";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CURRENT_CLIENT_COMPATIBILITY_EPOCH,
  type FirstPartyClientIdentity,
} from "@traycer/protocol/framework/index";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { BearerSourceProvider } from "@traycer-clients/shared/auth/bearer-source";
import type { HostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { createRemoteHostTransport } from "@traycer-clients/shared/host-transport/remote/index";
import { createWhatwgStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory";
import {
  startProbeProxy,
  type ProbeCredential,
  type ProbeDestinationMode,
  type ProbeLogEvent,
  type ProbeProxy,
} from "@traycer-clients/shared/probe/rt-proxy-core";
import { TunnelUpstream } from "@traycer-clients/shared/probe/rt-tunnel-upstream";
import { withDataRootPaths } from "@traycer/protocol/config/data-root";
// probe only: the staging CLI's relay opener, reused so main can open the VM
// session with the owner's stored CLI sign-in (lead's option, see setup).
import { openProbeRelay } from "../../../../traycer-cli/src/probe/rt-relay";
import { setRtProbeRelayVia } from "../../../../traycer-cli/src/internal/cli-websocket";
import { ensureBrowserViewSessionForPartition } from "../browser-view/browser-session";
import {
  installWebviewAttachGuards,
  mintAttachmentGrant,
} from "../browser-view/webview-guest-birth";

export const RT_PROBE_DIR_ENV = "TRAYCER_RT_PROBE_DIR";
const RT_PROBE_NETLOG_FILE_ENV = "TRAYCER_RT_PROBE_NETLOG_FILE";
/** The real data root whose `cli/staging` store holds the owner's CLI sign-in. */
const RT_PROBE_CLI_DATA_ROOT_ENV = "TRAYCER_RT_PROBE_CLI_DATA_ROOT";
const PROBE_WINDOW_ID = "rt-probe-window";

function probeDir(): string | null {
  const value = process.env[RT_PROBE_DIR_ENV];
  return value === undefined || value.length === 0 ? null : value;
}

/** Before `ready`: downloads land in the probe folder; optional whole-run net log. */
export function applyRtProbeSwitches(): void {
  const dir = probeDir();
  if (dir === null) return;
  mkdirSync(join(dir, "downloads"), { recursive: true });
  app.setPath("downloads", join(dir, "downloads"));
  const whole = process.env[RT_PROBE_NETLOG_FILE_ENV];
  if (whole !== undefined && whole.length > 0) {
    app.commandLine.appendSwitch("log-net-log", whole);
    app.commandLine.appendSwitch("net-log-capture-mode", "Default");
  }
}

export interface RtProbeHarnessDeps {
  readonly resolveRow: (hostId: string) => Promise<HostDirectoryEntry | null>;
  readonly authnBaseUrl: () => string;
  readonly bearer: BearerSourceProvider;
  readonly cloudAuthorized: () => boolean;
  readonly userId: () => string | null;
  readonly hostTokens: HostTokenSource;
  readonly appVersion: string | null;
}

interface ProbePartition {
  readonly name: string;
  readonly session: Session;
  readonly proxied: boolean;
  readonly proxyApplied: Promise<number>;
  readonly createdAt: number;
  credential: { readonly header: string; readonly user: string; readonly pass: string } | null;
  gateCancelled: number;
  errors: Record<string, number>;
  /** Row 10: answer this partition's challenges with a wrong credential once, then cancel. */
  wrongCredential: boolean;
  wrongAnswered: number;
}

interface ProbeGuest {
  readonly id: number;
  readonly label: string;
  readonly task: string;
  readonly partition: string;
  readonly registrationId: string;
  readonly contents: WebContents;
  readonly bornAt: number;
  readyAt: number | null;
  logins: number;
  credential: { readonly header: string; readonly user: string; readonly pass: string } | null;
  retiredCredentials: string[];
}

interface Relay {
  readonly createGrant: (epicId: string) => Promise<unknown>;
  readonly cut: (reason: string) => void;
  readonly close: () => void;
}

class Harness {
  private readonly log = (event: ProbeLogEvent): void => {
    appendFileSync(join(this.dir, "proxy.jsonl"), `${JSON.stringify({ t: Date.now(), ...event })}\n`);
  };
  private readonly note = (event: ProbeLogEvent): void => {
    appendFileSync(join(this.dir, "harness.jsonl"), `${JSON.stringify({ t: Date.now(), ...event })}\n`);
  };
  private mode: ProbeDestinationMode = "A";
  private credentialMode: "partition" | "per-tab" | "carrier" = "partition";
  private realmMode: "fixed" | "per-challenge" = "fixed";
  private realmCounter = 0;
  private proxy: ProbeProxy | null = null;
  private upstream: TunnelUpstream | null = null;
  private keepGrantOnLinkDrop = false;
  private relay: Relay | null = null;
  private readonly tasks = new Map<string, string>();
  private readonly partitions = new Map<string, ProbePartition>();
  private readonly guests = new Map<number, ProbeGuest>();
  private readonly credentials = new Map<string, ProbeCredential>();
  private readonly loginEvents: ProbeLogEvent[] = [];
  private readonly downloads: ProbeLogEvent[] = [];
  private probeWindow: BrowserWindow | null = null;
  // Mode B mitigation: extra renderer switches for one birth, keyed by its
  // registration id, applied after the production hardening has run.
  private readonly rendererArgsByRegistration = new Map<string, readonly string[]>();
  private netLogPath: string | null = null;
  private headerVariant = false;

  constructor(
    private readonly dir: string,
    private readonly deps: RtProbeHarnessDeps,
  ) {}

  installLoginHandler(): void {
    app.prependListener("login", (event, contents, request, authInfo, callback) => {
      const proxy = this.proxy;
      if (
        proxy === null ||
        !authInfo.isProxy ||
        authInfo.host !== "127.0.0.1" ||
        authInfo.port !== proxy.port
      ) {
        this.note({ ev: "login-other", isProxy: authInfo.isProxy, port: authInfo.port });
        return;
      }
      event.preventDefault();
      const contentsId = contents?.id ?? null;
      const guest = contentsId === null ? null : (this.guests.get(contentsId) ?? null);
      const partitionName =
        guest?.partition ??
        (contents === null ? null : (this.partitionOfSession(contents.session)?.name ?? null));
      const host = (() => {
        try {
          return new URL(request.url).host;
        } catch {
          return null;
        }
      })();
      let credential: { readonly user: string; readonly pass: string } | null = null;
      let label: string;
      if (this.credentialMode === "per-tab" && guest !== null) {
        if (guest.credential === null) {
          guest.credential = this.mint(guest.label, guest.task);
        }
        credential = guest.credential;
        label = guest.label;
      } else if (partitionName !== null && this.partitions.get(partitionName)?.wrongCredential === true) {
        const partition = this.partitions.get(partitionName);
        if (partition !== undefined && partition.wrongAnswered === 0) {
          partition.wrongAnswered += 1;
          credential = { user: "wrong", pass: randomBytes(12).toString("base64url") };
        }
        label = `wrong:${partitionName}`;
      } else if (partitionName !== null) {
        const partition = this.partitions.get(partitionName);
        if (partition !== undefined) {
          if (partition.credential === null) {
            // Carrier mode: a fresh partition credential carries nothing until
            // main names a carrier for the partition.
            partition.credential = this.mint(`p:${partition.name}`, this.credentialMode === "carrier" ? "none" : "A");
          }
          credential = partition.credential;
        }
        label = `p:${partitionName}`;
      } else {
        label = "unknown-contents";
      }
      if (guest !== null) guest.logins += 1;
      const loginEvent = {
        ev: "login",
        wc: contentsId,
        guest: guest?.label ?? null,
        partition: partitionName,
        answered: credential === null ? "cancelled" : label,
        realm: authInfo.realm,
        host,
      };
      this.loginEvents.push(loginEvent);
      this.note(loginEvent);
      if (credential === null) {
        callback();
        return;
      }
      callback(credential.user, credential.pass);
    });
  }

  private mint(
    label: string,
    task: string,
  ): { readonly header: string; readonly user: string; readonly pass: string } {
    const user = `t${randomBytes(6).toString("hex")}`;
    const pass = randomBytes(24).toString("base64url");
    const header = `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
    this.credentials.set(header, { label, taskKey: task });
    this.note({ ev: "minted", label, task });
    return { header, user, pass };
  }

  private partitionOfSession(target: Session): ProbePartition | null {
    for (const partition of this.partitions.values()) {
      if (partition.session === target) return partition;
    }
    return null;
  }

  private async openRelay(hostId: string): Promise<void> {
    const row = await this.deps.resolveRow(hostId);
    if (row === null || !isRemoteHostDirectoryEntry(row) || row.websocketUrl === null) {
      throw new Error("the VM's row is not a remote host this account can reach");
    }
    const userId = this.deps.userId();
    if (userId === null) throw new Error("main has no verified sign-in");
    const clientIdentity: FirstPartyClientIdentity = {
      kind: "desktop",
      compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
      appVersion: this.deps.appVersion,
    };
    const remote = createRemoteHostTransport<HostRpcRegistry, HostStreamRpcRegistry>({
      hostId: row.hostId,
      userId,
      relayAttachUrl: row.websocketUrl,
      authnBaseUrl: this.deps.authnBaseUrl(),
      hostPublicKey: row.publicKey,
      bearer: this.deps.bearer,
      hostTokens: this.deps.hostTokens,
      // No jar sign-in is ever carried on the probe's session.
      opensReleasedWay: () => false,
      confirmRowBeforeSignIn: null,
      door: null,
      showsNobodySignedIn: false,
      onState: () => undefined,
      cloudAuthorized: this.deps.cloudAuthorized,
      auth: null,
      clock: null,
      rpcRegistry: hostRpcRegistry,
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory: createWhatwgStreamWebSocketFactory(),
      requestId: () => randomUUID(),
      evidence: NO_TRANSPORT_EVIDENCE,
      clientIdentity,
      proactiveWakeEligible: false,
    });
    if (remote === null) throw new Error("no remote transport for the VM");
    remote.session.start();
    const authority = () => {
      const bearer = this.deps.bearer();
      if (bearer === null) throw new Error("signed out");
      return {
        authority: {
          endpoint: { hostId: row.hostId, websocketUrl: row.websocketUrl ?? "" },
          bearer,
          abortSignal: AbortSignal.timeout(45_000),
        },
        idempotencyKey: null,
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
      };
    };
    this.upstream = new TunnelUpstream({
      createGrant: (epicId) =>
        remote.messenger.request("loopbackGrant.create", { epicId }, authority()),
      releaseGrant: (grantId) =>
        remote.messenger.request("loopbackGrant.release", { grantId }, authority()),
      openStream: (request) => remote.streamClient.subscribe("loopbackTunnel.open", request),
      log: this.log,
    });
    this.relay = {
      createGrant: (epicId) =>
        remote.messenger.request("loopbackGrant.create", { epicId }, authority()),
      cut: (reason) => remote.session.forceReconnect(reason),
      close: () => remote.session.close(),
    };
  }

  /**
   * The relay session opened in this process with the staging CLI's stored
   * sign-in (the sandbox owner's), every CLI path read under the real data
   * root while this desktop's own data root stays the probe home.
   */
  private async openCliRelay(hostId: string): Promise<void> {
    const realRoot = process.env[RT_PROBE_CLI_DATA_ROOT_ENV];
    if (realRoot === undefined || realRoot.length === 0) {
      throw new Error("no CLI data root for the probe sign-in");
    }
    const inRoot = <T>(run: () => T): T => withDataRootPaths(realRoot, run);
    const relay = await inRoot(() => openProbeRelay(hostId));
    this.upstream = new TunnelUpstream({
      createGrant: (epicId) => inRoot(() => relay.createGrant(epicId)),
      releaseGrant: (grantId) => inRoot(() => relay.releaseGrant(grantId)),
      openStream: (request) => inRoot(() => relay.openStream(request)),
      log: this.log,
    });
    this.upstream.keepGrantOnLinkDrop = this.keepGrantOnLinkDrop;
    this.relay = {
      createGrant: (epicId) => inRoot(() => relay.createGrant(epicId)),
      // The redial re-mints with the CLI sign-in, so it must start inside the
      // CLI data root like every other call on this session.
      cut: (reason) => inRoot(() => relay.cutLink(reason)),
      close: () => inRoot(() => relay.close()),
    };
    this.note({ ev: "relay-open", signIn: "staging-cli", hostKind: relay.hostRow.kind });
  }

  private async ensureProxy(): Promise<ProbeProxy> {
    if (this.proxy !== null) return this.proxy;
    this.proxy = await startProbeProxy({
      realm: () =>
        this.realmMode === "fixed" ? "traycer-rt-probe" : `traycer-rt-probe-${(this.realmCounter += 1)}`,
      lookupCredential: (header) => (header === null ? null : (this.credentials.get(header) ?? null)),
      mode: () => this.mode,
      openLoopback: (request) => {
        const upstream = this.upstream;
        if (upstream === null) return Promise.reject(new Error("no relay"));
        const epicId = this.tasks.get(request.credential.taskKey);
        if (epicId === undefined) return Promise.reject(new Error("unknown task"));
        return upstream.open({
          epicId,
          taskLabel: request.credential.taskKey,
          connId: request.connId,
          port: request.port,
          address: request.address,
        });
      },
      log: this.log,
    });
    return this.proxy;
  }

  private async ensureWindow(): Promise<BrowserWindow> {
    if (this.probeWindow !== null && !this.probeWindow.isDestroyed()) return this.probeWindow;
    const window = new BrowserWindow({
      width: 1200,
      height: 800,
      title: "rt probe",
      show: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: true,
        backgroundThrottling: false,
        partition: "rt-probe-shell",
      },
    });
    installWebviewAttachGuards(window.webContents, PROBE_WINDOW_ID);
    // Registered after the guards, so it runs after `hardenGuestPreferences`
    // has reset the guest's preferences.
    window.webContents.on("will-attach-webview", (_event, webPreferences, params: Record<string, string>) => {
      const registrationId = (params.src ?? "").split("#")[1] ?? "";
      const rendererArgs = this.rendererArgsByRegistration.get(registrationId);
      if (rendererArgs === undefined) return;
      this.rendererArgsByRegistration.delete(registrationId);
      webPreferences.additionalArguments = [...rendererArgs];
      this.note({ ev: "guest-renderer-args", count: rendererArgs.length });
    });
    await window.loadURL("data:text/html,<!doctype html><title>rt probe</title><body style='margin:0'></body>");
    this.probeWindow = window;
    return window;
  }

  private async createPartition(
    name: string,
    proxied: boolean,
    proxyDelayMs: number,
    proxyRules: string | null,
  ): Promise<ProbePartition> {
    if (this.partitions.has(name)) throw new Error("partition exists");
    const proxy = await this.ensureProxy();
    const created = performance.now();
    const target = ensureBrowserViewSessionForPartition(name);
    // Row 8: setProxy may be held back so a guest born at once navigates while
    // its partition still has no proxy; only the gate stands in the way.
    const held = proxyDelayMs > 0 ? new Promise<void>((resolve) => setTimeout(resolve, proxyDelayMs)) : Promise.resolve();
    const proxyApplied = proxied
      ? held.then(() => target
          .setProxy({
            mode: "fixed_servers",
            proxyRules: proxyRules ?? `127.0.0.1:${proxy.port}`,
            proxyBypassRules: "<-loopback>",
          }))
          .then(() => Math.round(performance.now() - created))
      : Promise.resolve(0);
    const partition: ProbePartition = {
      name,
      session: target,
      proxied,
      proxyApplied,
      createdAt: Date.now(),
      credential: null,
      gateCancelled: 0,
      errors: {},
      wrongCredential: false,
      wrongAnswered: 0,
    };
    target.webRequest.onErrorOccurred((details) => {
      if (details.error === "net::ERR_BLOCKED_BY_CLIENT") partition.gateCancelled += 1;
      partition.errors[details.error] = (partition.errors[details.error] ?? 0) + 1;
    });
    target.on("will-download", (_event, item) => {
      const record = { ev: "will-download", partition: name, host: (() => { try { return new URL(item.getURL()).host; } catch { return null; } })() };
      this.downloads.push(record);
      this.note(record);
    });
    this.partitions.set(name, partition);
    return partition;
  }

  private async birth(args: {
    readonly partition: string;
    readonly label: string;
    readonly task: string;
    readonly url: string | null;
    readonly early: boolean;
    readonly webrtcPolicy: string | null;
    readonly disableBlinkFeatures: string | null;
    readonly rendererArgs: readonly string[] | null;
  }): Promise<{ readonly id: number; readonly proxyAppliedMs: number; readonly readyMs: number; readonly osPid: number }> {
    const partition = this.partitions.get(args.partition);
    if (partition === undefined) throw new Error("no such partition");
    const window = await this.ensureWindow();
    const started = performance.now();
    let guestContents: WebContents | null = null;
    const grant = mintAttachmentGrant({
      windowId: PROBE_WINDOW_ID,
      partition: partition.name,
      onAttached: async (guest) => {
        guestContents = guest;
        if (args.webrtcPolicy !== null) {
          guest.setWebRTCIPHandlingPolicy(
            args.webrtcPolicy as Parameters<WebContents["setWebRTCIPHandlingPolicy"]>[0],
          );
        }
        if (args.early && args.url !== null) {
          // Row 8: the page asks to navigate before main is done; the gate must cancel it.
          const early = `${args.url}${args.url.includes("?") ? "&" : "?"}early=1`;
          void guest.loadURL(early).catch(() => undefined);
        }
        await partition.proxyApplied;
      },
      onExpired: null,
    });
    const registrationId = grant.mount.registrationId;
    if (args.rendererArgs !== null) this.rendererArgsByRegistration.set(registrationId, args.rendererArgs);
    await window.webContents.executeJavaScript(
      `(() => { const w = document.createElement('webview'); w.setAttribute('partition', ${JSON.stringify(partition.name)}); ${args.disableBlinkFeatures === null ? "" : `w.setAttribute('disableblinkfeatures', ${JSON.stringify(args.disableBlinkFeatures)});`} w.setAttribute('src', ${JSON.stringify(`about:blank#${registrationId}`)}); w.dataset.reg = ${JSON.stringify(registrationId)}; w.style.cssText = 'width:300px;height:200px;display:inline-block;border:1px solid #ccc'; document.body.appendChild(w); return true; })()`,
    );
    await grant.ready;
    const contents = guestContents as WebContents | null;
    if (contents === null) throw new Error("guest never attached");
    const readyMs = Math.round(performance.now() - started);
    const guest: ProbeGuest = {
      id: contents.id,
      label: args.label,
      task: args.task,
      partition: partition.name,
      registrationId,
      contents,
      bornAt: Date.now(),
      readyAt: Date.now(),
      logins: 0,
      credential: null,
      retiredCredentials: [],
    };
    this.guests.set(contents.id, guest);
    contents.once("destroyed", () => {
      this.note({ ev: "guest-destroyed", id: guest.id, label: guest.label });
    });
    if (args.url !== null) void contents.loadURL(args.url).catch(() => undefined);
    return { id: contents.id, proxyAppliedMs: await partition.proxyApplied, readyMs, osPid: contents.getOSProcessId() };
  }

  private guest(id: unknown): ProbeGuest {
    const guest = this.guests.get(Number(id));
    if (guest === undefined || guest.contents.isDestroyed()) throw new Error("no such guest");
    return guest;
  }

  private async navigate(id: unknown, url: string, timeoutMs: number): Promise<ProbeLogEvent> {
    const guest = this.guest(id);
    const started = performance.now();
    try {
      await Promise.race([
        guest.contents.loadURL(url),
        new Promise((_, reject) => setTimeout(() => reject(new Error("navigate timeout")), timeoutMs)),
      ]);
      return { ok: true, ms: Math.round(performance.now() - started), url: guest.contents.getURL() };
    } catch (error) {
      return {
        ok: false,
        ms: Math.round(performance.now() - started),
        error: error instanceof Error ? error.message.slice(0, 200) : String(error),
        url: guest.contents.getURL(),
      };
    }
  }

  private async closeGuest(id: unknown): Promise<boolean> {
    const guest = this.guest(id);
    const window = await this.ensureWindow();
    const removed = (await window.webContents.executeJavaScript(
      `(() => { const w = document.querySelector('webview[data-reg=${JSON.stringify(guest.registrationId)}]'); if (!w) return false; w.remove(); return true; })()`,
    )) as boolean;
    if (guest.credential !== null) {
      guest.retiredCredentials.push(guest.credential.header);
      // The credential stays known to the proxy so a later use of it is
      // attributed (and logged) as the closed tab's, which row 6 asks for.
    }
    this.guests.delete(guest.id);
    return removed;
  }

  private memory(): ProbeLogEvent {
    let availableBytes: number | null = null;
    try {
      const text = execFileSync("vm_stat", { encoding: "utf8" });
      const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? "16384");
      const pages = (name: string): number =>
        Number(new RegExp(`${name}:\\s+(\\d+)`).exec(text)?.[1] ?? "0");
      availableBytes =
        (pages("Pages free") + pages("Pages inactive") + pages("Pages speculative") + pages("Pages purgeable")) *
        pageSize;
    } catch {
      availableBytes = null;
    }
    const metrics = app.getAppMetrics();
    const workingSetKb = metrics.reduce((sum, metric) => sum + metric.memory.workingSetSize, 0);
    return {
      osFreeBytes: os.freemem(),
      vmStatAvailableBytes: availableBytes,
      appWorkingSetBytes: workingSetKb * 1024,
      processes: metrics.length,
    };
  }

  async handle(op: string, args: Record<string, unknown>): Promise<unknown> {
    switch (op) {
      case "versions":
        return {
          electron: process.versions.electron,
          chrome: process.versions.chrome,
          node: process.versions.node,
          app: this.deps.appVersion,
        };
      case "setup": {
        const tasks = args.tasks as Record<string, string>;
        for (const [label, epicId] of Object.entries(tasks)) this.tasks.set(label, epicId);
        if (this.relay === null) {
          if (args.signIn === "cli") await this.openCliRelay(String(args.hostId));
          else await this.openRelay(String(args.hostId));
        }
        const proxy = await this.ensureProxy();
        return { proxyPort: proxy.port, tasks: [...this.tasks.keys()] };
      }
      case "grant-check": {
        const relay = this.relay;
        if (relay === null) throw new Error("no relay");
        const epicId = this.tasks.get(String(args.task));
        if (epicId === undefined) throw new Error("unknown task");
        const started = performance.now();
        const response = (await relay.createGrant(epicId)) as { ok: boolean; reason?: string };
        return { ok: response.ok, reason: response.reason ?? null, ms: Math.round(performance.now() - started) };
      }
      case "mode":
        this.mode = args.mode === "B" ? "B" : "A";
        this.note({ ev: "mode", mode: this.mode });
        return { mode: this.mode };
      case "credential-mode":
        this.credentialMode =
          args.credentialMode === "per-tab" ? "per-tab" : args.credentialMode === "carrier" ? "carrier" : "partition";
        return { credentialMode: this.credentialMode };
      case "realm-mode":
        this.realmMode = args.realmMode === "per-challenge" ? "per-challenge" : "fixed";
        return { realmMode: this.realmMode };
      case "partition": {
        const partition = await this.createPartition(
          String(args.name),
          args.proxied !== false,
          Number(args.proxyDelayMs ?? 0),
          typeof args.proxyRules === "string" ? args.proxyRules : null,
        );
        partition.wrongCredential = args.wrongCredential === true;
        if (args.dnsPrefetchOff === true) {
          // Mode B mitigation under test: every response in this partition says
          // X-DNS-Prefetch-Control: off before Blink parses it.
          partition.session.webRequest.onHeadersReceived((details, callback) => {
            const headers = { ...(details.responseHeaders ?? {}) };
            for (const key of Object.keys(headers)) {
              if (key.toLowerCase() === "x-dns-prefetch-control") delete headers[key];
            }
            headers["X-DNS-Prefetch-Control"] = ["off"];
            callback({ responseHeaders: headers });
          });
        }
        return { name: partition.name, proxyAppliedMs: await partition.proxyApplied, dnsPrefetchOff: args.dnsPrefetchOff === true };
      }
      case "birth":
        return await this.birth({
          partition: String(args.partition),
          label: String(args.label ?? "guest"),
          task: String(args.task ?? "A"),
          url: typeof args.url === "string" ? args.url : null,
          early: args.early === true,
          webrtcPolicy: typeof args.webrtcPolicy === "string" ? args.webrtcPolicy : null,
          disableBlinkFeatures: typeof args.disableBlinkFeatures === "string" ? args.disableBlinkFeatures : null,
          rendererArgs: Array.isArray(args.rendererArgs) ? args.rendererArgs.map(String) : null,
        });
      case "navigate":
        return await this.navigate(args.id, String(args.url), Number(args.timeoutMs ?? 30_000));
      case "eval": {
        const guest = this.guest(args.id);
        const timeoutMs = Number(args.timeoutMs ?? 30_000);
        return await Promise.race([
          guest.contents.executeJavaScript(String(args.js), true),
          new Promise((resolve) => setTimeout(() => resolve({ evalTimeout: timeoutMs }), timeoutMs)),
        ]);
      }
      case "url":
        return { url: this.guest(args.id).contents.getURL() };
      case "close":
        return { removed: await this.closeGuest(args.id) };
      case "release-task": {
        const epicId = this.tasks.get(String(args.task));
        if (epicId === undefined || this.upstream === null) return { released: false };
        return { released: await this.upstream.releaseTask(epicId, String(args.task)) };
      }
      case "resolve-proxy": {
        const url = String(args.url);
        if (args.partition === "default") return { proxy: await session.defaultSession.resolveProxy(url) };
        const target =
          this.partitions.get(String(args.partition))?.session ??
          session.fromPartition(String(args.partition));
        return { proxy: await target.resolveProxy(url) };
      }
      case "close-all-connections": {
        const partition = this.partitions.get(String(args.partition));
        if (partition === undefined) throw new Error("no such partition");
        await partition.session.closeAllConnections();
        return { closed: true };
      }
      case "header-variant": {
        const partition = this.partitions.get(String(args.partition));
        if (partition === undefined) throw new Error("no such partition");
        this.headerVariant = args.on === true;
        partition.session.webRequest.onBeforeSendHeaders((details, callback) => {
          const guest = details.webContentsId === undefined ? null : this.guests.get(details.webContentsId);
          const headers = { ...details.requestHeaders };
          if (this.headerVariant) headers["X-Rt-Probe-Tab"] = guest?.label ?? "none";
          callback({ requestHeaders: headers });
        });
        return { on: this.headerVariant };
      }
      case "netlog-start": {
        const path = join(this.dir, `netlog-${String(args.name)}.json`);
        await netLog.startLogging(path, { captureMode: "default" });
        this.netLogPath = path;
        return { path };
      }
      case "netlog-stop": {
        await netLog.stopLogging();
        const path = this.netLogPath;
        this.netLogPath = null;
        return { path };
      }
      case "relay-reopen": {
        // Row 9: reopen main's relay session, through a forwarder or direct.
        const via = typeof args.via === "number" ? args.via : null;
        this.relay?.close();
        this.relay = null;
        this.upstream = null;
        setRtProbeRelayVia(via);
        await this.openCliRelay(String(args.hostId));
        this.note({ ev: "relay-reopen", via: via === null ? "direct" : "forwarder" });
        return { reopened: true, via: via === null ? "direct" : "forwarder" };
      }
      case "input": {
        // Real input events (the predictor ignores synthetic DOM events).
        const guest = this.guest(args.id);
        const events = args.events as ReadonlyArray<Record<string, unknown>>;
        const mouseTypes = ["mouseDown", "mouseUp", "mouseMove", "mouseEnter", "mouseLeave"] as const;
        for (const event of events) {
          const type = mouseTypes.find((candidate) => candidate === event.type);
          if (type === undefined) throw new Error("unsupported input event");
          guest.contents.sendInputEvent({ type, x: Number(event.x), y: Number(event.y), button: "left", clickCount: 1 });
          await new Promise((resolve) => setTimeout(resolve, Number(event.delayMs ?? 50)));
        }
        return { sent: events.length };
      }
      case "clear-auth-cache": {
        const partition = this.partitions.get(String(args.partition));
        if (partition === undefined) throw new Error("no such partition");
        await partition.session.clearAuthCache();
        return { cleared: true };
      }
      case "grant-policy": {
        this.keepGrantOnLinkDrop = args.keepOnLinkDrop === true;
        if (this.upstream !== null) this.upstream.keepGrantOnLinkDrop = this.keepGrantOnLinkDrop;
        return { keepOnLinkDrop: this.keepGrantOnLinkDrop };
      }
      case "carrier": {
        // P2 carrier rows: the partition's one credential is carried on one
        // task's grant. `task: null` ends the carrier: the credential then
        // opens no upstream.
        const partition = this.partitions.get(String(args.partition));
        if (partition === undefined) throw new Error("no such partition");
        if (partition.credential === null) {
          partition.credential = this.mint(`p:${partition.name}`, "none");
        }
        const header = partition.credential.header;
        const previous = this.credentials.get(header)?.taskKey ?? "none";
        let released = false;
        if (args.releasePrevious === true && previous !== "none" && this.upstream !== null) {
          const epicId = this.tasks.get(previous);
          if (epicId !== undefined) released = await this.upstream.releaseTask(epicId, previous);
        }
        const next = typeof args.task === "string" ? args.task : "none";
        this.credentials.set(header, { label: `p:${partition.name}`, taskKey: next });
        let grantMs: number | null = null;
        if (next !== "none") {
          const epicId = this.tasks.get(next);
          if (epicId === undefined || this.upstream === null) throw new Error("unknown task or no relay");
          const started = performance.now();
          await this.upstream.ensureGrant(epicId, next);
          grantMs = Math.round(performance.now() - started);
        }
        this.note({ ev: "carrier", partition: partition.name, from: previous, to: next, released });
        return { from: previous, to: next, released, grantMs, heldTasks: this.upstream?.heldTasks().length ?? 0 };
      }
      case "proxy-probe": {
        // A connection to the app proxy carrying the partition's credential,
        // made from main; only the status comes back.
        const partition = this.partitions.get(String(args.partition));
        if (partition === undefined || partition.credential === null || this.proxy === null) {
          throw new Error("no partition credential");
        }
        const header = partition.credential.header;
        const port = this.proxy.port;
        const target = String(args.url);
        const status = await new Promise<number | string>((resolve) => {
          const request = http.request(
            { host: "127.0.0.1", port, method: "GET", path: target, headers: { "Proxy-Authorization": header, Host: new URL(target).host } },
            (response) => {
              response.resume();
              resolve(response.statusCode ?? "none");
            },
          );
          request.on("error", (error) => resolve(`error:${(error as NodeJS.ErrnoException).code ?? "unknown"}`));
          request.setTimeout(15_000, () => {
            request.destroy();
            resolve("timeout");
          });
          request.end();
        });
        return { status };
      }
      case "relay-cut":
        this.relay?.cut("rt-probe harness cut");
        return { cut: this.relay !== null };
      case "proxy-stats":
        return { proxy: this.proxy?.stats() ?? null, upstream: this.upstream?.stats() ?? null };
      case "proxy-reset-stats":
        this.proxy?.resetStats();
        return { reset: true };
      case "proxy-drop-all":
        return { dropped: this.proxy?.dropAll() ?? 0 };
      case "partition-stats": {
        const partition = this.partitions.get(String(args.partition));
        if (partition === undefined) throw new Error("no such partition");
        return { gateCancelled: partition.gateCancelled, errors: partition.errors };
      }
      case "gate-stats": {
        let cancelled = 0;
        const errors: Record<string, number> = {};
        for (const partition of this.partitions.values()) {
          cancelled += partition.gateCancelled;
          for (const [key, value] of Object.entries(partition.errors)) errors[key] = (errors[key] ?? 0) + value;
        }
        return { partitions: this.partitions.size, guests: this.guests.size, gateCancelled: cancelled, errors };
      }
      case "logins":
        return { logins: this.loginEvents.slice(-Number(args.last ?? 50)) };
      case "downloads":
        return { downloads: this.downloads };
      case "memory":
        return this.memory();
      case "guests":
        return {
          guests: [...this.guests.values()].map((guest) => ({
            id: guest.id,
            label: guest.label,
            task: guest.task,
            partition: guest.partition,
            logins: guest.logins,
            alive: !guest.contents.isDestroyed(),
          })),
          allWebContents: electronWebContents.getAllWebContents().length,
        };
      default:
        throw new Error(`unknown op ${op}`);
    }
  }
}

/** Called once main has its directory, sign-in and host tokens. */
export function startRtProbeHarness(deps: RtProbeHarnessDeps): void {
  const dir = probeDir();
  if (dir === null) return;
  mkdirSync(dir, { recursive: true });
  const harness = new Harness(dir, deps);
  harness.installLoginHandler();
  const token = randomBytes(24).toString("base64url");
  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.headers["x-rt-probe-token"] !== token) {
      res.writeHead(403).end();
      return;
    }
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    req.on("end", () => {
      let parsed: { op?: unknown; args?: unknown };
      try {
        parsed = JSON.parse(body) as { op?: unknown; args?: unknown };
      } catch {
        res.writeHead(400).end();
        return;
      }
      const op = String(parsed.op ?? "");
      const args = (parsed.args ?? {}) as Record<string, unknown>;
      harness.handle(op, args).then(
        (result) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, result }));
        },
        (error: unknown) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: false,
              error: error instanceof Error ? `${error.constructor.name}: ${error.message}` : String(error),
            }),
          );
        },
      );
    });
  });
  server.listen({ host: "127.0.0.1", port: 0 }, () => {
    const address = server.address();
    if (address === null || typeof address === "string") return;
    writeFileSync(join(dir, "control.json"), JSON.stringify({ port: address.port, token }), { mode: 0o600 });
  });
}
