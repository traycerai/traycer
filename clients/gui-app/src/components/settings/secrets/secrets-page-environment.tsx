import { isManagedGithubSecret } from "@/components/settings/secrets/listed-secrets";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Plus } from "lucide-react";
import type { SecretsList } from "@traycer-clients/shared/environment/configuration-secrets";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { SandboxSecretDelivery } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import {
  SecretEnvironmentRow,
  type SecretRowSelection,
} from "@/components/settings/secrets/secret-environment-row";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { useHideSecretsHeaderDetails } from "@/components/settings/secrets/secrets-header-details-visibility";
import {
  SecretInlineEditor,
  type ExistingSecretLookupEntry,
  type SecretCreateSubmission,
  type SecretEditorProblem,
  type SecretInlineEditorMode,
} from "@/components/settings/secrets/secret-inline-editor";
import {
  SecretsListFrame,
  SecretsListRow,
} from "@/components/settings/secrets/secrets-list-layout";
import { SecretsRemovedRows } from "@/components/settings/secrets/secrets-removed-rows";
import { SecretsSelectionActions } from "@/components/settings/secrets/secrets-selection-controls";
import {
  useSecretsSelection,
  type SecretsSelection,
} from "@/components/settings/secrets/use-secrets-selection";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SelectAllToggle } from "@/components/ui/select-all-toggle";
import {
  useEnvironmentSecretValueCreateMutation,
  type SecretAccessFields,
  type SecretValueCreateOutcome,
} from "@/hooks/environment/team/use-environment-secret-access";
import {
  useInlineSecretReplace,
  type InlineReplaceAnswer,
} from "@/components/settings/secrets/use-inline-secret-replace";
import { ignoreHeldEnter } from "@/components/settings/secrets/use-secret-value-draft";
import { useSecretsEnvironment } from "@/hooks/environment/use-environment-secrets-calls";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { failedWriteLine } from "@/lib/environment/environment-cloud-calls";
import type { HostRpcRegistry } from "@/lib/host";
import { SECRET_DUPLICATE_NAME_MESSAGE } from "@/lib/sandboxes/secret-value-editor-model";
import {
  SECRETS_INLINE_ADD_LABEL,
  SECRETS_READ_ONLY_LABEL,
  SECRETS_SELECT_ALL_NAME,
  secretCreateUnconfirmedMessage,
  secretNameTakenByRowMessage,
  secretNameTakenMessage,
} from "@/lib/sandboxes/secrets-page-copy";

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

/** A name another key holds, worded from the rows drawn when it is shown. */
type AddProblem =
  | SecretEditorProblem
  | { readonly kind: "taken"; readonly name: string };

/**
 * Add's one current result: a problem, an environment key the latest answer
 * offers to replace, or that key's Replace once chosen, with its own answer.
 * The key's version is the one Replace compares against.
 */
type AddResult =
  | { readonly kind: "problem"; readonly problem: AddProblem }
  | { readonly kind: "offer"; readonly entry: ExistingSecretLookupEntry }
  | {
      readonly kind: "replace";
      readonly entry: ExistingSecretLookupEntry;
      readonly problem: string | null;
      /** The entry's version is the one a stale answer named. */
      readonly anyway: boolean;
    };

/**
 * Only a taken environment key is offered for Replace here, pinned to the
 * version the answer named. A fixed key is changed from its own row; any
 * other taken name is not identified.
 */
function createResult(
  outcome: Exclude<SecretValueCreateOutcome, { readonly kind: "created" }>,
  name: string,
): AddResult {
  if (outcome.kind === "refused") {
    return {
      kind: "problem",
      problem: { kind: "validation", field: null, message: outcome.message },
    };
  }
  if (outcome.environmentKey === null) {
    return { kind: "problem", problem: { kind: "taken", name } };
  }
  return {
    kind: "offer",
    entry: {
      secretId: outcome.environmentKey.secretId,
      name,
      currentVersionId: outcome.environmentKey.versionId,
    },
  };
}

/** The form Add shows for its result; a taken name is worded by whether its row is drawn. */
function addEditorFace(
  result: AddResult | null,
  secrets: SecretsList["secrets"],
): {
  readonly mode: SecretInlineEditorMode;
  readonly problem: SecretEditorProblem | null;
} {
  const adding = { kind: "add" } as const;
  if (result === null) return { mode: adding, problem: null };
  // A list refresh can identify a managed key after Add already offered Replace.
  if (
    result.kind !== "problem" &&
    secrets.some(
      (secret) =>
        isManagedGithubSecret(secret) &&
        (secret.secretId === result.entry.secretId ||
          secret.name === result.entry.name),
    )
  ) {
    return {
      mode: adding,
      problem: {
        kind: "validation",
        field: "name",
        message: secretNameTakenMessage(result.entry.name),
      },
    };
  }
  switch (result.kind) {
    case "offer":
      return {
        mode: adding,
        problem: {
          kind: "duplicate",
          message: SECRET_DUPLICATE_NAME_MESSAGE,
          existing: result.entry,
        },
      };
    case "replace":
      return {
        mode: {
          kind: "replace",
          secretId: result.entry.secretId,
          secretName: result.entry.name,
          expectedVersionId: result.entry.currentVersionId,
          anyway: result.anyway,
        },
        problem:
          result.problem === null
            ? null
            : { kind: "validation", field: null, message: result.problem },
      };
    case "problem": {
      const { problem } = result;
      if (problem.kind !== "taken") return { mode: adding, problem };
      return {
        mode: adding,
        problem: {
          kind: "validation",
          field: "name",
          message: secrets.some(
            (secret) =>
              secret.name === problem.name && !isManagedGithubSecret(secret),
          )
            ? secretNameTakenByRowMessage(problem.name)
            : secretNameTakenMessage(problem.name),
        },
      };
    }
  }
}

