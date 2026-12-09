/**
 * Read-aloud speaks the label a task chip or located-agent chip shows, on a row
 * that draws its reply (read from the DOM) and on the stopped-boundary row
 * (read from what the window already holds, sending no host request).
 */
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  QueryClientProvider,
  defaultScheduler,
  notifyManager,
  type QueryClient,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ListTaskLight,
  ListTasksResponse,
  TaskContextResult,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { createHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  AGENT_ID,
  HOST_ID,
  OPEN_TASK_ID,
  OTHER_TASK_ID,
  OWNER_KEY,
  USER_ID,
  answerListWith,
  chatProjection,
  disposeOpenEpicListings,
  listTaskLight,
  listedRefRow,
  noopStreamClientFactory,
  openEpicListing,
  referencedAgent,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import {
  LOCAL_VOICE,
  createSynth,
  installSpeech,
} from "@/components/chat/__tests__/fake-speech-synthesis";
import {
  BOT_ID,
  THREAD_ID,
  holdThreads,
  threadSummary,
} from "@/components/chat/__tests__/thread-reference-chip-support";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksQueryKey,
} from "@/lib/cloud-epic-tasks-query";
import { queryKeys } from "@/lib/query-keys";
import { botThreadListParams } from "@/hooks/bots/use-bot-thread-list-query";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { createAppQueryClient } from "@/lib/query-client";
import { taskReferenceLookupKey } from "@/lib/query-keys/__tests__/task-reference-lookup-key";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { MessageSegment } from "@/stores/composer/chat-store";
import {
  recordTaskLoss,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const TASK_ID = "6f1c2a9e-4b7d-4e21-9c3a-1d2e3f4a5b6c";
/** A second task whose id shares its first 8 characters with `TASK_ID`. */
const SIBLING_TASK_ID = `${TASK_ID.slice(0, 8)}-aaaa-4bbb-8ccc-ddddeeeeffff`;

const mocks = vi.hoisted(() => {
  // A host that never answers: a rendered chip may ask, and shows only what
  // the window already holds.
  const request =
    vi.fn<(method: string, params: unknown) => Promise<unknown>>();
  const host = { requestContextUserId: null as string | null };
  return {
    request,
    host,
    /** The window's real client, when a case needs one. */
    windowClient: null as HostClient<HostRpcRegistry> | null,
    client: {
      getActiveHostId: () => "host-test",
      getRequestContextUserId: () => host.requestContextUserId,
      onChange: () => () => undefined,
      request,
      requestWithSignal: request,
    },
  };
});

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => mocks.windowClient ?? mocks.client,
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useOptionalHostClient: () => mocks.windowClient ?? mocks.client,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useRouter: () => ({ state: { location: { pathname: "/epics" } } }),
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => undefined }),
}));

vi.mock("@/hooks/epic/use-epic-agent-open-ref", () => ({
  useEpicAgentOpenRef: () => () => ({ id: "agent", type: "chat" }),
}));

let queryClient: QueryClient;

beforeEach(() => {
  queryClient = createAppQueryClient();
  mocks.host.requestContextUserId = USER_ID;
  mocks.request.mockReset();
  mocks.request.mockImplementation(() => new Promise<never>(() => undefined));
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: "U", email: "u@example.com" },
      { userId: USER_ID, username: "U" },
      [],
    );
  recordNegotiatedHostMethods(HOST_ID, ["agent.resolveReference"]);
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  disposeOpenEpicListings();
  getOpenEpicRegistry().disposeAll();
  resetNegotiatedManifests();
  useTaskLossRegister.setState({ byUserId: {} });
  useAuthStore.getState().setSignedOut();
  installSpeech(null);
  mocks.windowClient = null;
});

/** The window's task list holds `tasks`, as History's first page would. */
function holdTasksInList(tasks: ReadonlyArray<ListTaskLight>): void {
  queryClient.setQueryData<ListTasksResponse>(
    cloudEpicTasksQueryKey(HOST_ID, USER_ID, LIST_CLOUD_TASKS_REQUEST),
    {
      tasks: [...tasks],
      hasMore: false,
      facets: { repos: [], workspaces: [], ownershipScopes: [] },
    },
  );
}

