import { useEffect, useRef, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { A2aReviewSummary } from "@traycer/protocol/host/a2a-review/schemas";
import {
  A2aReviewQueueDialogHost,
  InlineReviewQueue,
} from "@/components/a2a-review/a2a-review-queue-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { queryClient } from "@/lib/query-client";
import {
  REVIEW_ENVIRONMENT_ID,
  reviewSummary,
} from "@/lib/a2a-review/__tests__/a2a-review-fixtures";
import { openA2aReviewQueue } from "@/lib/a2a-review/open-a2a-review-queue";
import { hostQueryKeys } from "@/lib/query-keys";
import { ENVIRONMENT_CLOUD_QUERY_SCOPE } from "@/hooks/environment/use-environment-cloud";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE REVIEW DESK'S ACTIONS AT COMPACT HEIGHTS, in real Chrome.
 *
 * The real `A2aReviewQueueDialogHost`, opened by the app's own
 * `openA2aReviewQueue`, over the app's providers and a host runtime whose
 * messenger answers `a2aReview.list`, `read` and `decide` from the queue
 * below. The viewport is the spec's: `useIsNarrowWindow` is the real media
 * query, so the narrow layout appears where the app draws it.
 *
 * SIGN-IN IS FAKED, because this page is about layout. The window's real
 * `AuthService` is signed in with a token the fixture's runner host accepts
 * (`SignedInRunnerHost`): the queue only needs a verified sign-in to admit
 * itself, and nothing here tests it.
 *
 * `?data=normal` swaps the stress queue for ordinary data, for screenshots of
 * the desk as people will mostly see it: current timestamps, ULID-like ids
 * with distinct tails, a short note and message, and the team's name in the
 * header (the environment list the queue reads is seeded with it).
 *
 * The stress queue holds four messages. Each has a long body ending in
 * {@link BODY_END}, and the first two carry a long screening note and a
 * reason. `window.__a2aReviewDeskLayout` lets the spec drop a message the
 * reader is on (the list then replaces it on its own, which shows the hold
 * note beside the decision bar) and count the decisions the host received.
 */

interface DeskLayoutProbe {
  /** Removes `reviewId` from the queue the host serves, then re-reads every query. */
  readonly dropRow: (reviewId: string) => void;
  /** The decide calls the host has received. */
  readonly decideCalls: () => number;
}

declare global {
  interface Window {
    __a2aReviewDeskLayout?: DeskLayoutProbe;
  }
}

const BODY_END = "END-OF-THE-LONG-MESSAGE";

const HOST = {
  hostId: "a2a-review-layout-host",
  websocketUrl: "ws://127.0.0.1:9/rpc",
  version: "2.0.0",
  pid: 4545,
  systemHostName: "a2a-review-layout-fixture",
  displayName: "a2a-review-layout-fixture",
  availability: "available",
} as const;

recordNegotiatedHostMethods(HOST.hostId, [
  "a2aReview.list",
  "a2aReview.read",
  "a2aReview.decide",
]);

const VIEWER_ID = "a2a-review-layout-viewer";
const paragraph = (index: number): string =>
  `Paragraph ${String(index)}: please run the migration for the release branch, then check the staging dashboards, then write down every step you took, in order, with the exact commands, so the next person can repeat it without asking.`;
const STRESS_BODY = `${Array.from({ length: 14 }, (_, index) => paragraph(index + 1)).join("\n\n")}\n\n${BODY_END}`;
const NORMAL_BODY =
  "Hi, could you run the migration for the release branch and tell me when the staging dashboards look healthy? Thanks.";
const NOTE = Array.from(
  { length: 6 },
  (_, index) =>
    `Screening note line ${String(index + 1)}: the message asks for a production change and mentions credentials, so a person should read it before it reaches the bot.`,
).join("\n");

const INLINE = new URLSearchParams(window.location.search).has("inline");
const NORMAL_DATA =
  new URLSearchParams(window.location.search).get("data") === "normal";
const TEAM_NAME = "Platform team";
const MINUTE_MS = 60_000;

/** Ordinary data: ULID-like ids that differ at the end, messages sent minutes ago. */
function normalRows(): A2aReviewSummary[] {
  const now = Date.now();
  const tails = ["4F7K9QX2", "8M3TBN6Z", "C2VR5HDW", "J9YE1AGP"];
  return tails.map((tail, index) =>
    reviewSummary(`01JD8Q3V${tail}0${String(index)}N6HWE5A`, {
      sender: {
        principal: { kind: "user", id: `user_01JD8Q3V${tail}5T7P2K8M` },
        environmentId: `env_01JD8Q3V${tail}9B4X6C1R`,
        taskId: `task_01JD8Q3V${tail}3D8F2J7S`,
        agentId: `agent_01JD8Q3V${tail}6G1H4L9N`,
      },
      target: {
        taskId: `task_01JD8Q3W${tail}2A5E8K3Q`,
        botId: `bot_01JD8Q3W${tail}7C3M1V6Y`,
        hostId: "host-b",
      },
      reviewReason: "review_required",
      reviewNote:
        index === 0
          ? "Mentions a production change, so a person should look at it first."
          : null,
      createdAt: now - (index + 2) * 3 * MINUTE_MS,
    }),
  );
}

function queueRows(): A2aReviewSummary[] {
  if (NORMAL_DATA) return normalRows();
  return ["r-001", "r-002", "r-003", "r-004"].map((reviewId, index) =>
    reviewSummary(reviewId, {
      reviewReason: index < 2 ? "judge_timeout" : "review_required",
      reviewNote: index < 2 ? NOTE : null,
    }),
  );
}

let rows = queueRows();
let decideCalls = 0;
let requestCounter = 0;

const handlers: MockHandlerMap<HostRpcRegistry> = {
  "a2aReview.list": (request) => {
    const start =
      request.afterReviewId === null
        ? 0
        : rows.findIndex((row) => row.reviewId === request.afterReviewId) + 1;
    return {
      status: "ok",
      environmentId: request.environmentId,
      pendingCount: rows.length,
      reviews: rows.slice(start, start + request.limit),
    };
  },
  "a2aReview.read": (request) => ({
    status: "ok",
    environmentId: request.environmentId,
    reviews: rows
      .filter((row) => request.reviewIds.includes(row.reviewId))
      .map((row) => ({
        ...row,
        body: NORMAL_DATA ? NORMAL_BODY : STRESS_BODY,
      })),
  }),
  "a2aReview.decide": (request) => {
    decideCalls += 1;
    return {
      status: "ok",
      environmentId: request.environmentId,
      results: request.reviewIds.map((reviewId) => ({
        reviewId,
        outcome: request.decision === "approve" ? "approved" : "rejected",
      })),
    };
  },
};

const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `a2a-review-layout-${String(++requestCounter)}`,
    handlers,
  });

