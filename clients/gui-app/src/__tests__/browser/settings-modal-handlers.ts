import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { providersListResponseSchema } from "@traycer/protocol/host/provider-schemas";
import type { HostRpcRegistry } from "@/lib/host";

const FIXTURE_PROVIDERS = providersListResponseSchema.parse({
  providers: [],
  native: null,
});

/** What the computer answers for the Settings modal and the side strip to draw. */
export const settingsHostHandlers: MockHandlerMap<HostRpcRegistry> = {
  "host.status": () => ({
    ready: true,
    hostVersion: "2.0.0",
    protocolVersion: { major: 1, minor: 2 },
    busy: false,
    busySessionCount: 0,
    updateProgress: null,
    busyBreakdown: null,
    updateOperation: null,
    updateTransaction: null,
    storeFormats: null,
    install: null,
    processMemory: null,
    crossHostMessaging: null,
    sessions: null,
    updatesExternallyManaged: null,
    previousExit: null,
    recordsHub: false,
  }),
  "host.notifications.indicatorState": () => ({
    epics: {},
    chats: {},
    complete: true,
    copyDelta: null,
  }),
  "epic.getTaskContexts": () => ({ tasks: {} }),
  "providers.list": () => FIXTURE_PROVIDERS,
};