function holdOwnLookup(taskId: string, answer: TaskContextResult): void {
  queryClient.setQueryData(taskReferenceLookupKey(HOST_ID, USER_ID, taskId), {
    tasks: { [taskId]: answer },
  });
}

function locatedKey(text: string) {
  return [
    ...hostQueryKeys.method(HOST_ID, "agent.resolveReference", {
      taskId: OPEN_TASK_ID,
      text,
    }),
    USER_ID,
  ];
}

function holdLocatedAnswer(
  text: string,
  agent: ReferencedAgent | "none",
): void {
  queryClient.setQueryData(locatedKey(text), {
    result: agent === "none" ? { match: "none" } : { match: "agent", agent },
  });
}

function recordNotATask(taskId: string, loss: "gone" | "denied"): void {
  recordTaskLoss({ hostId: HOST_ID, userId: USER_ID }, [taskId], loss);
}

function textSegment(markdown: string): MessageSegment {
  return { id: "reply-seg", kind: "text", markdown, isStreaming: false };
}

function Reply(props: {
  readonly markdown: string;
  readonly boundary: boolean;
}): ReactNode {
  return (
    <AssistantMessageBody
      turnId={null}
      segments={props.boundary ? [] : [textSegment(props.markdown)]}
      backgroundToolBlockIds={new Set<string>()}
      runState={null}
      messageId="assistant:a"
      elapsedStartedAt={0}
      turnHasOnlyAutonomousResumeSegments={false}
      autonomousResumeOwed={false}
      foldedBackgroundEvents={undefined}
      showCompletionFooter
      pausedDurationMs={0}
      pausedSinceMs={null}
      completedAt={5_000}
      stopped={
        props.boundary
          ? {
              stoppedAt: 1_700_000_000_000,
              reason: "Stop requested by owner.",
              turnHadOutput: true,
              turnReplySegments: [textSegment(props.markdown)],
            }
          : null
      }
      meta={null}
      manualRungAnchorId={null}
      nextStepActions={null}
      forkAction={null}
      interviewDeliveryRetry={null}
      routingSettledNoticeId={null}
    />
  );
}

