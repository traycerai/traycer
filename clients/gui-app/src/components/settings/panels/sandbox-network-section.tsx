import type { UseMutationResult } from "@tanstack/react-query";
import { useId, useState, type ReactNode } from "react";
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

const MODES: readonly {
  readonly mode: NetworkRules["mode"];
  readonly label: string;
  readonly said: string;
}[] = [
  { mode: "warn", label: "Allow connections", said: "Connections allowed" },
  { mode: "enforce", label: "Refuse connections", said: "Connections refused" },
];

const READ_FAILED = "Couldn't read these rules.";

/** What is typed, as it stands: a line being written keeps its spaces. */
interface TypedRules {
  readonly mode: NetworkRules["mode"];
  readonly text: string;
}

interface Draft extends TypedRules {
  /** The rules on screen when the person began to change them. */
  readonly base: NetworkRulesRead;
}

function rulesOf({ mode, text }: TypedRules): NetworkRules {
  return {
    mode,
    allow: text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
  };
}

function sameRules(a: NetworkRules, b: NetworkRules): boolean {
  return a.mode === b.mode && a.allow.join("\n") === b.allow.join("\n");
}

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
  readonly mayChange: boolean;
  readonly owner: string;
  readonly shown: boolean;
}): ReactNode {
  const { environmentId, shown } = props;
  const query = useNetworkRulesQuery(environmentId, shown);
  const read = useBoundedRead({
    isPending: shown && query.isPending,
    isError: query.isError,
    refetch: query.refetch,
  });
  // Above what may edit: a role that can't be read for a moment hides the
  // form, and what was typed comes back with it.
  const [draft, setDraft] = useState<Draft | null>(null);
  if (query.data === undefined) {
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
          current={query.data}
          draft={draft}
          owner={props.owner}
          onDraft={setDraft}
        />
      ) : (
        <>
          <SandboxEditorsLine
            environmentId={environmentId}
            what="these rules"
            testId="sandboxes-network-editors"
          />
          <NetworkRulesSummary rules={query.data.policy} owner={props.owner} />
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
function formOf(draft: Draft | null, current: NetworkRulesRead) {
  const typed =
    draft !== null &&
    // Typing that came to nothing gives way to rules changed meanwhile.
    (draft.base.policyRevision === current.policyRevision ||
      !sameRules(rulesOf(draft), draft.base.policy))
      ? draft
      : null;
  const fields: TypedRules = typed ?? {
    mode: current.policy.mode,
    text: current.policy.allow.join("\n"),
  };
  const rules = rulesOf(fields);
  const edited = !sameRules(rules, current.policy);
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

/** What the last save left to say about `rules`, as they are on screen. */
function saveResult(
  save: Pick<
    UseMutationResult<NetworkRulesSaveAnswer, Error, NetworkRulesSave>,
    "data" | "error" | "isPending" | "variables"
  >,
  rules: NetworkRules,
  edited: boolean,
): {
  readonly wrongLines: readonly string[];
  readonly saved: boolean;
  readonly failure: string | null;
} {
  const { data, error, isPending, variables } = save;
  const invalid = data?.outcome === "invalid" ? data.entries : [];
  // A line that was put right, or taken out, is no longer named.
  const wrongLines = invalid.filter((line) => rules.allow.includes(line));
  if (
    isPending ||
    variables === undefined ||
    !sameRules(variables.rules, rules)
  )
    return { wrongLines, saved: false, failure: null };
  // Also for a save whose answer was lost, once a read shows that it landed.
  if (!edited) return { wrongLines, saved: true, failure: null };
  if (error !== null)
    return { wrongLines, saved: false, failure: failedSaveLine(error) };
  return {
    wrongLines,
    saved: false,
    failure:
      data?.outcome === "invalid" && wrongLines.length === 0
        ? "Couldn't save these rules: there are too many hosts, or one is too long."
        : null,
  };
}

function NetworkRulesForm(props: {
  readonly environmentId: string;
  readonly current: NetworkRulesRead;
  readonly draft: Draft | null;
  readonly owner: string;
  readonly onDraft: (draft: Draft | null) => void;
}): ReactNode {
  const { current, onDraft, owner } = props;
  const save = useNetworkRulesSave();
  const [confirming, setConfirming] = useState<NetworkRulesSave | null>(null);
  const { fields, rules, edited, base, changedMeanwhile } = formOf(
    props.draft,
    current,
  );
  const saving = save.isPending;
  const { wrongLines, saved, failure } = saveResult(save, rules, edited);
  const change = (next: TypedRules): void => onDraft({ ...next, base });
  const send = (request: NetworkRulesSave): void => {
    setConfirming(null);
    save.mutate(request, {
      onSuccess: (answer) => {
        if (answer.outcome === "saved") onDraft(null);
      },
    });
  };
  return (
    <>
      <form
        noValidate
        data-testid="sandboxes-network-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!edited || saving) return;
          const request = {
            environmentId: props.environmentId,
            rules,
            seenRevision: current.policyRevision,
          };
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
              {saved ? <p className="text-muted-foreground">Saved</p> : null}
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
