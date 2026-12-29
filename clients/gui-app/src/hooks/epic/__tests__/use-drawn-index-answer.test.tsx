/**
 * The kept answer's own contract: it is bound to one display session, and
 * within it to one authority epoch, computer, account and question. Driven at
 * the hook because no hold changes the computer or the account alone.
 */
import { QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  renderHook,
  type RenderHookResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { indexStreamClientFactory } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { useDrawnIndexAnswer } from "@/hooks/epic/use-drawn-index-answer";
import type { HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-stream-session";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

interface Answer {
  readonly title: string;
}

interface Inputs {
  readonly displaySession: ArtifactIndexSession;
  readonly hostId: string;
  readonly question: readonly string[];
  readonly activeAnswer: Answer | undefined;
}

const ANSWER: Answer = { title: "Alpha" };

interface OpenedSession {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
}

const openedSessions: ArtifactIndexSession[] = [];

function openSession(): OpenedSession {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  const session = createArtifactIndexSession({
    epicId: "epic-drawn-answer",
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => {
      task();
    },
    now: () => 0,
  });
  openedSessions.push(session);
  return { lane, session };
}

function contextFor(userId: string) {
  const user = createAuthenticatedUserFixture(undefined);
  return createRequestContextFixture({
    user: { ...user, user: { ...user.user, id: userId } },
    origin: "renderer",
  });
}

interface KeptAnswerRig {
  readonly first: OpenedSession;
  readonly other: OpenedSession;
  readonly spine: HostClient<HostRpcRegistry>;
  readonly hook: RenderHookResult<Answer | null, Inputs>;
  readonly unanswered: Inputs;
  readonly returned: (Answer | null)[];
}

/** The hook, asked one question and answered, then left unanswered. */
function keptAnswer(): KeptAnswerRig {
  const first = openSession();
  const other = openSession();
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    schedulingPolicy: hostRpcSchedulingPolicy,
    findHostById: () => mockLocalHostEntry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "drawn-answer",
      handlers: {},
    }),
  });
  spine.setRequestContext(contextFor("user-1"));
  const client = spine.createRequester(mockLocalHostEntry);
  const answered: Inputs = {
    displaySession: first.session,
    hostId: "host-1",
    question: ["alpha"],
    activeAnswer: ANSWER,
  };
  const unanswered: Inputs = { ...answered, activeAnswer: undefined };
  /** Every value returned, the discarded renders' included. */
  const returned: (Answer | null)[] = [];
  const hook = renderHook(
    (inputs: Inputs) => {
      const drawn = useDrawnIndexAnswer<Answer>({ ...inputs, client });
      returned.push(drawn);
      return drawn;
    },
    { initialProps: answered },
  );
  hook.rerender(unanswered);
  expect(hook.result.current).toBe(ANSWER);
  return { first, other, spine, hook, unanswered, returned };
}

describe("useDrawnIndexAnswer", () => {
  let kept: KeptAnswerRig;

  beforeEach(() => {
    kept = keptAnswer();
  });

  afterEach(() => {
    cleanup();
    for (const session of openedSessions.splice(0)) session.dispose();
  });

  it("keeps the answer while no input changes", () => {
    kept.returned.length = 0;

    kept.hook.rerender({ ...kept.unanswered, question: ["alpha"] });

    expect(kept.returned).toEqual([ANSWER]);
  });

  it.each([
    {
      input: "display session",
      change: () =>
        kept.hook.rerender({
          ...kept.unanswered,
          displaySession: kept.other.session,
        }),
      restore: () => kept.hook.rerender(kept.unanswered),
    },
    {
      input: "authority epoch",
      change: () => act(() => kept.first.lane.changeAuthorityEpoch("epoch-2")),
      restore: () => act(() => kept.first.lane.changeAuthorityEpoch("epoch-1")),
    },
    {
      input: "computer",
      change: () =>
        kept.hook.rerender({ ...kept.unanswered, hostId: "host-2" }),
      restore: () => kept.hook.rerender(kept.unanswered),
    },
    {
      input: "account",
      change: () => {
        kept.spine.setRequestContext(contextFor("user-2"));
        kept.hook.rerender(kept.unanswered);
      },
      restore: () => {
        kept.spine.setRequestContext(contextFor("user-1"));
        kept.hook.rerender(kept.unanswered);
      },
    },
    {
      input: "question",
      change: () =>
        kept.hook.rerender({ ...kept.unanswered, question: ["beta"] }),
      restore: () => kept.hook.rerender(kept.unanswered),
    },
  ])(
    "drops the answer for good once the $input changes",
    ({ change, restore }) => {
      kept.returned.length = 0;

      change();
      expect(kept.returned.length).toBeGreaterThan(0);
      restore();

      expect(kept.returned.every((value) => value === null)).toBe(true);
      expect(kept.hook.result.current).toBeNull();
    },
  );
});