/** Mounts the reply under `epic`, or with no open epic. */
function mountReply(
  markdown: string,
  boundary: boolean,
  epic: OpenEpicStoreHandle | null,
): void {
  const reply = <Reply markdown={markdown} boundary={boundary} />;
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <ChatExpansionTestProviders tileInstanceId="read-aloud-chips-tile">
          {epic === null ? (
            reply
          ) : (
            <EpicSessionContext value={epic}>{reply}</EpicSessionContext>
          )}
        </ChatExpansionTestProviders>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/**
 * Plays the mounted reply and returns what was spoken. The boundary row must
 * have asked the host for nothing.
 */
function play(boundary: boolean): string {
  const synth = createSynth([LOCAL_VOICE]);
  installSpeech(synth);
  fireEvent.click(screen.getByTestId("assistant-reply-read-aloud"));
  act(() => synth.finishAll());
  if (boundary) expect(mocks.request).not.toHaveBeenCalled();
  return synth.spoken.map((utterance) => utterance.text).join(" ");
}

function spokenAfterPlay(
  markdown: string,
  boundary: boolean,
  epic: OpenEpicStoreHandle | null,
): string {
  installSpeech(createSynth([LOCAL_VOICE]));
  mountReply(markdown, boundary, epic);
  return play(boundary);
}

function emptyEpic(): OpenEpicStoreHandle {
  return openEpicListing({ chats: [] });
}

const ROWS = [
  ["a row that draws its reply", false],
  ["the stopped-boundary row", true],
] as const;

describe.each(ROWS)("task chips in an open epic on %s", (_where, boundary) => {
  function spoken(markdown: string): string {
    return spokenAfterPlay(markdown, boundary, emptyEpic());
  }

  it("speaks the title the cached task list holds", () => {
    holdTasksInList([listTaskLight(TASK_ID, "Ship the release")]);

    expect(spoken(`See ${TASK_ID} today.`)).toBe("See Ship the release today.");
  });

  it("speaks a mounted task's live title over a stale listed one", () => {
    holdTasksInList([listTaskLight(TASK_ID, "Stale title")]);
    const mounted = openStoreForTest({
      epicId: TASK_ID,
      userId: null,
      factories: {
        streamClientFactory: noopStreamClientFactory,
        laneSelection: null,
      },
      writeCommand: null,
    });
    mounted.store.setState((state) => ({
      epic: { ...state.epic, title: "Live title" },
    }));
    getOpenEpicRegistry().acquireMounted(TASK_ID, () => mounted);

    expect(spoken(`See ${TASK_ID}.`)).toBe("See Live title.");
  });

  it("speaks the title the chip's own cached lookup found", () => {
    holdOwnLookup(TASK_ID, {
      status: "found",
      task: listTaskLight(TASK_ID, "Looked up"),
    });

    expect(spoken(`See ${TASK_ID}.`)).toBe("See Looked up.");
  });

  it("speaks the title another surface's cached lookup found", () => {
    queryClient.setQueryData(
      queryKeys.hostEpicTaskContexts(HOST_ID, USER_ID, [
        TASK_ID,
        OTHER_TASK_ID,
      ]),
      {
        tasks: {
          [TASK_ID]: {
            status: "found",
            task: listTaskLight(TASK_ID, "From the tab strip"),
          },
        },
      },
    );

    expect(spoken(`See ${TASK_ID}.`)).toBe("See From the tab strip.");
  });

  it("speaks the title of the one held task a prefix begins", () => {
    holdTasksInList([listTaskLight(TASK_ID, "Ship the release")]);

    expect(spoken(`See ${TASK_ID.slice(0, 8)}.`)).toBe("See Ship the release.");
  });

  it("reads a prefix of two held tasks as written", () => {
    holdTasksInList([
      listTaskLight(TASK_ID, "Ship the release"),
      listTaskLight(SIBLING_TASK_ID, "Another"),
    ]);
    const prefix = TASK_ID.slice(0, 8);

    expect(spoken(`See ${prefix}.`)).toBe(`See ${prefix}.`);
  });

  it.each(["gone", "denied"] as const)(
    "reads a task recorded as %s as written, though the list holds its title",
    (loss) => {
      holdTasksInList([listTaskLight(TASK_ID, "Ship the release")]);
      recordNotATask(TASK_ID, loss);

      expect(spoken(`See ${TASK_ID}.`)).toBe(`See ${TASK_ID}.`);
    },
  );

  it("reads an id the window knows nothing of as written", () => {
    expect(spoken(`See ${TASK_ID}.`)).toBe(`See ${TASK_ID}.`);
  });

  it("reads a task id in inline code as written", () => {
    holdTasksInList([listTaskLight(TASK_ID, "Ship the release")]);

    expect(spoken(`Run \`${TASK_ID}\`.`)).toBe(`Run ${TASK_ID}.`);
  });

  it("does not speak a task's title inside an artifact path", () => {
    holdTasksInList([listTaskLight(TASK_ID, "Ship the release")]);
    const path = `/epics/${TASK_ID}/artifacts/plan.md`;

    expect(spoken(`See ${path}.`)).toBe(`See ${path}.`);
  });

  it("reads an id two of the open task's agents share as written", () => {
    holdTasksInList([listTaskLight(TASK_ID, "Ship the release")]);
    const epic = openEpicListing({
      chats: [
        chatProjection("chat-a", "Planner"),
        chatProjection("chat-b", "Builder"),
      ],
    });
    answerListWith(
      epic,
      ["chat-a", "chat-b"].map((chatId) =>
        listedRefRow({
          chatId,
          ownerUserId: OWNER_KEY,
          publicId: TASK_ID,
          title: chatId,
        }),
      ),
    );

    expect(spokenAfterPlay(`See ${TASK_ID}.`, boundary, epic)).toBe(
      `See ${TASK_ID}.`,
    );
  });

  it("reads an agent still converting as written, not as the task of its id", () => {
    holdTasksInList([listTaskLight(TASK_ID, "Ship the release")]);
    const epic = openEpicListing({
      chats: [{ ...chatProjection(TASK_ID, "Planner"), pendingMove: true }],
    });

    expect(spokenAfterPlay(`See ${TASK_ID}.`, boundary, epic)).toBe(
      `See ${TASK_ID}.`,
    );
  });
});

describe.each(ROWS)("a held bot thread's chip on %s", (_where, boundary) => {
  function holdThread(excerpt: string | null): void {
    holdThreads(queryClient, [threadSummary(THREAD_ID, excerpt)], {
      botId: BOT_ID,
      hostId: HOST_ID,
    });
  }

  it("speaks the thread, not a task or located agent held under its id", () => {
    holdThread("Nightly build");
    holdTasksInList([listTaskLight(THREAD_ID, "Ship the release")]);
    holdLocatedAnswer(THREAD_ID, referencedAgent({ publicId: THREAD_ID }));

    expect(
      spokenAfterPlay(
        `See ${THREAD_ID} and \`${THREAD_ID}\`.`,
        boundary,
        emptyEpic(),
      ),
    ).toBe("See thread Nightly build and thread Nightly build.");
  });

  it("speaks only 'thread' for a thread with no excerpt", () => {
    holdThread(null);

    expect(spokenAfterPlay(`See ${THREAD_ID}.`, boundary, emptyEpic())).toBe(
      "See thread.",
    );
  });
});

function switchAccount(): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-other", userName: "O", email: "other@example.com" },
      { userId: "user-other", username: "O" },
      [],
    );
}

