/**
 * The worker proxy parses `artifact.subscribe` opens with the newest line, so
 * the identity guard an export read sends is kept, and a relay that dropped
 * the key is refused rather than served unguarded.
 */
import { describe, expect, it } from "vitest";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR } from "@traycer/protocol/host/epic/artifact-subscribe";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import { createStreamProxyHost } from "../stream-proxy-host";
import { OPEN_PARAMS_PARSERS } from "../stream-proxy-protocol";

const open = {
  epicId: "e",
  artifactId: "a",
  authorityEpoch: "epoch-1",
} as const;

describe("OPEN_PARAMS_PARSERS artifact.subscribe", () => {
  const parse = OPEN_PARAMS_PARSERS["artifact.subscribe"];

  it("keeps a non-null identity guard, and a null one", () => {
    expect(parse({ ...open, identityGuard: "guard" })).toEqual({
      ...open,
      identityGuard: "guard",
    });
    expect(parse({ ...open, identityGuard: null })).toEqual({
      ...open,
      identityGuard: null,
    });
  });

  it("refuses an open that carries no identity guard key", () => {
    expect(() => parse(open)).toThrow();
  });
});

interface OpenCall {
  readonly via: "subscribe" | "provider" | "pinned" | "pinnedProvider";
  readonly version: SchemaVersion | null;
  readonly params: () => unknown;
}

const PINNED: SchemaVersion = {
  major: 1,
  minor: ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR,
};

function inertSession(): IStreamSession {
  return {
    sendClientFrame: () => undefined,
    onServerFrame: () => undefined,
    onStatusChange: () => undefined,
    hasSentOpenRequest: () => false,
    requestReconnect: () => undefined,
    getNegotiatedSchemaVersion: () => null,
    close: () => undefined,
  };
}

/** A transport that records how each open reached it, with or without the pinned forms. */
function transport(pinning: boolean): {
  readonly client: IStreamClient<HostStreamRpcRegistry>;
  readonly calls: OpenCall[];
} {
  const calls: OpenCall[] = [];
  const base: IStreamClient<HostStreamRpcRegistry> = {
    subscribe: (_method, params) => {
      calls.push({ via: "subscribe", version: null, params: () => params });
      return inertSession();
    },
    subscribeWithParamsProvider: (_method, provider) => {
      calls.push({
        via: "provider",
        version: null,
        params: () => provider(null),
      });
      return inertSession();
    },
    getMethodSchemaVersion: () => null,
  };
  if (!pinning) return { client: base, calls };
  return {
    client: {
      ...base,
      subscribeAtVersion: (_method, version, params) => {
        calls.push({ via: "pinned", version, params: () => params });
        return inertSession();
      },
      subscribeWithParamsProviderAtVersion: (_method, version, provider) => {
        calls.push({
          via: "pinnedProvider",
          version,
          params: () => provider(null),
        });
        return inertSession();
      },
    },
    calls,
  };
}

function proxy(pinning: boolean) {
  const rig = transport(pinning);
  const rejected: string[] = [];
  const host = createStreamProxyHost(
    rig.client,
    () => undefined,
    (reason) => rejected.push(reason),
  );
  const open = (identityGuard: string | null, withParamsProvider: boolean) => {
    host.handle({
      kind: "stream/open",
      open: {
        streamId: 1,
        method: "artifact.subscribe",
        params: { ...OPEN, identityGuard },
        withParamsProvider,
      },
    });
  };
  return { ...rig, host, rejected, open };
}

const OPEN = {
  epicId: "e",
  artifactId: "a",
  authorityEpoch: "epoch-1",
} as const;

describe("the proxy host's artifact.subscribe opens", () => {
  it("opens a guarded plain open pinned at 1.7", () => {
    const rig = proxy(true);

    rig.open("guard", false);

    expect(rig.calls).toHaveLength(1);
    expect(rig.calls[0].via).toBe("pinned");
    expect(rig.calls[0].version).toEqual(PINNED);
    expect(rig.calls[0].params()).toEqual({ ...OPEN, identityGuard: "guard" });
  });

  it("opens a guarded provider open pinned at 1.7", () => {
    const rig = proxy(true);

    rig.open("guard", true);

    expect(rig.calls).toHaveLength(1);
    expect(rig.calls[0].via).toBe("pinnedProvider");
    expect(rig.calls[0].version).toEqual(PINNED);
  });

  it("opens an unguarded open through the ordinary unpinned path", () => {
    const rig = proxy(true);

    rig.open(null, false);
    rig.host.handle({ kind: "stream/close", stream: { streamId: 1 } });
    rig.open(null, true);

    expect(rig.calls.map((call) => [call.via, call.version])).toEqual([
      ["subscribe", null],
      ["provider", null],
    ]);
  });

  it("refuses a guarded open on a transport that cannot pin a version", () => {
    const rig = proxy(false);

    expect(() => rig.open("guard", false)).toThrow(
      "This stream transport cannot pin a schema version",
    );
    expect(() => rig.open("guard", true)).toThrow(
      "This stream transport cannot pin a schema version",
    );
    expect(rig.calls).toEqual([]);
  });

  it("rejects a params push that adds a guard to an unguarded stream, and keeps answering the opening params", () => {
    const rig = proxy(true);
    rig.open(null, true);

    rig.host.handle({
      kind: "stream/params",
      params: { streamId: 1, params: { ...OPEN, identityGuard: "guard" } },
    });

    expect(rig.rejected).toEqual([
      "stream/params rejected: the identity guard changed",
    ]);
    expect(rig.calls[0].params()).toEqual({ ...OPEN, identityGuard: null });
  });

  it("rejects a params push that drops the guard of a guarded stream", () => {
    const rig = proxy(true);
    rig.open("guard", true);

    rig.host.handle({
      kind: "stream/params",
      params: { streamId: 1, params: { ...OPEN, identityGuard: null } },
    });

    expect(rig.rejected).toHaveLength(1);
    expect(rig.calls[0].params()).toEqual({ ...OPEN, identityGuard: "guard" });
  });
});
