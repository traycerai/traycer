/**
 * A host that serves the index questions and artifact writes used by suites
 * whose components call them through a real host client.
 *
 *   const questions = createFakeEpicIndexQuestions(queryClient);
 *   setTestEpicSessionHostClientResolver(() => questions.hostClient);
 *   // or provide `questions.hostClient` as the session's host client.
 *
 *   questions.answer("searchTitles", { kind: "answer", hits, nextCursor: null });
 *   questions.requests("searchTitles"); // its requests so far, in order
 *   questions.allRequests(); // every request the fake serves so far
 *
 * `deleteArtifact` and `renameArtifact` serve the plain artifact writes.
 * Tests can hold their replies independently.
 *
 * - Each request is checked against the method's request schema when it
 *   arrives, and each answer against its response schema before it is
 *   returned, so a fixture that breaks the contract fails loudly.
 * - `answer` sets what every later request of that question gets, a value or
 *   a function of the request. A question with no answer set fails the test.
 * - `fail` makes later requests of a question fail with a host error.
 * - `setEndpoint(false)` takes the host's RPC address away, so the host is not
 *   ready and every reader of its client is disabled by the host-query
 *   readiness gate; `setEndpoint(true)` gives it back.
 * - `holdNext` keeps the next request of a question unanswered until
 *   `release` gives it a reply, so a test can land a reply late.
 */
