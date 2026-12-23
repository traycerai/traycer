import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  sandboxSetupEpicId,
  sandboxSetupEnvironmentId,
  sandboxSetupRepository,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
  type SandboxSetupDraftOrigin,
} from "@/stores/home/landing-draft-store";

/** The task that offered setup, on the host a setup task's start is recorded on. */
export const SETUP_ORIGIN = {
  hostId: "origin-host",
  epicId: sandboxSetupEpicId,
  environmentId: sandboxSetupEnvironmentId,
  repository: sandboxSetupRepository,
} satisfies SandboxSetupDraftOrigin;

export interface SetupOriginHostEntry {
  readonly hostId: string;
  readonly label: string;
  readonly kind: "local";
  readonly websocketUrl: string;
  readonly version: string;
  readonly transportDialability: "dialable";
}

export const SETUP_ORIGIN_HOST: SetupOriginHostEntry = {
  hostId: SETUP_ORIGIN.hostId,
  label: "Origin host",
  kind: "local",
  websocketUrl: "ws://127.0.0.1:4800/rpc",
  version: "test",
  transportDialability: "dialable",
};

export interface SetupOriginEnvironment {
  readonly environmentId: string;
  readonly ownerKind: "user" | "organization";
  readonly ownerId: string;
}

/** The host binding the record hook reads: origin sign-in and the origin host's row. */
export interface SetupOriginBinding {
  readonly auth: {
    environmentCloud(): { readonly onOriginSignIn: () => boolean };
  };
  readonly directory: {
    findById(hostId: string): SetupOriginHostEntry | null;
  };
}

export type SetupOriginRecordRequest = (
  method: string,
  params: unknown,
) => Promise<unknown>;

export interface SetupOriginClient {
  getRequestContext(): object;
  getRequestContextUserId(): string;
  createRequester(target: SetupOriginHostEntry): {
    getRequestContextUserId(): string;
    readonly requestWithSignalRequiringHostMethodVersion: SetupOriginRecordRequest;
  };
}

export function setupOriginBinding(
  onOriginSignIn: () => boolean,
): SetupOriginBinding {
  return {
    auth: { environmentCloud: () => ({ onOriginSignIn }) },
    directory: {
      findById: (hostId) =>
        hostId === SETUP_ORIGIN_HOST.hostId ? SETUP_ORIGIN_HOST : null,
    },
  };
}

/** A host client whose requesters send `recordRequest`, noting each host they target. */
export function setupOriginClient(
  userId: string,
  recordRequest: SetupOriginRecordRequest,
  requestedHostIds: string[],
): SetupOriginClient {
  return {
    getRequestContext: () =>
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "sandbox-setup-test-token",
      }),
    getRequestContextUserId: () => userId,
    createRequester: (target) => {
      requestedHostIds.push(target.hostId);
      return {
        getRequestContextUserId: () => userId,
        requestWithSignalRequiringHostMethodVersion: recordRequest,
      };
    },
  };
}

/** A setup draft as its opener installs it, with the offer's origin when it came from one. */
export function installSetupOriginDraft(
  draftId: string,
  origin: SandboxSetupDraftOrigin | null,
): void {
  const installed = useLandingDraftStore.getState().installLandingDraft({
    id: draftId,
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Set up" }] },
      ],
    },
    selection: null,
    lastTouchedAt: 1,
    settings: null,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: false,
    returnedSandbox: null,
    namedHostId: null,
    ...(origin === null ? {} : { sandboxSetupOrigin: origin }),
    durability: "in-memory",
  });
  if (!installed) throw new Error("expected the setup draft to install");
}
