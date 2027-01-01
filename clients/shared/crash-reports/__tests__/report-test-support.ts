import {
  Scope,
  close,
  getCurrentScope,
  getGlobalScope,
  getIsolationScope,
} from "@sentry/browser";
import { serializeEnvelope, type Envelope } from "@sentry/core";
import type { TransportFactory } from "@traycer-clients/shared/crash-reports/report-egress";

export function fieldOf(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  return Reflect.get(value, key);
}

export function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function eventsFrom(envelopes: readonly unknown[]): unknown[] {
  const events: unknown[] = [];
  for (const envelope of envelopes) {
    for (const item of arrayOf(arrayOf(envelope)[1])) {
      const pair = arrayOf(item);
      if (fieldOf(pair[0], "type") === "event") {
        events.push(pair[1]);
      }
    }
  }
  return events;
}

export function eventFrom(envelopes: readonly unknown[]): unknown {
  return eventsFrom(envelopes)[0];
}

export function memoryTransport(sent: unknown[]): TransportFactory {
  return () => ({
    send: (envelope) => {
      sent.push(envelope);
      return Promise.resolve({ statusCode: 200 });
    },
    flush: () => Promise.resolve(true),
  });
}

/**
 * The text the memory transport was handed. A shell passes that transport
 * in as `network`, so this is the envelope after the closed projection, which
 * is the only form that leaves the page.
 */
export function wireOf(envelope: unknown): string {
  if (!isEnvelope(envelope)) {
    throw new Error("expected an envelope");
  }
  const wire = serializeEnvelope(envelope);
  if (typeof wire !== "string") {
    throw new Error("expected a text envelope");
  }
  return wire;
}

function isEnvelope(value: unknown): value is Envelope {
  return Array.isArray(value) && Array.isArray(value[1]);
}

/**
 * `close()` disables the client and leaves it installed, and `addBreadcrumb`
 * still records while one is installed. Detach it so the next test starts
 * with no client.
 */
export async function resetSentry(): Promise<void> {
  await close(2_000);
  clearSentryScopes();
}

export function clearSentryScopes(): void {
  for (const scope of [
    getGlobalScope(),
    getIsolationScope(),
    getCurrentScope(),
  ]) {
    Object.assign(scope, new Scope());
    scope.setSession(undefined);
    scope.setClient(undefined);
  }
}