import { QueryObserver, type QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { installHostConnectionRegistrySource } from "@traycer-clients/shared/host-client/host-connection-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  deleteArtifactRequestSchema,
  deleteArtifactResponseSchema,
  type DeleteArtifactRequest,
  type DeleteArtifactResponse,
  renameArtifactRequestSchema,
  renameArtifactResponseSchema,
  type RenameArtifactRequest,
  type RenameArtifactResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  epicIndexDeleteSubtreeRequestSchema,
  epicIndexDeleteSubtreeResponseSchema,
  type EpicIndexDeleteSubtreeRequest,
  type EpicIndexDeleteSubtreeResponse,
} from "@traycer/protocol/host/epic/index-delete";
import {
  epicIndexCanExportSelectionRequestSchema,
  epicIndexCanExportSelectionResponseSchema,
  epicIndexFirstOpenableRequestSchema,
  epicIndexFirstOpenableResponseSchema,
  epicIndexResolvePathsRequestSchema,
  epicIndexResolvePathsResponseSchema,
  epicIndexSearchTitlesRequestSchema,
  epicIndexSearchTitlesResponseSchema,
  epicIndexSummarizeSubtreesRequestSchema,
  epicIndexSummarizeSubtreesResponseSchema,
  type EpicIndexCanExportSelectionRequest,
  type EpicIndexCanExportSelectionResponse,
  type EpicIndexFirstOpenableRequest,
  type EpicIndexFirstOpenableResponse,
  type EpicIndexResolvePathsRequest,
  type EpicIndexResolvePathsResponse,
  type EpicIndexSearchTitlesRequest,
  type EpicIndexSearchTitlesResponse,
  type EpicIndexSummarizeSubtreesRequest,
  type EpicIndexSummarizeSubtreesResponse,
} from "@traycer/protocol/host/epic/index-questions";
import type { HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

export const SECOND_HOST_ID = "host-second";

interface QuestionContracts {
  readonly resolvePaths: {
    readonly request: EpicIndexResolvePathsRequest;
    readonly response: EpicIndexResolvePathsResponse;
  };
  readonly searchTitles: {
    readonly request: EpicIndexSearchTitlesRequest;
    readonly response: EpicIndexSearchTitlesResponse;
  };
  readonly summarizeSubtrees: {
    readonly request: EpicIndexSummarizeSubtreesRequest;
    readonly response: EpicIndexSummarizeSubtreesResponse;
  };
  readonly canExportSelection: {
    readonly request: EpicIndexCanExportSelectionRequest;
    readonly response: EpicIndexCanExportSelectionResponse;
  };
  readonly firstOpenable: {
    readonly request: EpicIndexFirstOpenableRequest;
    readonly response: EpicIndexFirstOpenableResponse;
  };
  readonly deleteSubtree: {
    readonly request: EpicIndexDeleteSubtreeRequest;
    readonly response: EpicIndexDeleteSubtreeResponse;
  };
  readonly renameArtifact: {
    readonly request: RenameArtifactRequest;
    readonly response: RenameArtifactResponse;
  };
  readonly deleteArtifact: {
    readonly request: DeleteArtifactRequest;
    readonly response: DeleteArtifactResponse;
  };
}

export type EpicIndexQuestionName = keyof QuestionContracts;

type Answer<Name extends EpicIndexQuestionName> =
  | QuestionContracts[Name]["response"]
  | ((
      request: QuestionContracts[Name]["request"],
    ) => QuestionContracts[Name]["response"]);

export interface FakeEpicIndexQuestions {
  /** Provide this as the session's host client. */
  readonly hostClient: HostClient<HostRpcRegistry>;
  /**
   * The requester for the fake's other computer, `SECOND_HOST_ID`: the same
   * handlers answer it, so a test tells the hosts apart by what it asks.
   */
  readonly secondHostClient: HostClient<HostRpcRegistry>;
  /** What every later request of the question is answered with. */
  readonly answer: <Name extends EpicIndexQuestionName>(
    name: Name,
    answer: Answer<Name>,
  ) => void;
  /** Every later request of the question fails with a host error. */
  readonly fail: (name: EpicIndexQuestionName, message: string) => void;

  /** Whether the host has an RPC address, or its directory row is missing. */
  readonly setEndpoint: (present: boolean | "missing") => void;
  /**
   * The next request of the question is held: it is received at once and
   * answered only when the returned `release` is called with its reply.
   */
  readonly holdNext: <Name extends EpicIndexQuestionName>(
    name: Name,
  ) => {
    readonly requested: Promise<QuestionContracts[Name]["request"]>;
    readonly release: (response: QuestionContracts[Name]["response"]) => void;
    readonly reject: (error: Error) => void;
  };
  /** One question's requests received so far, in order. */
  readonly requests: <Name extends EpicIndexQuestionName>(
    name: Name,
  ) => ReadonlyArray<QuestionContracts[Name]["request"]>;
  readonly artifactDeleteKeys: () => readonly (string | null)[];
  /** Every request received so far, in order. */
  readonly allRequests: () => ReadonlyArray<unknown>;
}

interface Contract<Request, Response> {
  readonly request: { readonly parse: (value: unknown) => Request };
  readonly response: { readonly parse: (value: unknown) => Response };
}

/** Keep a dispatched question alive after the reader switches keys. */
export function observeInFlightIndexQuestion(
  client: QueryClient,
  name: EpicIndexQuestionName,
) {
  const queries = client.getQueryCache().findAll({
    fetchStatus: "fetching",
    predicate: ({ queryKey }) =>
      hostQueryKeys.matchesMethodOnAnyHost(queryKey, `epic.index.${name}`),
  });
  if (queries.length !== 1) {
    throw new Error(`Expected one in-flight epic.index.${name} question`);
  }
  const [query] = queries;
  const observer = new QueryObserver(client, {
    ...query.options,
    queryKey: query.queryKey,
    enabled: false,
  });
  const {
    promise: processed,
    resolve,
    reject,
  } = Promise.withResolvers<unknown>();
  const unsubscribe = observer.subscribe((result) => {
    if (result.fetchStatus !== "idle") return;
    if (result.isSuccess) resolve(result.data);
    if (result.isError) reject(result.error);
  });
  return { processed, unsubscribe };
}

export function createFakeEpicIndexQuestions(
  queryClient: QueryClient,
): FakeEpicIndexQuestions {
  const received: {
    [Name in EpicIndexQuestionName]: Array<QuestionContracts[Name]["request"]>;
  } = {
    resolvePaths: [],
    searchTitles: [],
    summarizeSubtrees: [],
    canExportSelection: [],
    firstOpenable: [],
    deleteSubtree: [],
    deleteArtifact: [],
    renameArtifact: [],
  };
  const arrivals: unknown[] = [];
  const answers: { [Name in EpicIndexQuestionName]?: Answer<Name> } = {};
  const failures = new Map<EpicIndexQuestionName, string>();
  const heldAnswers: {
    [Name in EpicIndexQuestionName]: Array<
      (
        request: QuestionContracts[Name]["request"],
      ) => Promise<QuestionContracts[Name]["response"]>
    >;
  } = {
    resolvePaths: [],
    searchTitles: [],
    summarizeSubtrees: [],
    canExportSelection: [],
    firstOpenable: [],
    deleteSubtree: [],
    deleteArtifact: [],
    renameArtifact: [],
  };
  let requestCount = 0;

  function serve<Name extends EpicIndexQuestionName>(
    name: Name,
    contract: Contract<
      QuestionContracts[Name]["request"],
      QuestionContracts[Name]["response"]
    >,
  ): (
    raw: unknown,
  ) =>
    | QuestionContracts[Name]["response"]
    | Promise<QuestionContracts[Name]["response"]> {
    return (raw) => {
      const request = contract.request.parse(raw);
      received[name].push(request);
      arrivals.push(request);
      const held = heldAnswers[name].shift();
      if (held !== undefined) {
        return held(request).then((response) =>
          contract.response.parse(response),
        );
      }
      const failure = failures.get(name);
      if (failure !== undefined) throw new Error(failure);
      const answer = answers[name];
      if (answer === undefined) {
        throw new Error(`No answer is set for ${name}.`);
      }
      return contract.response.parse(
        typeof answer === "function" ? answer(request) : answer,
      );
    };
  }

  const renameArtifact = serve("renameArtifact", {
    request: renameArtifactRequestSchema,
    response: renameArtifactResponseSchema,
  });
  const deleteArtifact = serve("deleteArtifact", {
    request: deleteArtifactRequestSchema,
    response: deleteArtifactResponseSchema,
  });
  let hostEntry: HostDirectoryEntry | null = mockLocalHostEntry;
  const rowListeners = new Set<() => void>();
  let registryInstalled = false;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `index-question-${String((requestCount += 1))}`,
    handlers: {
      "epic.index.resolvePaths": serve("resolvePaths", {
        request: epicIndexResolvePathsRequestSchema,
        response: epicIndexResolvePathsResponseSchema,
      }),
      "epic.index.searchTitles": serve("searchTitles", {
        request: epicIndexSearchTitlesRequestSchema,
        response: epicIndexSearchTitlesResponseSchema,
      }),
      "epic.index.summarizeSubtrees": serve("summarizeSubtrees", {
        request: epicIndexSummarizeSubtreesRequestSchema,
        response: epicIndexSummarizeSubtreesResponseSchema,
      }),
      "epic.index.canExportSelection": serve("canExportSelection", {
        request: epicIndexCanExportSelectionRequestSchema,
        response: epicIndexCanExportSelectionResponseSchema,
      }),
      "epic.index.firstOpenable": serve("firstOpenable", {
        request: epicIndexFirstOpenableRequestSchema,
        response: epicIndexFirstOpenableResponseSchema,
      }),
      "epic.index.deleteSubtree": serve("deleteSubtree", {
        request: epicIndexDeleteSubtreeRequestSchema,
        response: epicIndexDeleteSubtreeResponseSchema,
      }),
      "epic.renameArtifact": async (raw) => ({
        ...(await renameArtifact(raw)),
        committedSeq: null,
      }),
      "epic.deleteArtifact": async (raw) => ({
        ...(await deleteArtifact(raw)),
        committedSeq: null,
      }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    findHostById: (hostId) => {
      if (hostId === mockLocalHostEntry.hostId) return hostEntry;
      if (hostId === SECOND_HOST_ID && hostEntry !== null) {
        return { ...hostEntry, hostId: SECOND_HOST_ID };
      }
      return null;
    },
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );

  return {
    hostClient: spine.createRequesterForHostId(mockLocalHostEntry.hostId),
    secondHostClient: spine.createRequesterForHostId(SECOND_HOST_ID),
    answer: (name, answer) => {
      failures.delete(name);
      // A generic key cannot index the mapped record for a write; the entry
      // written is the one `name` reads back.
      Object.assign(answers, { [name]: answer });
    },
    fail: (name, message) => {
      failures.set(name, message);
    },
    setEndpoint: (present) => {
      hostEntry =
        present === "missing"
          ? null
          : {
              ...mockLocalHostEntry,
              websocketUrl: present ? mockLocalHostEntry.websocketUrl : null,
            };
      if (!registryInstalled) {
        registryInstalled = true;
        installHostConnectionRegistrySource({
          directory: {
            findById: (hostId) =>
              hostId === mockLocalHostEntry.hostId ? hostEntry : null,
            onDirectoryChanged: (listener) => {
              rowListeners.add(listener);
              return { dispose: () => rowListeners.delete(listener) };
            },
          },
          leases: null,
        });
      }
      for (const listener of rowListeners) listener();
    },
    holdNext: (name) => {
      const requested =
        Promise.withResolvers<QuestionContracts[typeof name]["request"]>();
      const answer =
        Promise.withResolvers<QuestionContracts[typeof name]["response"]>();
      heldAnswers[name].push((request) => {
        requested.resolve(request);
        return answer.promise;
      });
      return {
        requested: requested.promise,
        release: answer.resolve,
        reject: answer.reject,
      };
    },
    requests: (name) => received[name],
    artifactDeleteKeys: () =>
      messenger.calls
        .filter(({ method }) => method === "epic.deleteArtifact")
        .map(({ idempotencyKey }) => idempotencyKey),
    allRequests: () => arrivals,
  };
}