const SIGN_IN_TOKEN = [
  { alg: "none" },
  {
    sub: VIEWER_ID,
    familyId: "a2a-review-layout-family",
    jti: "1",
    exp: Math.floor(Date.now() / 1000) + 3600,
  },
]
  .map((part) =>
    btoa(JSON.stringify(part))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", ""),
  )
  .concat("signature")
  .join(".");

const baseUser = createAuthenticatedUserFixture(undefined);
const fixtureUser = createAuthenticatedUserFixture({
  user: { ...baseUser.user, id: VIEWER_ID },
});

/** A runner host whose sign-in the window's `AuthService` accepts. */
class SignedInRunnerHost extends MockRunnerHost {
  override validateAuthTokenIdentity(bearer: string) {
    return Promise.resolve(
      bearer === SIGN_IN_TOKEN
        ? { kind: "valid" as const, user: fixtureUser }
        : { kind: "rejected" as const },
    );
  }
}

const runnerHost = new SignedInRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: HOST,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

await runnerHost.tokenStore.signIn(
  { token: SIGN_IN_TOKEN, refreshToken: "a2a-review-layout-refresh" },
  credentialsIdentityFromAuthenticatedUser(fixtureUser),
);

if (NORMAL_DATA) {
  const environments: EnvironmentListResponseV11 = {
    environments: [
      {
        environmentId: REVIEW_ENVIRONMENT_ID,
        ownerKind: "organization",
        ownerId: "team_01JD8Q3VTEAM0000000000",
        roomId: "room_01JD8Q3VTEAM0000000000",
        label: TEAM_NAME,
        effectiveRole: "admin",
        kind: "team",
        hostCount: 1,
        providerHandle: "platform",
      },
    ],
  };
  queryClient.setQueryData(
    [
      ...hostQueryKeys.method<HostRpcRegistry, "environment.list">(
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
        "environment.list",
        {},
      ),
      VIEWER_ID,
      [],
    ],
    environments,
  );
}

window.__a2aReviewDeskLayout = {
  dropRow: (reviewId) => {
    rows = rows.filter((row) => row.reviewId !== reviewId);
    void queryClient.invalidateQueries();
  },
  decideCalls: () => decideCalls,
};

/** Signs the window's `AuthService` in, then opens the queue the way a notification does. */
export function OpenQueue(): ReactNode {
  const auth = useHostBinding()?.auth ?? null;
  const started = useRef(false);
  useEffect(() => {
    if (auth === null || started.current) return;
    started.current = true;
    void (async () => {
      await auth.ingestProjectedSessionSnapshot({
        status: "signed-in",
        token: SIGN_IN_TOKEN,
        profile: {
          userId: VIEWER_ID,
          userName: "Layout Viewer",
          email: "layout@example.invalid",
          avatarUrl: null,
        },
        contextMetadata: { userId: VIEWER_ID, username: "Layout Viewer" },
        signedOutCause: null,
      });
      if (!INLINE)
        openA2aReviewQueue({
          hostId: null,
          environmentId: REVIEW_ENVIRONMENT_ID,
        });
    })();
  }, [auth]);
  return null;
}

const root = document.getElementById("root");
if (root === null) throw new Error("no #root");
createRoot(root).render(
  <QueryClientProvider client={queryClient}>
    <RunnerHostProvider runnerHost={runnerHost}>
      <ThemeProvider>
        <TooltipProvider>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={messengerFactory}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: [] })
            }
            fallback={<div data-testid="a2a-review-layout-fallback" />}
          >
            <WindowsBridgeContext.Provider
              value={{ bridge: null, hasHydrated: true }}
            >
              <OpenQueue />
              {INLINE ? (
                <InlineReviewQueue environmentId={REVIEW_ENVIRONMENT_ID} />
              ) : null}
              <A2aReviewQueueDialogHost />
            </WindowsBridgeContext.Provider>
          </HostRuntimeProvider>
        </TooltipProvider>
      </ThemeProvider>
    </RunnerHostProvider>
  </QueryClientProvider>,
);
