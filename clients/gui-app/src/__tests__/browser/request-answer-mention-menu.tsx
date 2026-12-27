import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { GithubMentionRow } from "@traycer/protocol/host/mention-schemas";
import { focusAnswerOnFramePress } from "@/components/chat/segments/answer-frame-press";
import { RequestAnswerEditor } from "@/components/chat/segments/request-answer-editor";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A QUESTION CARD'S TYPED ANSWER and its `@` menu, in real Chrome.
 *
 * The real `RequestAnswerEditor` inside the frame the card draws around it, in
 * a scroller as the transcript is one. A host in the page answers the two
 * GitHub mention reads, so the Pull Requests step has its real rows, Filter,
 * Refresh and Back. `?lines=<n>` starts the answer with that many lines, the
 * first one empty.
 */
const HOST_ID = "answer-mention-host";
const LINES = Number(
  new URLSearchParams(window.location.search).get("lines") ?? "1",
);
const ANSWER = Array.from({ length: LINES }, (_, index) =>
  index === 0 ? "" : `line ${String(index + 1)}`,
).join("\n");
const MENTION_ROOTS = { roots: ["/repo"], fallbackToGlobal: false };
const REPOSITORY = { githubHost: "github.com", owner: "acme", repo: "app" };

function pullRequest(
  number: number,
  title: string,
  state: "open" | "merged",
): GithubMentionRow {
  return {
    ...REPOSITORY,
    kind: "pull-request",
    number,
    title,
    url: `https://github.com/acme/app/pull/${String(number)}`,
    author: null,
    updatedAt: 0,
    buckets: ["recent"],
    state,
    isDraft: false,
    baseRefName: null,
    headRefName: null,
    reviewDecision: null,
    checksRollup: null,
  };
}

useAuthStore
  .getState()
  .setSignedIn(
    { userId: "user-1", userName: "U", email: "u@example.invalid" },
    { userId: "user-1", username: "U" },
    [],
  );
recordNegotiatedHostManifest(HOST_ID, {
  "mention.githubCatalog": { major: 1, minor: 0 },
  "mention.githubSearch": { major: 1, minor: 0 },
});

const queryClient = createPageQueryClient();
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/answer-mention",
    version: "2.0.0",
    pid: 1,
    systemHostName: "fixture",
    displayName: "fixture",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `answer-mention-${String((requestCounter += 1))}`,
    handlers: {
      "mention.githubCatalog": (request) => ({
        rows:
          request.section === "pull-requests"
            ? [pullRequest(1, "Open change", "open")]
            : [],
        repositories: [REPOSITORY],
        freshnessAt: Date.now(),
        stale: false,
        sourceStatus: "ok",
        notice: null,
      }),
      "mention.githubSearch": (request) => ({
        rows:
          request.section === "pull-requests" &&
          request.filter.state === "merged"
            ? [pullRequest(2, "Merged change", "merged")]
            : [],
        sourceStatus: "ok",
        notice: null,
      }),
    },
  });
const fetchRemoteHosts = () =>
  Promise.resolve({ kind: "hosts" as const, entries: [] });

/** Holds the page back until the host client has its request context. */
function RequestContext(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

export function RequestAnswerMentionMenuFixture(): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={fetchRemoteHosts}
          fallback={<div data-fixture-runtime-fallback />}
        >
          <RequestContext>
            <TabHostContext.Provider value={HOST_ID}>
              <TooltipProvider>
                <div className="flex h-safe-dvh w-full flex-col bg-background text-foreground">
                  <div className="shrink-0 p-4">
                    <button type="button">Outside</button>
                  </div>
                  <div
                    data-testid="scroller"
                    className="min-h-0 flex-1 overflow-y-auto px-4"
                  >
                    <div className="h-[60vh]" />
                    <div
                      role="presentation"
                      onMouseDown={focusAnswerOnFramePress}
                      className="flex w-full max-w-md rounded-sm border border-input px-2.5 py-1.5"
                    >
                      <RequestAnswerEditor
                        content={null}
                        text={ANSWER}
                        accessibleName="Answer"
                        placeholder="Type an answer"
                        disabled={false}
                        startLive
                        mentionRoots={MENTION_ROOTS}
                        onChange={() => undefined}
                        onEnter={null}
                      />
                    </div>
                    <div className="h-[150vh]" />
                  </div>
                </div>
              </TooltipProvider>
            </TabHostContext.Provider>
          </RequestContext>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

const container = document.getElementById("root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(<RequestAnswerMentionMenuFixture />);
