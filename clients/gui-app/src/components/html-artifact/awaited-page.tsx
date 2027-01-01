import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving";
import { useEffect, useEffectEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { useAwaitedRead } from "./use-awaited-read";

interface AwaitedPageProps {
  readonly page: string;
  readonly reader: ArtifactReadSpan | null;
  readonly failed: boolean;
  readonly final: boolean;
  readonly onRetry: () => void;
  readonly onBoardUnavailable?: () => void;
}

/** A failed link starts its wait with a failed read. A change of reader
 * or bytes starts fresh, even while the old frame is still reporting. */
export function AwaitedPage(props: AwaitedPageProps) {
  const { reader, page } = props;
  const [wait, setWait] = useState({
    reader,
    page,
    key: 0,
    failed: props.failed,
  });
  if (wait.reader !== reader || wait.page !== page)
    setWait({ reader, page, key: wait.key + 1, failed: false });
  return <PageNotice key={wait.key} {...props} initialFailure={wait.failed} />;
}

function PageNotice(
  props: AwaitedPageProps & { readonly initialFailure: boolean },
) {
  // Once shown, the error outlives the operation that triggered it.
  const [failed, setFailed] = useState(props.initialFailure);
  const { shown, retry } = useAwaitedRead({
    failed: failed || props.failed,
    onRetry: () => {
      setFailed(false);
      props.onRetry();
    },
    pauseWhileHidden: props.onBoardUnavailable !== undefined,
  });
  if (!failed && shown === "failed") setFailed(true);
  const unavailable = props.final || shown === "failed" || shown === "slow";
  const report = useEffectEvent(() => props.onBoardUnavailable?.());
  useEffect(() => {
    if (unavailable) report();
  }, [unavailable]);
  if (props.final || shown === "failed")
    return (
      <PageStandIn
        sentence="Couldn't load this page from its host."
        action={{ label: "Retry", onAct: retry }}
      />
    );
  if (shown === "nothing") return null;
  return (
    <PageStandIn
      sentence="Loading…"
      action={shown === "slow" ? { label: "Retry", onAct: retry } : null}
    />
  );
}

/** A stand-in replaces the page and is announced where the page is read. */
export function PageStandIn(props: {
  readonly sentence: string;
  readonly action: {
    readonly label: string;
    readonly onAct: () => void;
  } | null;
}) {
  const { sentence, action } = props;
  return (
    <div
      role="status"
      className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-background p-4 text-ui-sm text-muted-foreground"
    >
      <span>{sentence}</span>
      {action === null ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={action.onAct}
        >
          {action.label}
        </Button>
      )}
    </div>
  );
}
