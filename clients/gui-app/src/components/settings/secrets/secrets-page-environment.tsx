import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Plus } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { SandboxSecretDelivery } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import { SecretEnvironmentRow } from "@/components/settings/secrets/secret-environment-row";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { useHideSecretsHeaderDetails } from "@/components/settings/secrets/secrets-header-details-visibility";
import {
  SecretInlineEditor,
  type ExistingSecretLookupEntry,
  type SecretEditorProblem,
  type SecretInlineEditorMode,
} from "@/components/settings/secrets/secret-inline-editor";
import {
  SecretsListFrame,
  SecretsListRow,
} from "@/components/settings/secrets/secrets-list-layout";
import { SecretsRemovedRows } from "@/components/settings/secrets/secrets-removed-rows";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  useEnvironmentSecretValueCreateMutation,
  type SecretAccessFields,
  type SecretValueCreateOutcome,
} from "@/hooks/environment/team/use-environment-secret-access";
import { useInlineSecretReplace } from "@/components/settings/secrets/use-inline-secret-replace";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import type { HostRpcRegistry } from "@/lib/host";
import { SECRET_DUPLICATE_NAME_MESSAGE } from "@/lib/sandboxes/secret-value-editor-model";
import {
  SECRETS_INLINE_ADD_LABEL,
  SECRETS_READ_ONLY_LABEL,
  secretCreateUnconfirmedMessage,
  secretNameTakenByRowMessage,
  secretNameTakenMessage,
} from "@/lib/sandboxes/secrets-page-copy";

type SecretsList = ResponseOfMethod<
  HostRpcRegistry,
  "environment.secrets.list"
>;

const SUBMITTED_VALUE_GONE = "The value was cleared before it was sent.";

/** `prior` itself when membership is unchanged, so an unchanged set renders nothing. */
function withMember(
  prior: ReadonlySet<string>,
  id: string,
  present: boolean,
): ReadonlySet<string> {
  if (prior.has(id) === present) return prior;
  const next = new Set(prior);
  if (present) next.add(id);
  else next.delete(id);
  return next;
}

/**
 * The environment key Add offers to replace: a taken name's, until the person
 * chooses Replace, then the one it replaces.
 */
interface ReplaceOffer {
  readonly entry: ExistingSecretLookupEntry;
  readonly chosen: boolean;
}

/** A name another key holds, worded from the rows drawn when it is shown. */
type AddProblem =
  | SecretEditorProblem
  | { readonly kind: "taken"; readonly name: string };

/**
 * Only a taken environment key is offered for Replace here, pinned to the
 * version the answer named. A fixed key is changed from its own row; any
 * other taken name is not identified.
 */
function createProblem(
  outcome: Exclude<SecretValueCreateOutcome, { readonly kind: "created" }>,
  name: string,
): AddProblem | ExistingSecretLookupEntry {
  if (outcome.kind === "refused") {
    return { kind: "validation", field: null, message: outcome.message };
  }
  if (outcome.environmentKey !== null) {
    return {
      secretId: outcome.environmentKey.secretId,
      name,
      currentVersionId: outcome.environmentKey.versionId,
    };
  }
  return { kind: "taken", name };
}

/** "Use its row" only while that row is drawn. */
function editorProblem(
  problem: AddProblem | null,
  secrets: SecretsList["secrets"],
): SecretEditorProblem | null {
  if (problem?.kind !== "taken") return problem;
  const { name } = problem;
  return {
    kind: "validation",
    field: "name",
    message: secrets.some((secret) => secret.name === name)
      ? secretNameTakenByRowMessage(name)
      : secretNameTakenMessage(name),
  };
}

/**
 * What Add's form shows for an offer: Replace once it is chosen, else adding
 * with the taken name's prompt, or whatever other problem the page holds.
 */
function addEditorFace(
  offer: ReplaceOffer | null,
  pinnedVersionId: string | null,
  problem: SecretEditorProblem | null,
): {
  readonly mode: SecretInlineEditorMode;
  readonly problem: SecretEditorProblem | null;
} {
  if (offer === null) return { mode: { kind: "add" }, problem };
  if (!offer.chosen) {
    return {
      mode: { kind: "add" },
      problem: {
        kind: "duplicate",
        message: SECRET_DUPLICATE_NAME_MESSAGE,
        existing: offer.entry,
      },
    };
  }
  return {
    mode: {
      kind: "replace",
      secretId: offer.entry.secretId,
      secretName: offer.entry.name,
      expectedVersionId: pinnedVersionId,
    },
    problem,
  };
}

