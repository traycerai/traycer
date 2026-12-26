import {
  useId,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Check } from "lucide-react";
import {
  addServiceAsCustom,
  checkAddressAgain,
  chooseKey,
  chooseServer,
  chooseSignIn,
  canKeepSavedKey,
  fieldsOpen,
  keepSavedKey,
  pickSavedSecret,
  replaceSavedKey,
  serviceName,
  takeBoxAsCommand,
  takeBoxAsKey,
  typeKey,
  typeName,
  type CustomConnectorForm,
} from "@traycer/protocol/environment/custom-connector-form";
import {
  CUSTOM_CONNECTOR_WORDS as WORDS,
  SIGN_IN_WORDS,
  boxLines,
  canAddAsCustom,
  keyChoices,
  keysTitle,
  serverChoices,
  serversTitle,
  serviceReady,
  signInLine,
  signInStatus,
  type BoxAction,
  type LineTone,
} from "@traycer/protocol/environment/custom-connector-form-words";
import {
  customConnectorSignInSchema,
  type CustomConnectorSignIn,
} from "@traycer/protocol/environment/custom-connector-requests";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  RadioGroup,
  RadioGroupItem,
  RadioGroupTile,
} from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { ConnectorMarkImage } from "./connector-mark";
import { ConnectorHeaders } from "./custom-connector-headers";
import { ConnectorSecretInput } from "./custom-connector-secret-input";
import type { CustomConnectorFormWork } from "./use-custom-connector-form";

const TONES: Readonly<Record<LineTone, string>> = {
  muted: "text-muted-foreground",
  good: "text-success-foreground",
  warning: "text-warning-foreground",
  error: "text-destructive",
};

const BOX_ACTIONS: Readonly<
  Record<BoxAction, (form: CustomConnectorForm) => CustomConnectorForm>
> = {
  "use-as-key": takeBoxAsKey,
  "use-as-command": takeBoxAsCommand,
  "check-again": checkAddressAgain,
};

const SIGN_INS: readonly CustomConnectorSignIn[] = ["browser", "key", "none"];

interface FieldProps {
  readonly work: CustomConnectorFormWork;
  /** What the ids of this form's controls start with. */
  readonly id: string;
}

/** Everything between the title and the buttons. */
export function ConnectorFormFields(props: {
  readonly work: CustomConnectorFormWork;
}): ReactNode {
  const { work } = props;
  const { form } = work;
  const id = useId();
  if (form.mode.kind === "key-only")
    return (
      <Fields work={work}>
        <KeyField work={work} id={id} />
      </Fields>
    );
  const open = fieldsOpen(form);
  return (
    <>
      <AddressBox work={work} id={id} />
      <Fields work={work}>
        {form.servers.length > 0 ? <ServerChoice work={work} id={id} /> : null}
        {form.target?.kind === "service" ? (
          <ServiceBox
            catalogueId={form.target.catalogueId}
            onAddAsCustom={
              canAddAsCustom(form)
                ? () => work.change(addServiceAsCustom, null)
                : null
            }
          />
        ) : null}
        {open || form.target?.kind === "command" ? (
          <NameField work={work} id={id} />
        ) : null}
        {open ? <SignInField work={work} id={id} /> : null}
        {(open && form.signIn === "key") ||
        (form.target === null && form.keys.length > 0) ? (
          <KeyField work={work} id={id} />
        ) : null}
        {open ? <ConnectorHeaders work={work} id={id} /> : null}
      </Fields>
    </>
  );
}

/** The fields under the box, which take nothing while the form tries or saves. */
function Fields(props: {
  readonly work: CustomConnectorFormWork;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <fieldset
      disabled={props.work.busy !== null}
      className="flex min-w-0 flex-col gap-4.5 empty:hidden"
    >
      {props.children}
    </fieldset>
  );
}

/** What is wrong with a field, under it. */
function Problem(props: {
  readonly id: string;
  readonly text: string | undefined;
}): ReactNode {
  return props.text === undefined ? null : (
    <p id={props.id} className="text-[0.8125rem]/4.75 text-destructive">
      {props.text}
    </p>
  );
}

