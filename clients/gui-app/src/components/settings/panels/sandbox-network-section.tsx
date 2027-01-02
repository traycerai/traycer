import type { UseMutationResult } from "@tanstack/react-query";
import { useEffect, useId, useState, type ReactNode } from "react";
import type {
  NetworkRules,
  NetworkRulesRead,
} from "@traycer-clients/shared/environment/configuration-network-rules";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import { mayChangeConfiguration } from "@/components/settings/environment/configuration-source";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { SandboxEditorsLine } from "@/components/settings/panels/sandbox-editors-line";
import {
  AgentSpinningDots,
  MutedAgentSpinner,
} from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { useSignInLifetime } from "@/hooks/auth/use-verified-session";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  NETWORK_RULES_SAVE_FAILED,
  useNetworkRulesQuery,
  useNetworkRulesSave,
  useNetworkRulesSaving,
  type NetworkRulesSave,
  type NetworkRulesSaveAnswer,
} from "@/hooks/sandboxes/use-network-rules";
import { useSandboxDefaultsEnvironments } from "@/hooks/sandboxes/use-sandbox-defaults";
import { mayHaveLanded } from "@/lib/environment/environment-cloud-calls";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";
import {
  configurationEnvironmentKey,
  type SandboxPageConfiguration,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  draftOverRead,
  keepNetworkRulesDraft,
  sameNetworkRules,
  typedRulesOf,
  useNetworkRulesDraft,
  type NetworkRulesDraft,
  type TypedNetworkRules,
} from "@/stores/sandboxes/network-rules-draft-store";

const MODES: readonly {
  readonly mode: NetworkRules["mode"];
  readonly label: string;
  readonly said: string;
}[] = [
  { mode: "warn", label: "Allow connections", said: "Connections allowed" },
  { mode: "enforce", label: "Refuse connections", said: "Connections refused" },
];

const READ_FAILED = "Couldn't read these rules.";

/** `Acme's`, or `your Personal`: whose sandboxes and secrets a sentence is about. */
function ownerOf(configuration: SandboxPageConfiguration): string {
  return configuration.kind === "team"
    ? `${configuration.teamName}'s`
    : "your Personal";
}

/**
 * Where the configuration's sandboxes may connect, read only while the tab is
 * `shown`. Editors and admins change it; readers see who can.
 */
export function SandboxNetworkSection(props: {
  readonly configuration: SandboxPageConfiguration;
  readonly shown: boolean;
}): ReactNode {
  const { configuration, shown } = props;
  const viewer = useCloudChatViewerId();
  const lifetime = useSignInLifetime();
  const list = useEnvironmentListQuery(true);
  const listRead = useBoundedRead({
    isPending: shown && list.isPending,
    isError: list.isError,
    refetch: list.refetch,
  });
  const environment =
    useSandboxDefaultsEnvironments(true).get(
      configurationEnvironmentKey(configuration),
    ) ?? null;
  const owner = ownerOf(configuration);
  return (
    <section
      aria-label="Network rules"
      className="mb-6 flex flex-col gap-3"
      data-testid="sandboxes-network"
    >
      <p className="text-ui-sm text-muted-foreground wrap-anywhere">
        Which hosts {owner} sandboxes can connect to. A change also applies to
        sandboxes that are already running.
      </p>
      {environment === null ? (
        <UnreadRules
          pending={listRead.pending || !shown}
          onRetry={listRead.retry}
        />
      ) : (
        <EnvironmentNetworkRules
          key={JSON.stringify([environment.environmentId, viewer, lifetime])}
          environmentId={environment.environmentId}
          viewerId={viewer}
          mayChange={mayChangeConfiguration(environment.role)}
          owner={owner}
          shown={shown}
        />
      )}
    </section>
  );
}