const DEPARTURES = [
  ["the account is switched", switchAccount],
  ["the person signs out", () => useAuthStore.getState().setSignedOut()],
] as const;

const THREAD_LIST_KEY = hostQueryKeys.method(
  HOST_ID,
  "bot.thread.list",
  botThreadListParams(BOT_ID),
);

/**
 * Keeps the query library's scheduled notifications, so a drawn chip is not
 * redrawn. The returned release delivers them.
 */
function holdNotifications(): () => void {
  const held: Array<() => void> = [];
  notifyManager.setScheduler((notify) => held.push(notify));
  return () => {
    notifyManager.setScheduler(defaultScheduler);
    act(() => held.forEach((notify) => notify()));
  };
}

const REFUSAL = new HostRpcError({
  code: "FORBIDDEN",
  message: "refused",
  requestId: "req-1",
  method: "bot.thread.list",
  fatalDetails: null,
});

/** The host answers the held thread list's next read with a lasting refusal. */
async function refuseThreadList(): Promise<void> {
  await expect(
    queryClient.fetchQuery({
      queryKey: THREAD_LIST_KEY,
      queryFn: () => Promise.reject(REFUSAL),
      staleTime: 0,
    }),
  ).rejects.toBe(REFUSAL);
}

describe.each(ROWS)(
  "a thread held by the outgoing account on %s",
  (_where, boundary) => {
    const written = `See ${THREAD_ID}.`;

    function holdThread(excerpt: string): void {
      holdThreads(queryClient, [threadSummary(THREAD_ID, excerpt)], {
        botId: BOT_ID,
        hostId: HOST_ID,
      });
    }

    function mount(): void {
      installSpeech(createSynth([LOCAL_VOICE]));
      mountReply(written, boundary, null);
    }

    it.each(DEPARTURES)(
      "is not spoken by a mounted row once %s",
      (_how, leave) => {
        holdThread("Private excerpt");
        mount();

        const release = holdNotifications();
        try {
          act(leave);
        } finally {
          release();
        }
        expect(document.querySelector("[data-thread-reference]")).toBeNull();

        expect(play(boundary)).toBe(written);
      },
    );

    it.each(DEPARTURES)(
      "is not spoken by a remounted row when %s while unmounted",
      (_how, leave) => {
        holdThread("Private excerpt");
        mount();
        expect(play(boundary)).toBe("See thread Private excerpt.");
        cleanup();

        leave();
        mount();

        expect(play(boundary)).toBe(written);
      },
    );

    it("is not spoken when cached and left behind before any row mounted", () => {
      holdThread("Private excerpt");

      switchAccount();
      mount();

      expect(play(boundary)).toBe(written);
    });

    it("gives way to the thread list the incoming account reads", () => {
      holdThread("Private excerpt");
      switchAccount();
      holdThread("Their excerpt");
      mount();

      expect(play(boundary)).toBe("See thread Their excerpt.");
    });
  },
);

