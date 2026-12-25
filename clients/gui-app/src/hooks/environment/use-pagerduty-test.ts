import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import {
  askPagerDutyTest,
  readPagerDutyTest,
  type PagerDutyConnectionRef,
  type PagerDutyTestReport,
} from "@traycer-clients/shared/environment/pagerduty-test";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import {
  onPressedSignIn,
  useCloudSavePress,
  useEnvironmentCloud,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const ASK_FAILED = "Couldn't ask PagerDuty for its test. Try again.";

/** What the row says when asking PagerDuty for its test failed, or null when nothing is to be said. */
export function askPagerDutyTestFailed(error: Error | null): string | null {
  return error !== null && reportedSaveFailure(error, ASK_FAILED) !== null
    ? ASK_FAILED
    : null;
}
/** PagerDuty sends it within seconds. */
const ARRIVES_WITHIN_MS = 60_000;
const WAITING_POLL_MS = 5_000;
/** One can still come late, and a new connection's first is asked for soon. */
const IDLE_POLL_MS = 30_000;

/** What became of the test event PagerDuty was asked to send. */
export type PagerDutyTest =
  | { readonly kind: "arrived"; readonly at: number }
  | { readonly kind: "waiting" }
  | { readonly kind: "missing" };

interface PagerDutyTestRead {
  /** The connection the report is about, which a new test has to name. */
  readonly connection: PagerDutyConnectionRef;
  readonly test: PagerDutyTest;
}

/**
 * Null says nothing of the test: none was asked for, or the webhook isn't on.
 * PagerDuty sends its test to a webhook that is switched off too, and one that
 * arrives there must not read as if incidents did.
 */
function testRead(
  report: PagerDutyTestReport | null,
  now: number,
): PagerDutyTestRead | null {
  if (report === null || report.state !== "on") return null;
  const { installKey, ownershipGeneration, testAskedAt, testArrivedAt } =
    report;
  const connection = { installKey, ownershipGeneration };
  if (testArrivedAt !== null)
    return {
      connection,
      test: { kind: "arrived", at: Date.parse(testArrivedAt) },
    };
  if (testAskedAt === null) return null;
  const late = now - Date.parse(testAskedAt) >= ARRIVES_WITHIN_MS;
  return { connection, test: { kind: late ? "missing" : "waiting" } };
}

async function readTestNow(
  ...read: Parameters<typeof readPagerDutyTest>
): Promise<PagerDutyTestRead | null> {
  return testRead(await readPagerDutyTest(...read), Date.now());
}

function pollAfter(read: PagerDutyTestRead | null | undefined) {
  if (read?.test.kind === "arrived") return false;
  return read?.test.kind === "waiting" ? WAITING_POLL_MS : IDLE_POLL_MS;
}

/** Under the connector list's key, so whatever reads that list again reads this too. */
function testKey(environmentId: string, viewerId: string) {
  return [
    ...connectorServicesScopeKey(environmentId, viewerId),
    "pagerduty-test",
  ] as const;
}

/** Null while nothing is known. It keeps asking until the test has arrived. */
export function usePagerDutyTest(
  environmentId: string,
): PagerDutyTestRead | null {
  const source = useEnvironmentCloud();
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const { data } = useQuery(
    // `source` is the sign-in of the viewer the key already names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions({
      queryKey: testKey(environmentId, viewerId),
      meta: signInReadMeta(viewerId, null),
      retry: false,
      enabled: source !== null && viewerId.length > 0 && authorized,
      queryFn: async ({ signal }) => {
        if (source === null)
          throw new EnvironmentCloudError("no_response", "No sign-in");
        return readTestNow(source(), environmentId, signal);
      },
      refetchInterval: ({ state }) => pollAfter(state.data),
    }),
  );
  return data ?? null;
}

/** Has PagerDuty send its test again. The answer starts the wait for it. */
export function useAskPagerDutyTest(
  environmentId: string,
): UseMutationResult<PagerDutyTestReport, Error, PagerDutyConnectionRef> {
  const queries = useQueryClient();
  const press = useCloudSavePress();
  const viewerId = useCloudChatViewerId();
  return usePressCapturedMutation<
    PagerDutyTestReport,
    Error,
    PagerDutyConnectionRef,
    PressedCloudSave
  >(() => press(null), {
    mutationFn: (connection, pressed) =>
      onPressedSignIn(
        pressed,
        "connector.install",
        ASK_FAILED,
        async (cloud) => {
          if (cloud === null)
            throw new EnvironmentCloudError("no_response", ASK_FAILED);
          return askPagerDutyTest(cloud, environmentId, connection);
        },
      ),
    onSuccess: async (report) => {
      const queryKey = testKey(environmentId, viewerId);
      // A read sent before the press would put the old outcome back.
      await queries.cancelQueries({ queryKey });
      queries.setQueryData(queryKey, testRead(report, Date.now()));
    },
    onError: () => {
      void queries.invalidateQueries({
        queryKey: testKey(environmentId, viewerId),
      });
    },
  });
}
