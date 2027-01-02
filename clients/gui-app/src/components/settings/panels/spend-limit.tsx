import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { operationIdentity } from "@/hooks/environment/scoped-authn";
import {
  openCloud,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useLiveFlag } from "../environment/configuration-source";
import {
  changeLimit,
  type LimitChange,
  type SpendProjection,
} from "./environment-spend-service";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { spendKeys } from "@/lib/query-keys/environment-spend-keys";
import { creditUnits } from "../environments/environment-creation";
import { credits } from "./spend-credits";
import type { SpendScope } from "./use-spend-scope";

interface LimitDraft {
  value: string;
  revision: string;
}

function limitEditor(
  totals: SpendProjection["totals"],
  draft: LimitDraft | null,
  readOnly: boolean,
) {
  const current = totals.limit === null ? "" : credits(totals.limit);
  const value = draft?.value ?? current;
  const units = value === "" ? null : (creditUnits(value) ?? undefined);
  const revision = draft?.revision ?? totals.spendPolicyRevision;
  return {
    value,
    units,
    revision,
    stale: !readOnly && revision !== totals.spendPolicyRevision,
  };
}

export function SpendLimit({
  spend,
  scope,
  compact,
}: {
  spend: SpendProjection;
  scope: SpendScope;
  compact: boolean;
}) {
  const source = useEnvironmentCloud();
  const client = useQueryClient();
  const { identity, owner } = scope;
  const { home, totals, canSetLimit } = spend;
  const mayWrite = useLiveFlag(canSetLimit);
  const slot = useWriteSlot<"limit">();
  const [draft, setDraft] = useState<LimitDraft | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<LimitChange | null>(null);
  const [failed, setFailed] = useState(false);
  const save = usePressCapturedMutation<
    boolean,
    Error,
    LimitChange,
    EnvironmentCloud
  >(() => openCloud(source), {
    networkMode: "always",
    retry: false,
    mutationFn: (change: LimitChange, cloud) => {
      if (!mayWrite()) throw new Error(SETTINGS_REFUSED_MESSAGE);
      return changeLimit(cloud, scope, change);
    },
  });
  const busy = slot.holder !== null;
  const readOnly = unconfirmed !== null || busy || !canSetLimit;
  const { value, units, revision, stale } = limitEditor(
    totals,
    draft,
    readOnly,
  );

  async function saveLimit(units: string | null) {
    try {
      // A lost reply or pending recovery must resume the same operation.
      const change: LimitChange = unconfirmed ?? {
        ...operationIdentity(identity, owner),
        environmentId: home.id,
        kind: "setSpendLimit",
        limit: units,
        spendPolicyRevision: totals.spendPolicyRevision,
      };
      setUnconfirmed(change);
      const applied = await save.mutateAsync(change);
      setUnconfirmed(null);
      setFailed(!applied);
      await client.invalidateQueries({
        queryKey: spendKeys.person(identity.userId),
      });
      if (applied) setDraft(null);
    } catch {
      setFailed(true);
    }
  }

  function submit() {
    if (!mayWrite() || units === undefined) return;
    const release = slot.take("limit");
    if (release) void saveLimit(units).finally(release);
  }

  return (
    <form
      className="grid min-w-0 gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (!stale) submit();
      }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Input
          aria-label={
            compact ? `${home.name} monthly limit` : "Monthly spend limit"
          }
          id={`limit-${home.id}`}
          name="limit"
          inputMode="decimal"
          placeholder="No limit"
          className={compact ? "min-w-0" : "max-w-28"}
          readOnly={readOnly}
          disabled={!canSetLimit}
          aria-invalid={units === undefined}
          value={value}
          onChange={(event) => {
            setFailed(false);
            setDraft({
              value: event.target.value,
              revision,
            });
          }}
        />
        {compact ? null : "credits"}
        {canSetLimit && !stale ? (
          <SaveLimitButton
            busy={busy}
            invalid={units === undefined}
            retry={unconfirmed !== null && failed}
            compact={compact}
          />
        ) : null}
      </div>
      {stale ? (
        <div className="flex flex-wrap items-center gap-2">
          <span role="alert" className="text-ui-xs text-destructive">
            The limit changed while you were editing.
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={units === undefined}
            onClick={submit}
          >
            Save my limit
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setDraft(null);
              setFailed(false);
            }}
          >
            Use new limit
          </Button>
        </div>
      ) : null}
      {!stale && (failed || units === undefined) ? (
        <span role="alert" className="text-ui-xs text-destructive">
          {SETTINGS_REFUSED_MESSAGE}
        </span>
      ) : null}
    </form>
  );
}

function SaveLimitButton({
  busy,
  invalid,
  retry,
  compact,
}: {
  busy: boolean;
  invalid: boolean;
  retry: boolean;
  compact: boolean;
}) {
  const saveLabel = compact ? "Save" : "Save limit";
  return (
    <Button
      type="submit"
      size="sm"
      variant="outline"
      disabled={invalid || busy}
    >
      {busy ? (
        <AgentSpinningDots
          variant="ring"
          className={undefined}
          testId={undefined}
        />
      ) : null}
      {retry ? "Try again" : saveLabel}
    </Button>
  );
}