function UnreadRules(props: {
  readonly pending: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  return props.pending ? (
    <MutedAgentSpinner />
  ) : (
    <TeamReadFailed message={READ_FAILED} onRetry={props.onRetry} />
  );
}

function EnvironmentNetworkRules(props: {
  readonly environmentId: string;
  readonly viewerId: string;
  readonly mayChange: boolean;
  readonly owner: string;
  readonly shown: boolean;
}): ReactNode {
  const { environmentId, viewerId, shown } = props;
  const query = useNetworkRulesQuery(environmentId, shown);
  const read = useBoundedRead({
    isPending: shown && query.isPending,
    isError: query.isError,
    refetch: query.refetch,
  });
  const current = query.data;
  const held = useNetworkRulesDraft({ viewerId, environmentId });
  const draft =
    held === null || current === undefined
      ? held
      : draftOverRead(held, current);
  // Kept as it is over this read, so that a later one is compared with it.
  useEffect(() => {
    if (draft !== held)
      keepNetworkRulesDraft({ viewerId, environmentId }, draft);
  }, [draft, held, viewerId, environmentId]);
  if (current === undefined) {
    return (
      <UnreadRules pending={read.pending || !shown} onRetry={read.retry} />
    );
  }
  return (
    <>
      {read.failed ? (
        <TeamReadFailed
          message="Couldn't read these rules again. They may have changed."
          onRetry={read.retry}
        />
      ) : null}
      {props.mayChange ? (
        <NetworkRulesForm
          environmentId={environmentId}
          current={current}
          draft={draft}
          owner={props.owner}
          onDraft={(next) =>
            keepNetworkRulesDraft({ viewerId, environmentId }, next)
          }
        />
      ) : (
        <>
          <SandboxEditorsLine
            environmentId={environmentId}
            what="these rules"
            testId="sandboxes-network-editors"
          />
          <NetworkRulesSummary rules={current.policy} owner={props.owner} />
        </>
      )}
    </>
  );
}

const OTHER_HOSTS_LABEL = "Hosts not on the list";
const ALLOWED_LABEL = "Allowed hosts";
const CARD =
  "divide-y divide-border/60 overflow-clip rounded-lg border border-border/60 bg-card/40";

function SecretHostsNote(props: { readonly owner: string }): ReactNode {
  return (
    <p className="text-ui-xs text-muted-foreground wrap-anywhere">
      A host that one of {props.owner} secrets uses can always be reached.
    </p>
  );
}

function NetworkRulesSummary(props: {
  readonly rules: NetworkRules;
  readonly owner: string;
}): ReactNode {
  const { mode, allow } = props.rules;
  return (
    <dl className={CARD} data-testid="sandboxes-network-summary">
      <div className="flex flex-col gap-1.5 px-4 py-3">
        <dt className="text-ui-sm font-medium">{OTHER_HOSTS_LABEL}</dt>
        <dd className="text-ui-sm">
          {MODES.find((entry) => entry.mode === mode)?.said}
        </dd>
        <dd>
          <SecretHostsNote owner={props.owner} />
        </dd>
      </div>
      <div className="flex flex-col gap-1.5 px-4 py-3">
        <dt className="text-ui-sm font-medium">{ALLOWED_LABEL}</dt>
        {allow.length === 0 ? (
          <dd className="text-ui-sm">None</dd>
        ) : (
          <dd className="font-mono text-ui-sm whitespace-pre-wrap wrap-anywhere">
            {allow.join("\n")}
          </dd>
        )}
      </div>
    </dl>
  );
}

/** What the form shows, given what was typed and the rules as last read. */
function formOf(draft: NetworkRulesDraft | null, current: NetworkRulesRead) {
  const typed =
    draft !== null &&
    // Typing that came to nothing gives way to rules changed meanwhile.
    (draft.base.policyRevision === current.policyRevision ||
      !sameNetworkRules(typedRulesOf(draft), draft.base.policy))
      ? draft
      : null;
  const fields: TypedNetworkRules = typed ?? {
    mode: current.policy.mode,
    text: current.policy.allow.join("\n"),
  };
  const rules = typedRulesOf(fields);
  const edited = !sameNetworkRules(rules, current.policy);
  return {
    fields,
    rules,
    edited,
    base: typed?.base ?? current,
    changedMeanwhile:
      edited &&
      typed !== null &&
      typed.base.policyRevision !== current.policyRevision,
  };
}

/** Why a save failed; `null` when nobody is left to tell. */
function failedSaveLine(error: Error): string | null {
  if (mayHaveLanded(error)) {
    return "Couldn't confirm that these rules were saved. Try again.";
  }
  if (error instanceof EnvironmentCloudError && error.kind === "forbidden") {
    return "You can no longer change these rules.";
  }
  return reportedSaveFailure(error, NETWORK_RULES_SAVE_FAILED)?.message ?? null;
}

type LastSave = Pick<
  UseMutationResult<NetworkRulesSaveAnswer, Error, NetworkRulesSave>,
  "data" | "error" | "isPending" | "variables"
>;

interface LandedLine {
  readonly text: string;
  readonly warning: boolean;
}

/** The revision the last save made, or may have made; `null` if it made none. */
function revisionMade(
  { data, error }: LastSave,
  current: NetworkRulesRead,
): number | null {
  if (data?.outcome === "saved") return data.read.policyRevision;
  return error !== null && mayHaveLanded(error) ? current.policyRevision : null;
}

/** What to say once the last save is over and `current` is on screen. */
function landedLine(
  save: LastSave,
  sent: NetworkRulesSave,
  current: NetworkRulesRead,
): LandedLine | null {
  // Also for a save whose answer was lost, once a read shows that it landed.
  if (sameNetworkRules(sent.rules, current.policy))
    return (revisionMade(save, current) ?? 0) > sent.seenRevision + 1
      ? {
          text: "Saved, but this replaced a change made just before yours.",
          warning: true,
        }
      : { text: "Saved", warning: false };
  return save.data?.outcome === "saved"
    ? {
        text: "Your rules were saved, then changed again. These are the newer rules.",
        warning: true,
      }
    : null;
}

/** What the last save left to say about `rules`, as they are on screen. */
function saveResult(
  save: LastSave,
  rules: NetworkRules,
  current: NetworkRulesRead,
): {
  readonly wrongLines: readonly string[];
  readonly landed: LandedLine | null;
  readonly failure: string | null;
} {
  const { data, error, isPending, variables } = save;
  const invalid = data?.outcome === "invalid" ? data.entries : [];
  // A line that was put right, or taken out, is no longer named.
  const wrongLines = invalid.filter((line) => rules.allow.includes(line));
  const nothing = { wrongLines, landed: null, failure: null };
  if (isPending || variables === undefined) return nothing;
  if (sameNetworkRules(rules, current.policy))
    return { ...nothing, landed: landedLine(save, variables, current) };
  if (!sameNetworkRules(variables.rules, rules)) return nothing;
  if (error !== null) return { ...nothing, failure: failedSaveLine(error) };
  return {
    ...nothing,
    failure:
      data?.outcome === "invalid" && wrongLines.length === 0
        ? "Couldn't save these rules: there are too many hosts, or one is too long."
        : null,
  };
}

function NetworkRulesForm(props: {
  readonly environmentId: string;
  readonly current: NetworkRulesRead;
  readonly draft: NetworkRulesDraft | null;
  readonly owner: string;
  readonly onDraft: (draft: NetworkRulesDraft | null) => void;
}): ReactNode {
  const { current, environmentId, onDraft, owner } = props;
  const save = useNetworkRulesSave(environmentId);
  const saving = useNetworkRulesSaving(environmentId);
  const [confirming, setConfirming] = useState<NetworkRulesSave | null>(null);
  const { fields, rules, edited, base, changedMeanwhile } = formOf(
    props.draft,
    current,
  );
  const { wrongLines, landed, failure } = saveResult(save, rules, current);
  const change = (next: TypedNetworkRules): void =>
    onDraft({ ...next, base, sent: props.draft?.sent ?? null });
  const send = (request: NetworkRulesSave): void => {
    setConfirming(null);
    onDraft({ ...fields, base, sent: request.rules });
    save.mutate(request);
  };
  return (
    <>
      <form
        noValidate
        data-testid="sandboxes-network-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!edited || saving) return;
          const request = { rules, seenRevision: current.policyRevision };
          if (rules.mode === "enforce" && rules.allow.length === 0)
            setConfirming(request);
          else send(request);
        }}
        className={CARD}
      >
        <OtherHostsField
          mode={fields.mode}
          owner={owner}
          disabled={saving}
          onChange={(mode) => change({ ...fields, mode })}
        />
        <AllowedHostsField
          text={fields.text}
          wrongLines={wrongLines}
          readOnly={saving}
          onChange={(text) => change({ ...fields, text })}
        />
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-ui-sm">
            <div role="status" className="min-w-0 wrap-anywhere">
              {changedMeanwhile ? (
                <p className="text-warning-foreground">
                  These rules changed while you were editing. Saving replaces
                  that change.
                </p>
              ) : null}
              {landed === null ? null : (
                <p
                  className={
                    landed.warning
                      ? "text-warning-foreground"
                      : "text-muted-foreground"
                  }
                >
                  {landed.text}
                </p>
              )}
            </div>
            {changedMeanwhile ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={saving}
                onClick={() => onDraft(null)}
              >
                Use the newer rules
              </Button>
            ) : null}
            {failure === null ? null : (
              <p role="alert" className="text-destructive wrap-anywhere">
                {failure}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {edited && !changedMeanwhile ? (
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => onDraft(null)}
              >
                Discard
              </Button>
            ) : null}
            <Button
              type="submit"
              disabled={!edited || saving}
              data-testid="sandboxes-network-save"
            >
              Save rules
              {saving ? (
                <AgentSpinningDots
                  className={undefined}
                  testId="sandboxes-network-saving"
                  variant={undefined}
                  tone="muted"
                />
              ) : null}
            </Button>
          </div>
        </div>
      </form>
      <ConfirmDestructiveDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title="Refuse connections to every host?"
        description={`The list is empty. Only hosts that ${owner} secrets use can then be reached, also from sandboxes that are already running.`}
        cascadeSummary={null}
        actionLabel="Refuse connections"
        isPending={false}
        blockedReason={null}
        onConfirm={() => {
          if (confirming !== null) send(confirming);
        }}
      />
    </>
  );
}

