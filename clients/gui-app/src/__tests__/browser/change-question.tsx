import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { ConnectorStandingRow } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ChatRequestChange,
  ConnectorLine,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { RequestChangeCard } from "@/components/chat/segments/request-change-card";
import { ProposalEditContext } from "@/components/chat/segments/trigger-proposal-context";
import type { RequestSession } from "@/components/chat/segments/use-request-session";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { permissionRequest } from "@/stores/chats/__tests__/request-test-support";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE QUESTION BEFORE A CHANGE IN A SERVICE, in real Chrome: the real
 * `RequestChangeCard` in an open task that holds its bot, with the real saved
 * list reading a client that answers like the server. `?scene=` is one of
 * `change-ask`, `change-done`, `change-always`, `change-no`, `answer-posted`,
 * `phone-change` (the question again, for a phone's column), `change-failed` or
 * `change-unsaved` (the question, whose "Always" cannot be saved). The writes of
 * `change-unsaved` and `change-always` are answered only on `answerHeld()`;
 * `?theme=light` or `dark`. `window.__changeQuestion.show(...)` switches scenes
 * live without reloading the bundle. The words are the boards' own.
 */

export interface ChangeQuestionShow {
  readonly scene: string;
  readonly theme: "dark" | "light";
}

declare global {
  interface Window {
    __changeQuestion?: {
      readonly ready: true;
      readonly show: (next: ChangeQuestionShow) => number;
      /** What the card sent since the last `show`, in order. */
      readonly sent: () => ReadonlyArray<string>;
      /** Answers every write the scene holds. */
      readonly answerHeld: () => void;
    };
  }
}

const EPIC_ID = "change-question-epic";
const BOT_ID = "change-question-bot";
const OWNER_ID = "change-question-owner";
const REQUEST_ID = "change-question-request";
const PARAMS = new URLSearchParams(window.location.search);
const INITIAL_SCENE = PARAMS.get("scene") ?? "change-ask";
const INITIAL_THEME: "dark" | "light" =
  PARAMS.get("theme") === "light" ? "light" : "dark";

useAuthStore.setState({
  status: "signed-in",
  profile: { userId: OWNER_ID, userName: "Owner", email: "owner@example.test" },
  contextMetadata: { userId: OWNER_ID, username: "Owner" },
});
useSettingsStore.getState().setTheme(INITIAL_THEME);

const SESSION = openStoreForTest({
  epicId: EPIC_ID,
  userId: null,
  factories: silentLaneFactories(),
  writeCommand: null,
});
const BOT_CHAT: ChatProjection = {
  id: BOT_ID,
  title: "Incident triage",
  parentId: null,
  parentKind: "none",
  createdAt: 0,
  updatedAt: 0,
  userId: OWNER_ID,
  ownedByViewer: true,
  hostId: "host-a",
  chatKind: "bot",
  isTitleEditedByUser: false,
  docResident: false,
  pendingMove: false,
  archivedAt: null,
  settings: null,
};
SESSION.store.setState({
  chats: {
    allIds: [BOT_CHAT.id],
    byId: { [BOT_CHAT.id]: BOT_CHAT },
  },
});

const CHANGES: Record<
  "resolve" | "post",
  { readonly change: ChatRequestChange; readonly done: string }
> = {
  resolve: {
    change: {
      provider: "sentry",
      question: "Resolve this issue in Sentry?",
      subject: "CHECKOUT-42 · checkout-web",
      url: "https://sentry.io/issues/checkout-42",
      always: { action: "resolve", label: "Always resolve" },
    },
    done: "Resolved in Sentry",
  },
  post: {
    change: {
      provider: "sentry",
      question: "Post this on the Sentry issue?",
      subject: "CHECKOUT-42 · checkout-web",
      url: "https://sentry.io/issues/checkout-42",
      always: { action: "comment", label: "Always post" },
    },
    done: "Posted in Sentry",
  },
};

function changedLine(
  outcome: "done" | "declined" | "failed",
  line: string,
  url: string | null,
  always: "resolve" | null,
): ConnectorLine {
  return {
    kind: "changed",
    provider: "sentry",
    outcome,
    line,
    url,
    always,
  };
}

interface Scene {
  readonly change: ChatRequestChange;
  readonly settlement: ChatRequestSettlement | null;
  readonly line: ConnectorLine | undefined;
  readonly saved: readonly ConnectorStandingRow[];
}

function settled(outcome: "allowedOnce" | "denied"): ChatRequestSettlement {
  return {
    outcome,
    at: 1_700_000_000_000,
    by: "owner",
    answers: [],
    note: null,
  };
}

function sceneOf(name: string): Scene {
  const { change, done } = CHANGES.resolve;
  const url = change.url;
  switch (name) {
    case "jira-post":
      return {
        change: {
          provider: "jira",
          question: "Post on HELP-42?",
          subject: "HELP-42",
          url: null,
          always: {
            action: `public:12345:${"a".repeat(64)}`,
            label:
              "Always post for customers in International support and customer relations on international-support-and-customer-relations.atlassian.net",
          },
        },
        settlement: null,
        line: undefined,
        saved: [],
      };
    case "change-done":
      return {
        change,
        settlement: settled("allowedOnce"),
        line: changedLine("done", done, url, null),
        saved: [],
      };
    case "change-always":
      return {
        change,
        settlement: settled("allowedOnce"),
        line: changedLine("done", done, url, "resolve"),
        saved: [
          {
            provider: "sentry",
            action: "resolve",
            label: "Resolve issues in Sentry",
            allowedBy: null,
          },
        ],
      };
    case "change-no":
      return {
        change,
        settlement: settled("denied"),
        line: changedLine("declined", "Not changed", null, null),
        saved: [],
      };
    case "change-failed":
      return {
        change,
        settlement: settled("allowedOnce"),
        line: changedLine("failed", "Sentry refused the change", null, null),
        saved: [],
      };
    case "answer-posted":
      return {
        change: CHANGES.post.change,
        settlement: settled("allowedOnce"),
        line: changedLine(
          "done",
          CHANGES.post.done,
          CHANGES.post.change.url,
          null,
        ),
        saved: [],
      };
    default:
      return { change, settlement: null, line: undefined, saved: [] };
  }
}

/** An open question is still on the chat's stream; a settled one is not. */
const OPEN_REQUEST = permissionRequest(REQUEST_ID, {});

const SIGN_IN: BotConnectorSignIn = {
  identity: OWNER_ID,
  session: 1,
  credential: 1,
};

function standingClient(
  rows: readonly ConnectorStandingRow[],
  sent: string[],
  /**
   * Null answers each write at once, and saves. A list holds each answer until
   * it is called; a held "Always" is then answered as a failure.
   */
  held: Array<() => void> | null,
): BotConnectorSettingsClient {
  let saved = [...rows];
  function answer(
    result: BotConnectorSettingsResult,
  ): Promise<BotConnectorSettingsResult> {
    if (held === null) return Promise.resolve(result);
    const answered = Promise.withResolvers<BotConnectorSettingsResult>();
    held.push(() => answered.resolve(result));
    return answered.promise;
  }
  return {
    signIn: () => SIGN_IN,
    subscribe: () => () => undefined,
    send(request: BotConnectorSettingsRequest) {
      let result: BotConnectorSettingsResult = { kind: "not_found" };
      if (request.op === "standing.list") {
        result = {
          kind: "ok",
          answer: { op: "standing.list", standing: saved },
        };
      } else if (request.op === "standing.allow") {
        sent.push(`allow:${request.write.action}`);
        if (held !== null) return answer(result);
        const row = {
          provider: request.write.provider,
          action: request.write.action,
          label: "Saved",
          allowedBy: null,
        };
        saved = [...saved, row];
        result = { kind: "ok", answer: { op: "standing.allow", row } };
      } else if (request.op === "standing.remove") {
        sent.push("remove");
        saved = [];
        return answer({ kind: "ok", answer: { op: "standing.remove" } });
      }
      return Promise.resolve(result);
    },
  };
}

interface RunState {
  readonly revision: number;
  readonly scene: string;
  readonly sceneState: Scene;
  readonly queryClient: QueryClient;
  readonly client: BotConnectorSettingsClient;
}

function buildRun(
  revision: number,
  scene: string,
  sent: string[],
  held: Array<() => void>,
): RunState {
  const sceneState = sceneOf(scene);
  sent.length = 0;
  return {
    revision,
    scene,
    sceneState,
    queryClient: createPageQueryClient(),
    client: standingClient(
      sceneState.saved,
      sent,
      scene === "change-unsaved" || scene === "change-always" ? held : null,
    ),
  };
}

function ChangeQuestionScene(props: {
  readonly run: RunState;
  readonly sent: string[];
}): ReactNode {
  const { run, sent } = props;
  const [busy, setBusy] = useState(false);
  const session: RequestSession<"permission"> = {
    live: run.sceneState.settlement === null ? OPEN_REQUEST : null,
    settlement: null,
    busy,
    interrupting: false,
    interruptRefused: false,
    isOwner: true,
    ownerName: "Priya",
    running: false,
    supported: true,
    requestAnswer: () => null,
    canStillAnswer: () => false,
    decideRequest: (_requestId, decision) => {
      sent.push(decision);
      setBusy(true);
      return null;
    },
    confirmDecision: (_requestId, decision) => {
      sent.push(decision);
      setBusy(true);
      return Promise.resolve({ kind: "accepted" });
    },
    provideRequestSecret: () => null,
    interruptRequestNow: () => null,
    worktreeBinding: null,
    toldAt: null,
    draft: null,
  };
  return (
    <QueryClientProvider client={run.queryClient}>
      <BotConnectorSettingsClientContext value={run.client}>
        <div
          data-testid="change-column"
          data-scene={run.scene}
          data-revision={String(run.revision)}
          className="w-full"
        >
          <RequestChangeCard
            requestId={REQUEST_ID}
            change={run.sceneState.change}
            post={
              run.scene === "jira-post"
                ? {
                    kind: "post",
                    post: {
                      question: run.sceneState.change.question,
                      sends: "x".repeat(1_100) + " last line",
                    },
                    input: null,
                  }
                : null
            }
            line={run.sceneState.line}
            settlement={run.sceneState.settlement}
            session={session}
            aside={null}
          />
        </div>
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
}

export function ChangeQuestionFixture(): ReactNode {
  const [sent] = useState<string[]>([]);
  const [held] = useState<Array<() => void>>([]);
  const revisionRef = useRef(0);
  const [run, setRun] = useState<RunState>(() =>
    buildRun(0, INITIAL_SCENE, sent, held),
  );
  useEffect(() => {
    window.__changeQuestion = {
      ready: true,
      show: (next) => {
        useSettingsStore.getState().setTheme(next.theme);
        revisionRef.current += 1;
        const revision = revisionRef.current;
        setRun(buildRun(revision, next.scene, sent, held));
        return revision;
      },
      sent: () => [...sent],
      answerHeld: () => {
        for (const release of held.splice(0)) release();
      },
    };
    return () => {
      window.__changeQuestion = undefined;
    };
  }, [held, sent]);

  // An open question's change rides the live request; a card with no live
  // request is drawn from its stamp, as a chat opened again draws it.
  return (
    <EpicSessionContext value={SESSION}>
      <ChatAttachmentScopeContext.Provider
        value={{
          epicId: EPIC_ID,
          chatId: BOT_ID,
          hostId: "host-a",
          servingHostId: "host-a",
          computerOutOfReach: false,
          hostVersion: null,
          client: null,
          imageWaitsFor: null,
        }}
      >
        <ProposalEditContext value>
          <TooltipProvider>
            <main className="min-h-screen bg-background p-3 text-foreground">
              <ChangeQuestionScene key={run.revision} run={run} sent={sent} />
            </main>
          </TooltipProvider>
        </ProposalEditContext>
      </ChatAttachmentScopeContext.Provider>
    </EpicSessionContext>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root was not found");
createRoot(root).render(<ChangeQuestionFixture />);
