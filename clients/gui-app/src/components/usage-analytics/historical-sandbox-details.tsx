import { withListTrigger } from "@/lib/list-reads";
import {
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  readLedger,
  type Ledger,
} from "@/components/usage-analytics/historical-sandbox-ledger";
import {
  available,
  verified,
  inactive,
  needsRefresh,
  scopeEnvironment,
  target,
  type ReadProps,
  type Selection,
} from "@/components/usage-analytics/historical-sandbox-target";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { pressSignIn, type PressSignIn } from "@/lib/auth/press-sign-in";
import { subscribeSignInMoved } from "@/lib/auth/sign-in-moves";
import {
  subscribeHostBindingSnapshot,
  useHostBinding,
} from "@/lib/host/runtime";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

export function HistoricalSandboxDetails(props: Selection): ReactNode {
  const peer = useSelectionAuthorityStore((s) => s.servingPeer);
  const auth = useHostBinding()?.auth;
  const viewer = useAuthStore((s) =>
    s.status === "signed-in" ? s.contextMetadata?.userId : null,
  );
  // This summary can be the only surface open in a window without a task.
  const directory = useEnvironmentListQuery("history");
  const list = useSandboxList("history");
  if (!peer || !viewer || !auth) return null;
  if (list.data && !inactive(list.data, props.sandboxId)) return null;
  const env = directory.data
    ? scopeEnvironment(props.owner, viewer, directory.data.environments)
    : null;
  if (directory.data && !env) return null;
  const environmentId = env?.environmentId ?? null;
  return (
    <HistoryRead
      key={JSON.stringify([
        viewer,
        peer,
        props.owner,
        props.sandboxId,
        props.label,
        props.roster.entryHash,
      ])}
      {...props}
      peer={peer}
      auth={auth}
      viewer={viewer}
      environmentId={environmentId}
      personal={env?.ownerKind === "user"}
      list={list}
      directory={directory}
    />
  );
}

interface Answer {
  readonly belongsTo: (props: ReadProps) => boolean;
  readonly ledger: Ledger | null;
}

async function load(
  client: QueryClient,
  props: ReadProps,
  press: { signIn: PressSignIn; checksOnly: boolean },
  mounted: () => boolean,
): Promise<Answer | null> {
  const belongsTo = (view: ReadProps) =>
    view.auth === props.auth &&
    view.environmentId === props.environmentId &&
    press.signIn.isCurrent();
  const inspect = () =>
    mounted() && belongsTo(props) ? target(client, props, "read") : null;
  const current = () => {
    const rows = inspect();
    return rows !== null && verified(rows);
  };
  const entries = inspect();
  if (!entries) return null;
  const checksOnly = press.checksOnly || !verified(entries);
  try {
    // A press joins any existing refresh. Age gates dispatch, never settlement.
    const stale = entries.filter(needsRefresh);
    if (stale.length > 0) {
      const answers = await Promise.all(
        stale.map(({ query }) =>
          withListTrigger(client, "sandbox-query:user-action", () =>
            query.refetch({ cancelRefetch: false }),
          ),
        ),
      );
      if (answers.some((answer) => !answer.isSuccess)) return null;
    }
    const latest = inspect();
    if (checksOnly || !latest || !verified(latest)) return null;
    if (latest.some(needsRefresh)) return { belongsTo, ledger: null };
    const ledger = await readLedger(props, current);
    return current() ? { belongsTo, ledger } : null;
  } catch {
    if (checksOnly || !current()) return null;
    return { belongsTo, ledger: null };
  }
}

function useVisibility(props: ReadProps, answer: Answer | null | undefined) {
  const client = useQueryClient();
  const mutations = client.getMutationCache();
  return useSyncExternalStore(
    (notify) => {
      const off = [
        client.getQueryCache().subscribe(notify),
        mutations.subscribe(notify),
        useAuthStore.subscribe(notify),
        useSelectionAuthorityStore.subscribe(notify),
        subscribeHostBindingSnapshot(notify),
        subscribeSignInMoved(props.auth, notify),
      ];
      return () => {
        for (const unsubscribe of off) unsubscribe();
      };
    },
    () => {
      // Read the press synchronously: the query can become pending before
      // React receives the mutation observer's next batched notification.
      const pending = mutations.find({
        mutationKey: sandboxMutationKeys.history(props.viewer, props.sandboxId),
        exact: true,
        status: "pending",
      });
      const checking = pending?.state.variables === true;
      const entries = target(client, props, checking ? "checking" : "display");
      if (!entries) return "hidden";
      if (pending) return checking ? "checking" : "reading";
      if (!verified(entries)) return "checks";
      // The cache can settle one render before the directory observer.
      if (props.environmentId === null) return "checking";
      return answer?.belongsTo(props) ? "answer" : "idle";
    },
  );
}

function HistoryRead(props: ReadProps): ReactNode {
  const client = useQueryClient();
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const mutationKey = sandboxMutationKeys.history(
    props.viewer,
    props.sandboxId,
  );
  const filter = { mutationKey, exact: true };
  const read = usePressCapturedMutation<
    Answer | null,
    Error,
    boolean,
    PressSignIn
  >(() => pressSignIn(props.auth), {
    mutationKey,
    retry: false,
    networkMode: "always",
    gcTime: 0,
    mutationFn: (checksOnly, signIn) =>
      load(client, props, { checksOnly, signIn }, () => mounted.current),
  });
  const visibility = useVisibility(props, read.data);
  if (!available(props) || visibility === "hidden") return null;
  const result = visibility === "answer" ? read.data : null;
  const busy =
    read.isPending || visibility === "checking" || visibility === "reading";
  const checks = read.isPending
    ? read.variables
    : visibility === "checks" || visibility === "checking";
  function request() {
    const entries = target(client, props, "read");
    if (busy || client.isMutating(filter) > 0 || !entries) return;
    read.mutate(visibility === "checks" || !verified(entries));
  }
  return (
    <div data-usage-export-exclude="" className="space-y-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={request}
      >
        {busy ? (
          <AgentSpinningDots
            className={undefined}
            testId="history-read-pending"
            variant={undefined}
          />
        ) : null}
        {checks ? "Retry checks" : "Details"}
      </Button>
      {visibility === "checks" ? (
        <p>
          Couldn’t verify this sandbox. Retry checks before opening Details.
        </p>
      ) : null}
      {result?.ledger === null ? (
        <p role="alert">
          Couldn’t load historical details. Select Details to try again.
        </p>
      ) : null}
      {result?.ledger ? <LedgerView data={result.ledger} /> : null}
    </div>
  );
}

function LedgerView({ data }: { readonly data: Ledger }): ReactNode {
  return (
    <section
      aria-label="Historical sandbox details"
      className="space-y-2 wrap-anywhere text-ui-sm"
    >
      <h4 className="font-semibold">Destroyed · Created {data.created}</h4>
      <p>{data.charges}</p>
      <div>
        <h5>History</h5>
        <p className="whitespace-pre-line">{data.history.join("\n")}</p>
      </div>
      <details>
        <summary>Charge breakdown</summary>
        <p className="whitespace-pre-line">{data.exact.join("\n")}</p>
      </details>
    </section>
  );
}