describe.each(ROWS)(
  "a reply being read on %s when its account goes",
  (_where, boundary) => {
    it.each(DEPARTURES)("stops once %s", (_how, leave) => {
      holdThreads(queryClient, [threadSummary(THREAD_ID, "Private excerpt")], {
        botId: BOT_ID,
        hostId: HOST_ID,
      });
      const synth = createSynth([LOCAL_VOICE]);
      installSpeech(synth);
      mountReply(`First paragraph.\n\nSee ${THREAD_ID}.`, boundary, null);
      const button = screen.getByTestId("assistant-reply-read-aloud");
      fireEvent.click(button);
      expect(synth.spoken.map((utterance) => utterance.text)).toEqual([
        "First paragraph.",
      ]);
      const cancelsBefore = synth.cancelCount();

      act(leave);

      expect(synth.cancelCount()).toBe(cancelsBefore + 1);
      expect(button.getAttribute("aria-label")).toBe("Read reply aloud");
      // An engine fires a cancelled utterance's events late.
      act(() => synth.spoken[0].onend?.());
      expect(synth.spoken).toHaveLength(1);
      if (boundary) expect(mocks.request).not.toHaveBeenCalled();
    });
  },
);

describe("a thread chip not yet redrawn", () => {
  const TOKENS = [THREAD_ID, THREAD_ID.slice(0, 8)];

  /** A drawn row whose chip speaks the held excerpt. */
  function mountHeldChip(token: string): void {
    holdThreads(queryClient, [threadSummary(THREAD_ID, "Private excerpt")], {
      botId: BOT_ID,
      hostId: HOST_ID,
    });
    installSpeech(createSynth([LOCAL_VOICE]));
    mountReply(`See ${token}.`, false, null);
    expect(play(false)).toBe("See thread Private excerpt.");
  }

  function playStaleChip(): string {
    expect(document.querySelector("[data-thread-reference]")).not.toBeNull();
    return play(false);
  }

  it.each(
    DEPARTURES.flatMap(([how, leave]) =>
      TOKENS.map((token) => [token, how, leave] as const),
    ),
  )("is read as %s, as written, once %s", (token, _how, leave) => {
    mountHeldChip(token);
    const release = holdNotifications();
    try {
      act(leave);

      expect(playStaleChip()).toBe(`See ${token}.`);
    } finally {
      release();
    }
  });

  it.each(TOKENS)(
    "is read as %s, as written, once the host refuses the list",
    async (token) => {
      mountHeldChip(token);
      const release = holdNotifications();
      try {
        await refuseThreadList();

        expect(playStaleChip()).toBe(`See ${token}.`);
      } finally {
        release();
      }
    },
  );

  it("is read as written when the incoming account holds the same thread", () => {
    mountHeldChip(THREAD_ID);
    const release = holdNotifications();
    try {
      act(() => {
        switchAccount();
        holdThreads(
          queryClient,
          [threadSummary(THREAD_ID, "Incoming excerpt")],
          { botId: BOT_ID, hostId: HOST_ID },
        );
      });

      expect(playStaleChip()).toBe(`See ${THREAD_ID}.`);
    } finally {
      release();
    }
  });
});