/**
 * A refused Replace from Add keeps its draft and its target. A stale answer
 * names the value now current; Save targets it only as "Replace anyway", so
 * the person chooses it again before anything is sent.
 */
function refusedReplace(
  prior: AddResult | null,
  answer: Extract<InlineReplaceAnswer, { readonly kind: "refused" }>,
): AddResult | null {
  if (prior?.kind !== "replace") return prior;
  const newer = answer.stale?.currentVersionId ?? null;
  return {
    kind: "replace",
    entry:
      newer === null
        ? prior.entry
        : { ...prior.entry, currentVersionId: newer },
    problem: answer.message,
    anyway: newer !== null || prior.anyway,
  };
}

/** A row's part in the selection; `replacing` is the write Add has in flight. */
function rowSelection(
  selection: SecretsSelection,
  secretId: string,
  replacing: AddResult | null,
): SecretRowSelection | null {
  if (!selection.offered) return null;
  return {
    selected: selection.selected.has(secretId),
    line: selection.selected.get(secretId) ?? null,
    replacing:
      replacing?.kind === "replace" && replacing.entry.secretId === secretId,
    onToggle: selection.toggle,
    onDismissLine: selection.dismissLine,
    onRemovableChange: selection.onRemovableChange,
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
      onKeyDown={ignoreHeldEnter}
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
 * the key appears when the list's next answer names it. Add takes focus only
 * when the person opened it, never when an emptied list did.
 *
 * Where the server removes several secrets at once, each row starts with a
 * box, the header selects every row that can be removed, and a bar over the
 * selected secrets removes them under one confirmation.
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
  /** How many secrets one request may remove; null to offer no selection. */
  readonly bulkRemoveMax: number | null;
  readonly onHeaderActionChange: (action: ReactNode) => void;
  /** Holds what this page puts in the header. */
  readonly header: RefObject<HTMLDivElement | null>;
  /** "Add secret" in the header, where the page's focus goes last. */
  readonly addSecret: RefObject<HTMLButtonElement | null>;
  /** Moves focus off a bar that went while the confirmation held it. */
  readonly onSelectionGone: () => void;
}): ReactNode {
  const secrets = props.secrets ?? [];
  const listed = props.secrets !== null;
  const emptyList =
    listed && secrets.length === 0 && props.removing.length === 0;
  // An empty list opens Add. The form then stays until Cancel or a save, so a
  // list refresh never takes a draft or a conflict away.
  const [inlineAdding, setInlineAdding] = useState<"pressed" | "empty" | null>(
    emptyList ? "empty" : null,
  );
  const [listWasEmpty, setListWasEmpty] = useState(emptyList);
  if (listWasEmpty !== emptyList) {
    setListWasEmpty(emptyList);
    setInlineAdding((prior) => (emptyList && prior === null ? "empty" : prior));
  }
  const [result, setResult] = useState<AddResult | null>(null);
  // Losing edit rights unmounts Add, and the person's opening and its answer
  // go with it: rights that come back reopen nothing and move no focus.
  if (props.readOnly) {
    if (inlineAdding === "pressed") setInlineAdding(null);
    if (result !== null) setResult(null);
  }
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
  // Add's life: it ends when edit rights are lost. An answer changes the form
  // only within the life that sent its write; its delivery and the list's
  // refresh never depend on it.
  const addLife = useRef(0);
  useLayoutEffect(() => {
    if (props.readOnly) return;
    return () => {
      addLife.current += 1;
    };
  }, [props.readOnly]);

  const submittedValue = useSubmittedSecretInput<string>(SUBMITTED_VALUE_GONE);
  const { environmentId } = useSecretsEnvironment(
    usePoolTierHostClient(props.client),
  );
  const valueCreate = useEnvironmentSecretValueCreateMutation(
    environmentId,
    submittedValue.read,
  );
  const replace = useInlineSecretReplace(environmentId);
  const selection = useSecretsSelection({
    client: props.client,
    secrets: props.secrets,
    mayEdit: !props.readOnly,
    max: props.bulkRemoveMax,
  });
  useHideSecretsHeaderDetails();

  const adding = inlineAdding !== null && !props.readOnly;
  const showHeaderAdd = [
    listed,
    !props.readOnly,
    inlineAdding === null,
    rowPanelsOpen.size === 0,
  ].every(Boolean);
  const face = addEditorFace(result, secrets);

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
  const { offered: selects, toggleAll, dismissLine } = selection;
  const { selectableCount, selectedCount } = selection;
  // A panel is the person's next step on that key: why it was left is read.
  const onRowPanelOpenChange = useCallback(
    (secretId: string, open: boolean): void => {
      setRowPanelsOpen((prior) => withMember(prior, secretId, open));
      if (open) dismissLine(secretId);
    },
    [dismissLine],
  );

  const openInlineAdd = useCallback((): void => {
    setResult(null);
    setInlineAdding("pressed");
  }, []);

  const closeInlineAdd = (): void => {
    setInlineAdding(null);
    setResult(null);
  };

  // Drawn in the commit that hides a row's panel, so focus the list hands to
  // "Add secret" finds it there.
  const { onHeaderActionChange, readOnly, header, addSecret } = props;
  useLayoutEffect(() => {
    if (readOnly) onHeaderActionChange(<ReadOnlyMark />);
    else
      onHeaderActionChange(
        <div ref={header} className="flex items-center gap-2">
          {selects ? (
            <div data-selection-controls="">
              <SelectAllToggle
                accessibleLabel={SECRETS_SELECT_ALL_NAME}
                selectableCount={selectableCount}
                selectedCount={selectedCount}
                disabled={false}
                testId="secrets-select-all"
                onKeyDown={ignoreHeldEnter}
                onToggle={toggleAll}
              />
            </div>
          ) : null}
          {showHeaderAdd ? (
            <AddSecretButton onClick={openInlineAdd} ref={addSecret} />
          ) : null}
        </div>,
      );
    return () => onHeaderActionChange(null);
  }, [
    onHeaderActionChange,
    openInlineAdd,
    showHeaderAdd,
    readOnly,
    header,
    addSecret,
    selects,
    selectableCount,
    selectedCount,
    toggleAll,
  ]);

  const createValue = async (input: SecretCreateSubmission): Promise<void> => {
    const release = mayWriteNow() ? write.take("create") : null;
    if (release === null) return;
    // The next answer is the form's only result.
    setResult(null);
    const life = addLife.current;
    submittedValue.set(input.value);
    let outcome: SecretValueCreateOutcome;
    try {
      outcome = await valueCreate.mutateAsync({
        name: input.name,
        valueId: input.valueId,
        destinationPatterns: input.destinationPatterns,
      });
    } catch (error) {
      // A create that may still have landed: the list didn't name the key, or
      // couldn't be read. A retry then answers that the name is taken, and
      // the form offers Replace instead of saving a second copy.
      if (addLife.current === life) {
        setResult({
          kind: "problem",
          problem: {
            kind: "validation",
            field: null,
            message: failedWriteLine(
              error,
              secretCreateUnconfirmedMessage(input.name),
              "Couldn't save this secret.",
            ),
          },
        });
      }
      release();
      return;
    } finally {
      submittedValue.clear();
    }
    release();
    if (outcome.kind === "created" && outcome.delivery !== null)
      recordDelivery(outcome.secretId, outcome.delivery);
    if (addLife.current !== life) return;
    if (outcome.kind === "created") closeInlineAdd();
    else setResult(createResult(outcome, input.name));
  };

  if (!adding && secrets.length + props.removing.length === 0) {
    return listed && props.readOnly ? <NoSecretsLine /> : null;
  }
  return (
    <>
      <SecretsListFrame
        label="Saved secrets"
        testId="secrets-list"
        selectable={selects}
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
              isPending={write.holder !== null}
              focusOnOpen={inlineAdding === "pressed"}
              externalProblem={face.problem}
              onClearExternalProblem={() => {
                setResult((prior) =>
                  prior?.kind === "replace"
                    ? { ...prior, problem: null }
                    : null,
                );
              }}
              onCreateValue={(input) => void createValue(input)}
              onReplaceValue={(input) => {
                const release = mayWriteNow() ? write.take("replace") : null;
                if (release === null) return;
                const life = addLife.current;
                void replace(input)
                  .then((answer) => {
                    if (answer.kind === "accepted") {
                      setAddReplacements((prior) =>
                        new Map(prior).set(
                          input.secretId,
                          (prior.get(input.secretId) ?? 0) + 1,
                        ),
                      );
                      dismissLine(input.secretId);
                    }
                    if (addLife.current !== life) return;
                    if (answer.kind === "accepted") closeInlineAdd();
                    else setResult((prior) => refusedReplace(prior, answer));
                  })
                  .finally(release);
              }}
              onSwitchToReplace={(entry) => {
                setResult({
                  kind: "replace",
                  entry,
                  problem: null,
                  anyway: false,
                });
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
            selection={rowSelection(
              selection,
              secret.secretId,
              write.holder === "replace" ? result : null,
            )}
            removing={selection.removing.has(secret.secretId)}
          />
        ))}
        <SecretsRemovedRows
          removing={props.removing}
          client={props.client}
          hostName={props.hostName}
          readOnly={props.readOnly}
        />
      </SecretsListFrame>
      <SecretsSelectionActions
        selection={selection}
        configurationName={props.configurationName}
        onSelectionGone={props.onSelectionGone}
      />
    </>
  );
}