function OtherHostsField(props: {
  readonly mode: NetworkRules["mode"];
  readonly owner: string;
  readonly disabled: boolean;
  readonly onChange: (mode: NetworkRules["mode"]) => void;
}): ReactNode {
  const id = useId();
  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      <p id={id} className="text-ui-sm font-medium">
        {OTHER_HOSTS_LABEL}
      </p>
      <RadioGroup
        aria-labelledby={id}
        value={props.mode}
        disabled={props.disabled}
        onValueChange={(value) => {
          const picked = MODES.find((entry) => entry.mode === value);
          if (picked !== undefined) props.onChange(picked.mode);
        }}
      >
        {MODES.map(({ mode, label }) => (
          <div key={mode} className="flex items-center gap-2">
            <RadioGroupItem value={mode} id={`${id}-${mode}`} />
            <Label htmlFor={`${id}-${mode}`}>{label}</Label>
          </div>
        ))}
      </RadioGroup>
      <SecretHostsNote owner={props.owner} />
    </div>
  );
}

function AllowedHostsField(props: {
  readonly text: string;
  readonly wrongLines: readonly string[];
  readonly readOnly: boolean;
  readonly onChange: (text: string) => void;
}): ReactNode {
  const id = useId();
  const wrong = props.wrongLines.length > 0;
  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      <Label htmlFor={id}>{ALLOWED_LABEL}</Label>
      <Textarea
        id={id}
        font="mono"
        className="max-h-[50svh]"
        value={props.text}
        readOnly={props.readOnly}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-invalid={wrong}
        aria-describedby={wrong ? `${id}-wrong ${id}-help` : `${id}-help`}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {wrong ? (
        <p
          id={`${id}-wrong`}
          role="alert"
          className="text-ui-xs text-destructive wrap-anywhere"
        >
          Not a host or an address range: {props.wrongLines.join(", ")}
        </p>
      ) : null}
      <p
        id={`${id}-help`}
        className="text-ui-xs text-muted-foreground wrap-anywhere"
      >
        One per line: a host, *.example.com for a host and everything under it,
        or an address range. A range matches an address a sandbox connects to
        directly, never a name.
      </p>
    </div>
  );
}