describe("a thread list the window may no longer show", () => {
  const answer = {
    threads: [threadSummary(THREAD_ID, "Private excerpt")],
    trunkCostUsd: null,
    threadAnchors: null,
    nextCursor: null,
    total: 1,
  };

  function spoken(): string {
    return spokenAfterPlay(`See ${THREAD_ID}.`, true, null);
  }

  it("is not spoken after the host refuses it for good", async () => {
    queryClient.setQueryData(THREAD_LIST_KEY, answer);

    await refuseThreadList();

    expect(spoken()).toBe(`See ${THREAD_ID}.`);
  });

  /** A read of the list, `during` which something happens before it answers. */
  async function readThreadList(during: () => void): Promise<void> {
    const response = Promise.withResolvers<typeof answer>();
    const read = queryClient.fetchQuery({
      queryKey: THREAD_LIST_KEY,
      queryFn: () => response.promise,
    });
    during();
    response.resolve(answer);
    await read;
  }

  it("is spoken when its read started and ended under one account", async () => {
    await readThreadList(() => undefined);

    expect(spoken()).toBe("See thread Private excerpt.");
  });

  it("is not spoken when its read straddled an account switch", async () => {
    await readThreadList(switchAccount);

    expect(spoken()).toBe(`See ${THREAD_ID}.`);
  });
});

describe("caches filled after the stopped-boundary row mounted", () => {
  it("are read when Play is pressed", () => {
    installSpeech(createSynth([LOCAL_VOICE]));
    mountReply(`See ${TASK_ID}, ask \`${AGENT_ID}\`.`, true, emptyEpic());

    act(() => {
      holdTasksInList([listTaskLight(TASK_ID, "Ship the release")]);
      holdLocatedAnswer(AGENT_ID, referencedAgent({}));
    });

    expect(play(true)).toBe("See Ship the release, ask Fix the build.");
  });
});

describe.each(ROWS)("chips with no open epic on %s", (_where, boundary) => {
  function spoken(markdown: string): string {
    return spokenAfterPlay(markdown, boundary, null);
  }

  it("speaks the title the cached task list holds", () => {
    holdTasksInList([listTaskLight(TASK_ID, "Ship the release")]);

    expect(spoken(`See ${TASK_ID}.`)).toBe("See Ship the release.");
  });

  it.each(["gone", "denied"] as const)(
    "reads a task recorded as %s as written",
    (loss) => {
      holdTasksInList([listTaskLight(TASK_ID, "Ship the release")]);
      recordNotATask(TASK_ID, loss);

      expect(spoken(`See ${TASK_ID}.`)).toBe(`See ${TASK_ID}.`);
    },
  );

  it("reads an unknown id and an inline-code task id as written", () => {
    holdTasksInList([listTaskLight(TASK_ID, "Ship the release")]);

    expect(spoken(`See ${OTHER_TASK_ID} and \`${TASK_ID}\`.`)).toBe(
      `See ${OTHER_TASK_ID} and ${TASK_ID}.`,
    );
  });

  it("reads a located agent's id as written", () => {
    recordNotATask(AGENT_ID, "gone");
    holdLocatedAnswer(AGENT_ID, referencedAgent({}));

    expect(spoken(`Ask ${AGENT_ID} or \`${AGENT_ID}\`.`)).toBe(
      `Ask ${AGENT_ID} or ${AGENT_ID}.`,
    );
  });
});

