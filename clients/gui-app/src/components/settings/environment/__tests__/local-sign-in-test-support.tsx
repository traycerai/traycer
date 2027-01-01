import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import "./team-provider-profiles-test-support";
import {
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { expect, vi } from "vitest";
import {
  type ProviderLoginRefusal,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { HostProvidersTab } from "@/components/settings/hosts/tabs/host-providers-tab";
import { useAuthStore } from "@/stores/auth/auth-store";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  mountVerifiedTeamProvidersPage,
  poolSource,
  registerBorrowableRemoteSession,
  teamLoginStartedAnswer,
  teamProfileRecordHttpBoundary,
  teamProfileRecordsBody,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  WINDOW_HOST_ID,
  negotiateMethods,
  negotiateMethodsOn,
  reachableHost,
} from "./mcp-skills-test-support";
import {
  claudeLoginProviderRow,
  handlers,
} from "./team-providers-test-support";

type ProviderRow = ProvidersListResponse["providers"][number];

const METHODS = {
  "providers.list": { major: 10, minor: 20 },
  "providers.startLogin": { major: 1, minor: 5 },
  "providers.awaitLogin": { major: 2, minor: 5 },
  "providers.cancelLogin": { major: 1, minor: 2 },
  "providers.submitLoginCode": { major: 1, minor: 0 },
  "providers.touchLogin": { major: 1, minor: 0 },
} as const;

/** Older hosts may return a URL for a sign-in that opens its own browser. */
const devinSignedOut: ProviderRow = {
  ...claudeLoginProviderRow(),
  providerId: "devin",
  loginCapability: {
    oauthArgs: ["acp"],
    token: { vars: ["WINDSURF_API_KEY"] },
    codePaste: null,
    terminalLogin: null,
    remoteSafe: null,
    selfOpensBrowser: {},
  },
  localSignIn: { status: "signed-out", needsSignIn: true },
};

/** What the computer lists once Devin's credential is on its disk. */
const devinOnDisk: ProviderRow = {
  ...devinSignedOut,
  auth: {
    status: "configured",
    badgeText: "Devin Login",
    label: null,
    detail: null,
  },
  localSignIn: { status: "unchecked", needsSignIn: false },
};

export interface OpenSignIn {
  readonly harness: TeamPageHarness;
  readonly view: RenderResult;
  readonly user: UserEvent;
  readonly dialog: HTMLElement;
  /** Names this dialog's sign-in on the computer. */
  readonly holderId: string;
  readonly acceptCode: () => void;
  /** The host's answer that the sign-in worked. */
  readonly finish: () => void;
  readonly loseWait: () => void;
  readonly refuse: (reason: string) => void;
}

/**
 * Opens a sign-in dialog on a team computer's page, with the sign-in
 * still waiting on the browser.
 */
export async function openSignInDialog(
  attempt: "devin" | "devin-with-link" | "claude-code" | "codex",
): Promise<OpenSignIn> {
  const providerId = attempt === "devin-with-link" ? "devin" : attempt;
  const remote = providerId === "codex";
  const host = remote
    ? reachableHost
    : { ...reachableHost, hostId: WINDOW_HOST_ID };
  const submission = Promise.withResolvers<{ outcome: "accepted" }>();
  const source = poolSource("editor");
  if (source.kind !== "pool") throw new Error("expected a pool source");
  teamProfileRecordHttpBoundary.list = {
    status: 200,
    body: teamProfileRecordsBody([]),
  };
  type Answer = {
    state: ProviderRow | null;
    refusal: ProviderLoginRefusal | null;
  };
  let ended = Promise.withResolvers<Answer>();
  let listed: ProviderRow =
    providerId === "devin"
      ? devinSignedOut
      : {
          ...devinSignedOut,
          providerId,
          loginCapability: remote
            ? {
                oauthArgs: ["login", "--device-auth"],
                token: null,
                codePaste: null,
                terminalLogin: null,
                remoteSafe: {},
                selfOpensBrowser: null,
              }
            : {
                oauthArgs: ["auth", "login"],
                token: {
                  vars: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"],
                },
                codePaste: {},
                terminalLogin: null,
                remoteSafe: null,
                selfOpensBrowser: {},
              },
        };
  const holderIds: (string | null)[] = [];
  const harness = mountVerifiedTeamProvidersPage(
    source,
    {
      ...handlers(() => [
        configurationItem({
          kind: "provider_enabled",
          key: providerId,
          value: { enabled: true },
          revision: 1,
        }),
      ]),
      "environment.host.list": () => ({ hosts: [host] }),
      "providers.list": () => ({
        providers: [listed],
        native: null,
        offersSignIns: true,
      }),
      "providers.startLogin": (params) => {
        holderIds.push(params.holderId);
        const start = teamLoginStartedAnswer();
        return {
          ...start,
          url: attempt === "devin" ? null : start.url,
          userCode: remote ? "ABCD-EFGH" : null,
          profileId: null,
        };
      },
      "providers.submitLoginCode": () => submission.promise,
      "providers.awaitLogin": async () => {
        return {
          ...(await ended.promise),
          existingProfileId: null,
          codeRejected: false,
          installation: null,
          profileOutcome: null,
          signInRequest: null,
        };
      },
      "providers.cancelLogin": () => {
        ended.resolve({
          state: null,
          refusal: { reason: "the client disconnected", actionUrl: null },
        });
        ended = Promise.withResolvers<Answer>();
        return { cancelled: true };
      },
      "providers.touchLogin": () => ({ extended: true }),
    },
    METHODS,
  );
  harness.cloudResponses.set(
    `GET /api/v3/environments/${source.environmentId}/host-overrides`,
    () => jsonEnvironmentAnswer({ overrides: [] }),
  );
  negotiateMethods(METHODS);
  if (remote) {
    negotiateMethodsOn(host.hostId, METHODS);
    registerBorrowableRemoteSession(host.hostId);
  }
  await waitFor(() => {
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(
      "team-test-user",
    );
  });
  admitCurrentUserToTeamWindow();
  const view = render(
    <HostProvidersTab
      environmentId={source.environmentId}
      hostId={host.hostId}
      canEdit
      providerId={providerId}
      segment="sign-in"
      focusKey={null}
      onSelect={() => undefined}
    />,
    { wrapper: harness.Wrapper },
  );
  const user = userEvent.setup({
    advanceTimers: (ms) => {
      if (vi.isFakeTimers()) vi.advanceTimersByTime(ms);
    },
  });
  await user.click(await screen.findByRole("button", { name: "Sign in" }));
  const dialog = await screen.findByRole("dialog", {
    name: /^Sign in on /,
  });
  await waitFor(() => {
    expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(1);
  });
  const holderId = holderIds.at(0) ?? null;
  if (holderId === null) throw new Error("expected the sign-in's holder id");
  return {
    harness,
    view,
    user,
    dialog,
    holderId,
    acceptCode: () => submission.resolve({ outcome: "accepted" }),
    finish: () => {
      listed = devinOnDisk;
      ended.resolve({
        state: {
          ...devinOnDisk,
          auth: { ...devinOnDisk.auth, status: "authenticated" },
        },
        refusal: null,
      });
    },
    loseWait: () => {
      ended.reject(
        new HostTransportFailureError({
          method: "providers.awaitLogin",
          requestId: "lost-wait",
          code: "RPC_ERROR",
          message: "Connection ended",
          fatalDetails: null,
        }),
      );
      ended = Promise.withResolvers<Answer>();
    },
    refuse: (reason) => {
      ended.resolve({ state: null, refusal: { reason, actionUrl: null } });
    },
  };
}