function AddressBox({ work, id }: FieldProps): ReactNode {
  const { form } = work;
  const invalid = form.errors.box !== undefined;
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (work.busy !== null) return;
    const box = event.currentTarget;
    const replacesAll =
      box.selectionStart === 0 && box.selectionEnd === box.value.length;
    if (work.pasteBox(event.clipboardData.getData("text"), replacesAll))
      event.preventDefault();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    work.submit(false);
  };
  return (
    <div className="flex min-w-0 flex-col gap-1.75">
      <Label htmlFor={`${id}box`} className="min-h-5">
        {WORDS.box}
      </Label>
      <Textarea
        id={`${id}box`}
        data-control="box"
        data-private=""
        rows={1}
        size="line"
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        placeholder={WORDS.boxHint}
        readOnly={work.busy !== null}
        value={form.box}
        aria-required
        aria-invalid={invalid ? true : undefined}
        aria-describedby={`${id}lines`}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        onChange={(event) => work.typeBox(event.currentTarget.value)}
      />
      <div
        id={`${id}lines`}
        role="status"
        className="flex min-w-0 flex-col gap-1.25 empty:hidden"
      >
        {boxLines(form).map((line) => {
          const { action } = line;
          return (
            <div
              key={line.text}
              className={cn(
                "flex min-w-0 items-center gap-1.25 text-[0.8125rem]/4.75 wrap-anywhere",
                TONES[line.tone],
              )}
            >
              {line.busy ? <MutedAgentSpinner /> : null}
              {line.tone === "good" ? (
                <Check aria-hidden className="size-3.75 shrink-0" />
              ) : null}
              <span className="min-w-0">{line.text}</span>
              {action === null ? null : (
                <Button
                  type="button"
                  variant="quiet-link"
                  size="field-link"
                  className="ml-auto"
                  onClick={() =>
                    work.change(
                      BOX_ACTIONS[action.kind],
                      action.kind === "check-again" ? null : "box",
                    )
                  }
                >
                  {action.label}
                </Button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function NameField({ work, id }: FieldProps): ReactNode {
  const { form } = work;
  const problem = form.errors.name;
  return (
    <div className="flex min-w-0 flex-col gap-1.75">
      <Label htmlFor={`${id}name`} className="min-h-5">
        {WORDS.name}
      </Label>
      <Input
        id={`${id}name`}
        data-control="name"
        autoComplete="off"
        value={form.name}
        aria-required
        aria-invalid={problem === undefined ? undefined : true}
        aria-describedby={problem === undefined ? undefined : `${id}nameError`}
        onChange={(event) => {
          const { value } = event.currentTarget;
          work.change((current) => typeName(current, value), null);
        }}
      />
      <Problem id={`${id}nameError`} text={problem} />
    </div>
  );
}

function SignInField({ work, id }: FieldProps): ReactNode {
  const { form } = work;
  const status = signInStatus(form);
  const problem = form.errors.signIn;
  const limit = signInLine(form, work.team);
  return (
    <div className="flex min-w-0 flex-col gap-1.75">
      <div className="flex min-h-6.5 min-w-0 flex-wrap items-center justify-between gap-x-2">
        <Label id={`${id}signIn`}>{WORDS.signIn}</Label>
        <span
          role="status"
          className={cn(
            "flex items-center gap-1.25 text-[0.8125rem]/4.75 empty:hidden",
            status === null ? null : TONES[status.tone],
          )}
        >
          {status?.tone === "good" ? (
            <Check aria-hidden className="size-3.75 shrink-0" />
          ) : null}
          {status?.text}
        </span>
      </div>
      <RadioGroup
        aria-labelledby={`${id}signIn`}
        aria-invalid={problem === undefined ? undefined : true}
        aria-describedby={
          problem === undefined ? undefined : `${id}signInError`
        }
        className="grid-cols-[minmax(max-content,1.15fr)_1fr_1fr]"
        value={form.signIn ?? ""}
        onValueChange={(value) => {
          const chosen = customConnectorSignInSchema.safeParse(value);
          if (chosen.success)
            work.change((current) => chooseSignIn(current, chosen.data), null);
        }}
      >
        {SIGN_INS.map((signIn, index) => (
          <RadioGroupTile
            key={signIn}
            value={signIn}
            data-control={index === 0 ? "signIn" : undefined}
          >
            {SIGN_IN_WORDS[signIn]}
          </RadioGroupTile>
        ))}
      </RadioGroup>
      <Problem id={`${id}signInError`} text={problem} />
      {limit === null ? null : (
        <p className="text-[0.8125rem]/4.75 text-warning-foreground">{limit}</p>
      )}
    </div>
  );
}

/** The link at the right of "API key", or null. */
function keyLink(work: CustomConnectorFormWork): {
  readonly label: string;
  readonly press: () => void;
} | null {
  const { form, secrets } = work;
  if (form.key.kind === "kept") return null;
  if (canKeepSavedKey(form))
    return {
      label: WORDS.keepSaved,
      press: () => work.change(keepSavedKey, "keyReplace"),
    };
  if (form.key.kind === "picked")
    return {
      label: WORDS.typeKey,
      press: () => work.change(replaceSavedKey, "key"),
    };
  return secrets.state === "read" && secrets.choices.length === 0
    ? null
    : {
        label: WORDS.useSavedSecret,
        press: () =>
          work.change((current) => pickSavedSecret(current, null), "secret"),
      };
}

function KeyField({ work, id }: FieldProps): ReactNode {
  const { form } = work;
  if (form.keys.length > 0) return <KeyChoice work={work} id={id} />;
  const link = keyLink(work);
  const problem = form.errors.key ?? form.errors.secret;
  const problemId = `${id}keyError`;
  return (
    <div className="flex min-w-0 flex-col gap-1.75">
      {form.key.kind === "kept" ? (
        <div className="flex h-8 min-w-0 items-center justify-between gap-2 rounded-md border border-input px-2.5 text-ui-sm">
          <span className="text-muted-foreground">{WORDS.saved}</span>
          <Button
            type="button"
            variant="quiet-link"
            size="field-link"
            data-control="keyReplace"
            onClick={() => work.change(replaceSavedKey, "key")}
          >
            {WORDS.replace}
          </Button>
        </div>
      ) : null}
      {form.key.kind === "picked" ? (
        <SecretPicker
          work={work}
          chosen={form.key.secretId}
          problemId={problem === undefined ? null : problemId}
        />
      ) : null}
      {form.key.kind === "typed" ? (
        <ConnectorSecretInput
          id={`${id}key`}
          label={undefined}
          eye={WORDS.showKey}
          control="key"
          variant="default"
          value={form.key.value}
          problemId={problem === undefined ? null : problemId}
          onChange={(value) =>
            work.change((current) => typeKey(current, value), null)
          }
        />
      ) : null}
      {/* After its field, so the key comes before the link by keyboard. */}
      <div className="order-first flex min-h-6.5 min-w-0 items-center justify-between gap-2">
        <Label htmlFor={form.key.kind === "typed" ? `${id}key` : undefined}>
          {WORDS.key}
        </Label>
        {link === null ? null : (
          <Button
            type="button"
            variant="quiet-link"
            size="field-link"
            onClick={link.press}
          >
            {link.label}
          </Button>
        )}
      </div>
      <Problem id={problemId} text={problem} />
    </div>
  );
}

function SecretPicker(props: {
  readonly work: CustomConnectorFormWork;
  readonly chosen: string | null;
  readonly problemId: string | null;
}): ReactNode {
  const { work, problemId } = props;
  const { choices, state, retry } = work.secrets;
  if (state === "failed")
    return (
      <div className="flex min-w-0 items-center justify-between gap-2 text-[0.8125rem]/4.75 text-destructive">
        <span>{WORDS.secretsFailed}</span>
        <Button
          type="button"
          variant="quiet-link"
          size="field-link"
          data-control="secret"
          onClick={retry}
        >
          {WORDS.tryAgain}
        </Button>
      </div>
    );
  return (
    <Select
      disabled={state === "reading"}
      value={props.chosen ?? ""}
      onValueChange={(secretId) =>
        work.change((current) => pickSavedSecret(current, secretId), null)
      }
    >
      <SelectTrigger
        aria-label={WORDS.savedSecret}
        aria-invalid={problemId === null ? undefined : true}
        aria-describedby={problemId ?? undefined}
        data-control="secret"
        className="w-full"
      >
        <SelectValue
          placeholder={
            state === "reading" ? WORDS.secretsLoading : WORDS.chooseSecret
          }
        />
      </SelectTrigger>
      <SelectContent>
        {choices.map((secret) => (
          <SelectItem key={secret.id} value={secret.id}>
            {secret.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** One of several things a paste held: what it is, and enough to tell it apart. */
function PasteChoice(props: {
  readonly id: string;
  readonly title: string;
  readonly label: string;
  readonly control: "keys" | undefined;
  /** `value`: its place in the paste. Two of a paste's entries can read the same. */
  readonly choices: readonly {
    readonly value: string;
    readonly name: string;
    readonly detail: string;
  }[];
  readonly chosen: number | null;
  readonly problem: string | undefined;
  readonly onChoose: (index: number) => void;
}): ReactNode {
  const { id, problem } = props;
  return (
    <div className="flex min-w-0 flex-col gap-1.75">
      <span className="text-ui-sm font-medium">{props.title}</span>
      <RadioGroup
        aria-label={props.label}
        aria-invalid={problem === undefined ? undefined : true}
        aria-describedby={problem === undefined ? undefined : `${id}Error`}
        value={props.chosen === null ? "" : String(props.chosen)}
        onValueChange={(value) => props.onChoose(Number(value))}
      >
        <div className="overflow-hidden rounded-md border border-input">
          {props.choices.map((choice) => (
            <label
              key={choice.value}
              htmlFor={`${id}${choice.value}`}
              className="flex min-w-0 cursor-pointer items-center gap-2.5 px-3 py-2.5 not-first:border-t"
            >
              <RadioGroupItem
                id={`${id}${choice.value}`}
                value={choice.value}
                data-control={choice.value === "0" ? props.control : undefined}
              />
              <span className="flex min-w-0 flex-col text-ui-sm wrap-anywhere">
                {choice.name}
                <span className="text-ui-xs text-muted-foreground">
                  {choice.detail}
                </span>
              </span>
            </label>
          ))}
        </div>
      </RadioGroup>
      <Problem id={`${id}Error`} text={problem} />
    </div>
  );
}

function ServerChoice({ work, id }: FieldProps): ReactNode {
  return (
    <PasteChoice
      id={`${id}server`}
      title={serversTitle(work.form)}
      label={WORDS.serverChoice}
      control={undefined}
      choices={serverChoices(work.form).map(({ name, address }, index) => ({
        value: String(index),
        name,
        detail: address,
      }))}
      chosen={work.form.serverIndex}
      problem={undefined}
      onChoose={(index) =>
        work.change((current) => chooseServer(current, index), null)
      }
    />
  );
}

function KeyChoice({ work, id }: FieldProps): ReactNode {
  return (
    <PasteChoice
      id={`${id}keys`}
      title={keysTitle(work.form)}
      label={WORDS.keyChoice}
      control="keys"
      choices={keyChoices(work.form).map(({ label, ending }, index) => ({
        value: String(index),
        name: label,
        detail: ending,
      }))}
      chosen={null}
      problem={work.form.errors.keys}
      onChoose={(index) =>
        work.change((current) => chooseKey(current, index), "key")
      }
    />
  );
}

/** The box named a service Traycer connects itself. */
function ServiceBox(props: {
  readonly catalogueId: string;
  readonly onAddAsCustom: (() => void) | null;
}): ReactNode {
  const { catalogueId, onAddAsCustom } = props;
  return (
    <div className="flex min-w-0 items-center gap-2.5 rounded-md border border-input px-3 py-2.5 text-ui-sm">
      <ConnectorMarkImage
        id={catalogueId}
        className="size-5.5 shrink-0"
        fallback={
          <span aria-hidden className="font-semibold text-muted-foreground">
            {serviceName(catalogueId).slice(0, 1)}
          </span>
        }
      />
      <span className="min-w-0">{serviceReady(catalogueId)}</span>
      {onAddAsCustom === null ? null : (
        <Button
          type="button"
          variant="quiet-link"
          size="field-link"
          className="ml-auto"
          onClick={onAddAsCustom}
        >
          {WORDS.addAsCustom}
        </Button>
      )}
    </div>
  );
}