describe.each(ROWS)(
  "located agent chips in an open epic on %s",
  (_where, boundary) => {
    function spoken(markdown: string): string {
      return spokenAfterPlay(markdown, boundary, emptyEpic());
    }

    /** The id is settled as no task's, and the host's answer names an agent. */
    function holdLocatedAgent(): void {
      recordNotATask(AGENT_ID, "gone");
      holdLocatedAnswer(AGENT_ID, referencedAgent({}));
    }

    const written = `Ask ${AGENT_ID}.`;

    it("speaks the agent's title once the id is recorded as no task", () => {
      holdLocatedAgent();

      expect(spoken(written)).toBe("Ask Fix the build.");
    });

    it.each<[string, TaskContextResult]>([
      ["confirmed absent", { status: "confirmed-absent" }],
      ["denied", { status: "unknown", reason: "denied" }],
    ])(
      "speaks the agent's title once the cached task lookup is %s",
      (_label, answer) => {
        holdOwnLookup(AGENT_ID, answer);
        holdLocatedAnswer(AGENT_ID, referencedAgent({}));

        expect(spoken(written)).toBe("Ask Fix the build.");
      },
    );

    it("speaks the agent's title for an id in inline code, with no task lookup", () => {
      holdLocatedAnswer(AGENT_ID, referencedAgent({}));

      expect(spoken(`Ask \`${AGENT_ID}\`.`)).toBe("Ask Fix the build.");
    });

    it.each([null, "  "])("speaks 'Untitled agent' for title %j", (title) => {
      recordNotATask(AGENT_ID, "gone");
      holdLocatedAnswer(AGENT_ID, referencedAgent({ title }));

      expect(spoken(written)).toBe("Ask Untitled agent.");
    });

    it("reads the id as written when the host found no agent", () => {
      recordNotATask(AGENT_ID, "gone");
      holdLocatedAnswer(AGENT_ID, "none");

      expect(spoken(written)).toBe(written);
    });

    it("speaks the title cached for the id as written, whatever case the agent's own id has", () => {
      const upper = AGENT_ID.toUpperCase();
      recordNotATask(upper, "gone");
      holdLocatedAnswer(upper, referencedAgent({ publicId: AGENT_ID }));

      expect(spoken(`Ask ${upper}.`)).toBe("Ask Fix the build.");
    });

    it("reads an id as written when only its other letter case is cached", () => {
      const upper = AGENT_ID.toUpperCase();
      recordNotATask(upper, "gone");
      holdLocatedAnswer(AGENT_ID, referencedAgent({}));

      expect(spoken(`Ask ${upper}.`)).toBe(`Ask ${upper}.`);
    });

    it("reads a prose id as written while its task lookup is unsettled", () => {
      holdLocatedAnswer(AGENT_ID, referencedAgent({}));

      expect(spoken(written)).toBe(written);
    });

    it.each<[string, () => void]>([
      [
        "the host does not offer the lookup",
        () => {
          resetNegotiatedManifests();
          recordNegotiatedHostMethods(HOST_ID, []);
        },
      ],
      [
        "the last read failed",
        () => {
          const query = queryClient
            .getQueryCache()
            .find({ queryKey: locatedKey(AGENT_ID), exact: true });
          if (query === undefined) throw new Error("no cached lookup");
          query.setState({ status: "error", error: new Error("failed") });
        },
      ],
      [
        "cloud authorization is lost",
        () => useAuthStore.setState({ status: "unverified" }),
      ],
      [
        "the host client is not ready",
        () => {
          mocks.host.requestContextUserId = null;
        },
      ],
    ])("does not speak a retained answer when %s", (_why, lose) => {
      holdLocatedAgent();
      lose();

      expect(spoken(written)).toBe(written);
    });
  },
);

describe("a located agent chip on a task Traycer cloud serves, with no computer", () => {
  let messenger: MockHostMessenger<HostRpcRegistry>;

  beforeEach(() => {
    mountTestSelectionAuthority({
      hosts: [],
      readyComputers: [],
      pool: "ready",
    });
    recordNegotiatedHostMethods(POOL_HOST_ID, ["agent.resolveReference"]);
    messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req",
      handlers: {
        "agent.resolveReference": () => ({
          result: { match: "agent", agent: referencedAgent({}) },
        }),
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (hostId) => (hostId === POOL_HOST_ID ? poolEntry : null),
      messenger,
      routing: {
        plan: createHostRpcTierPlan(poolEntry),
        selectedHostId: () => null,
        serving: () => ({
          servingPeer: poolEntry,
          servingPeerMethods: null,
          servingPeerEnvironmentId: null,
        }),
      },
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
    );
    // The window's client names no host while Traycer cloud serves.
    mocks.windowClient = spine.createRequesterForHostId(null);
  });

  it("is spoken on the stopped-boundary row with the title the chip drew from the pool", async () => {
    const markdown = `Ask \`${AGENT_ID}\`.`;
    const epic = emptyEpic();
    mountReply(markdown, false, epic);
    await screen.findByRole("button", { name: "Fix the build" });
    cleanup();

    expect(spokenAfterPlay(markdown, true, epic)).toBe("Ask Fix the build.");
    expect(
      messenger.calls.map((call) => call.authority.endpoint.hostId),
    ).toEqual([POOL_HOST_ID]);
  });
});