function AddSecretButton({
  ref,
  ...props
}: {
  readonly onClick: () => void;
  readonly ref: RefObject<HTMLButtonElement | null>;
}): ReactNode {
  return (
    <Button
      ref={ref}
      type="button"
      size="sm"
      variant="default"
      className="self-start"
      onClick={props.onClick}
      data-testid="secrets-add"
    >
      <Plus className="size-3.5" aria-hidden />
      {SECRETS_INLINE_ADD_LABEL}
    </Button>
  );
}

/** An answered list with nothing in it, for a viewer who cannot add. */
function NoSecretsLine(): ReactNode {
  return (
    <p className="text-ui-sm text-muted-foreground" data-testid="secrets-none">
      No secrets.
    </p>
  );
}

/** Where Add secret sits, for a viewer who cannot change the list. */
function ReadOnlyMark(): ReactNode {
  return (
    <Badge variant="outline" data-testid="secrets-read-only">
      {SECRETS_READ_ONLY_LABEL}
    </Badge>
  );
}

/**
 * Settings › Secrets where the environment takes keys by name and value:
 * every current and future sandbox in it can use each one. One bordered list
 * holds Add secret as its first row while it is open, every key, and the
 * removed keys as its last row. Rows and removals come from the page's
 * released list read, whose failure the page draws above this form; each
 * row's mode and limits come from the `include=access` read. A key it does
 * not cover yet is neutral. A viewer who cannot change the list reads the
 * same rows with no menu and no Add.
 *
 * A saved key has no row of its own: Add closes on the accepted answer and
 * the key appears when the list's next answer names it.
 */
export function EnvironmentSecretsPage(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostName: (hostId: string) => string;
  readonly configurationName: string;
  readonly readOnly: boolean;
  readonly secrets: SecretsList["secrets"] | null;
  readonly removing: SecretsList["removed"];
  readonly accessById: ReadonlyMap<string, SecretAccessFields> | null;
  readonly accessStale: boolean;
  readonly onRefreshAccess: () => void;
  readonly onHeaderActionChange: (action: ReactNode) => void;
}): ReactNode {
  const secrets = props.secrets ?? [];
  const listed = props.secrets !== null;
  const emptyList =
    listed && secrets.length === 0 && props.removing.length === 0;
  // An empty list opens Add. The form then stays until Cancel or a save, so a
  // list refresh never takes a draft or a conflict away.
  const [inlineAdding, setInlineAdding] = useState(emptyList);
  const [listWasEmpty, setListWasEmpty] = useState(emptyList);
  if (listWasEmpty !== emptyList) {
    setListWasEmpty(emptyList);
    if (emptyList) setInlineAdding(true);
  }
  const [offer, setOffer] = useState<ReplaceOffer | null>(null);
  const [addProblem, setAddProblem] = useState<AddProblem | null>(null);
  const [failedDeliveries, setFailedDeliveries] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [rowPanelsOpen, setRowPanelsOpen] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // Replaces accepted from Add, by key: that key's row reports them.
  const [addReplacements, setAddReplacements] = useState<
    ReadonlyMap<string, number>
  >(() => new Map());
  const mayWriteNow = useLiveFlag(!props.readOnly);
  const write = useWriteSlot<"create" | "replace">();
  const addSecret = useRef<HTMLButtonElement | null>(null);

  const submittedValue = useSubmittedSecretInput<string>(SUBMITTED_VALUE_GONE);
  const valueCreate = useEnvironmentSecretValueCreateMutation(
    props.client,
    submittedValue.read,
  );
  const inlineReplace = useInlineSecretReplace(props.client);
  useHideSecretsHeaderDetails();

  const adding = inlineAdding && !props.readOnly;
  const showHeaderAdd = [
    listed,
    !props.readOnly,
    !inlineAdding,
    rowPanelsOpen.size === 0,
  ].every(Boolean);
  const face = addEditorFace(
    offer,
    inlineReplace.pinnedVersionId,
    editorProblem(addProblem, secrets) ?? inlineReplace.problem,
  );
  // Only a live key known to be an environment key can be replaced from Add.
  const existingSecrets = secrets.flatMap(
    (secret): ExistingSecretLookupEntry[] =>
      props.accessById?.get(secret.secretId)?.accessMode === "environment" &&
      !secret.revoked
        ? [
            {
              secretId: secret.secretId,
              name: secret.name,
              currentVersionId: secret.currentVersionId,
            },
          ]
        : [],
  );

  const recordDelivery = useCallback(
    (secretId: string, delivery: SandboxSecretDelivery): void => {
      setFailedDeliveries((prior) =>
        withMember(prior, secretId, delivery.failed > 0),
      );
    },
    [],
  );
  const clearDeliveryFailed = useCallback((secretId: string): void => {
    setFailedDeliveries((prior) => withMember(prior, secretId, false));
  }, []);
  const onRowPanelOpenChange = useCallback(
    (secretId: string, open: boolean): void => {
      setRowPanelsOpen((prior) => withMember(prior, secretId, open));
    },
    [],
  );

  const { clearProblem: clearReplaceProblem } = inlineReplace;
  const openInlineAdd = useCallback((): void => {
    setAddProblem(null);
    clearReplaceProblem();
    setOffer(null);
    setInlineAdding(true);
  }, [clearReplaceProblem]);

  const closeInlineAdd = (): void => {
    setInlineAdding(false);
    setOffer(null);
    setAddProblem(null);
    clearReplaceProblem();
  };

  // Drawn in the commit that hides a row's panel, so focus the list hands to
  // "Add secret" finds it there.
  const { onHeaderActionChange, readOnly } = props;
  useLayoutEffect(() => {
    if (readOnly) onHeaderActionChange(<ReadOnlyMark />);
    else
      onHeaderActionChange(
        showHeaderAdd ? (
          <AddSecretButton onClick={openInlineAdd} ref={addSecret} />
        ) : null,
      );
    return () => onHeaderActionChange(null);
  }, [onHeaderActionChange, openInlineAdd, showHeaderAdd, readOnly]);

  const createValue = async (input: {
    readonly name: string;
    readonly value: string;
    readonly destinationPatterns: readonly string[];
  }): Promise<void> => {
    const release = mayWriteNow() ? write.take("create") : null;
    if (release === null) return;
    submittedValue.set(input.value);
    let outcome: SecretValueCreateOutcome;
    try {
      outcome = await valueCreate.mutateAsync({
        name: input.name,
        destinationPatterns: input.destinationPatterns,
      });
    } catch {
      // The create may have landed. A retry then answers that the name is
      // taken, and the form offers Replace instead of saving a second copy.
      setAddProblem({
        kind: "validation",
        field: null,
        message: secretCreateUnconfirmedMessage(input.name),
      });
      release();
      return;
    } finally {
      submittedValue.clear();
    }
    release();
    if (outcome.kind === "created") {
      recordDelivery(outcome.secretId, outcome.delivery);
      closeInlineAdd();
      return;
    }
    const problem = createProblem(outcome, input.name);
    if ("secretId" in problem) setOffer({ entry: problem, chosen: false });
    else setAddProblem(problem);
  };

  if (!adding && secrets.length + props.removing.length === 0) {
    return listed && props.readOnly ? <NoSecretsLine /> : null;
  }
  return (
    <SecretsListFrame
      label="Saved secrets"
      testId="secrets-list"
      addSecret={addSecret}
    >
      {adding ? (
        <SecretsListRow
          tinted={false}
          className={undefined}
          attributes={{
            "data-testid": "secrets-inline-add",
            "data-row-panel": "",
          }}
        >
          <SecretInlineEditor
            mode={face.mode}
            existingSecrets={existingSecrets}
            isPending={write.holder !== null}
            externalProblem={face.problem}
            onClearExternalProblem={() => {
              setAddProblem(null);
              setOffer((prior) => (prior?.chosen === true ? prior : null));
              clearReplaceProblem();
            }}
            onCreateValue={(input) => void createValue(input)}
            onReplaceValue={(input) => {
              const release = mayWriteNow() ? write.take("replace") : null;
              if (release === null) return;
              void inlineReplace
                .replace(input, () => {
                  setAddReplacements((prior) =>
                    new Map(prior).set(
                      input.secretId,
                      (prior.get(input.secretId) ?? 0) + 1,
                    ),
                  );
                  closeInlineAdd();
                })
                .finally(release);
            }}
            onSwitchToReplace={(entry) => {
              setAddProblem(null);
              setOffer({ entry, chosen: true });
              inlineReplace.pin(entry.currentVersionId);
            }}
            onCancel={closeInlineAdd}
            pageEmptyList={emptyList}
          />
        </SecretsListRow>
      ) : null}
      {secrets.map((secret) => (
        <SecretEnvironmentRow
          key={secret.secretId}
          secret={secret}
          access={props.accessById?.get(secret.secretId) ?? null}
          accessStale={props.accessStale}
          onRefreshAccess={props.onRefreshAccess}
          readOnly={props.readOnly}
          client={props.client}
          configurationName={props.configurationName}
          deliveryFailed={failedDeliveries.has(secret.secretId)}
          onDelivery={recordDelivery}
          onDeliverySuperseded={clearDeliveryFailed}
          replacedFromAdd={addReplacements.get(secret.secretId) ?? 0}
          onRowPanelOpenChange={onRowPanelOpenChange}
        />
      ))}
      <SecretsRemovedRows
        removing={props.removing}
        client={props.client}
        hostName={props.hostName}
        readOnly={props.readOnly}
      />
    </SecretsListFrame>
  );
}
