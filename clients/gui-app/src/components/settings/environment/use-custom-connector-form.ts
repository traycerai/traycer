import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  BOX_SETTLE_MS,
  addressChecked,
  addressToCheck,
  commandNotStarted,
  connectorChanged,
  firstProblem,
  openNextServer,
  pasteIntoBox,
  saveRefused,
  savedSecretsFor,
  settleBox,
  signInNotFinished,
  submitCustomConnector,
  trialAnswered,
  typeInBox,
  type CustomConnectorField,
  type CustomConnectorForm,
} from "@traycer/protocol/environment/custom-connector-form";
import {
  createCredential,
  customConnectorDefinition,
  customConnectorOutcome,
  lastTrial,
  patchAddedCredential,
  patchCredential,
  trialBody,
  type CustomConnectorOutcome,
  type CustomConnectorTrial,
} from "@traycer/protocol/environment/custom-connector-form-body";
import {
  busyLabel,
  signInBlocked,
  submitOpensBrowser,
} from "@traycer/protocol/environment/custom-connector-form-words";
import {
  connectorAddress,
  connectorFailureLine,
  type ConnectorFailure,
} from "@traycer/protocol/environment/connector-list";
import {
  connectorKey,
  type CustomConnectorCheckAnswer,
  type CustomConnectorCheckBody,
} from "@traycer/protocol/environment/custom-connector-requests";
import type { McpServerEnableOutcome } from "@traycer-clients/shared/environment/configuration-custom-connectors";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import {
  useCustomConnectorCheck,
  useCustomConnectorSave,
  type CustomConnectorSaveAnswer,
  type CustomConnectorSubmission,
} from "@/hooks/environment/team/use-custom-connector";
import {
  useConfigurationMcpServersQuery,
  useConnectorSecrets,
  type GuardedConnectorFence,
} from "@/hooks/environment/team/use-mcp-servers";
import {
  useCloudSavePress,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { useWriteSlot } from "@/hooks/use-write-slot";
import {
  useCanEditConfigurationNow,
  useConfigurationIsPersonal,
  useConfigurationSource,
  useLiveFlag,
} from "./configuration-source";
import type { ReturnView } from "./connector-return-broker";
import { availableConnectorName } from "./connector-list-model";
import { useKnownConfigurationName } from "./mcp-servers-model";
import { startsCommand, useCommandTrial } from "./use-command-trial";
import { useConnectorReturn } from "./use-connector-return";

export type ConnectorFormTarget =
  | {
      readonly kind: "custom";
      readonly serverId: string;
      readonly updatedAt: string;
      readonly name: string;
    }
  | { readonly kind: "service"; readonly catalogueId: string };

export interface CustomConnectorFormSetup {
  readonly setupCloud?: EnvironmentCloud;
  readonly open: () => CustomConnectorForm;
  /** False while what it edits is read. The form is opened again once it is. */
  readonly ready: boolean;
  /** The connector the form changes, null for a new one. */
  readonly saved: ConfigurationConnectorServer | null;
  /** "pending": the read on screen predates this connector, so Save waits for a fresh render. */
  readonly fence: GuardedConnectorFence | "pending" | null;
  readonly onClose: () => void;
  readonly onConnect: (target: ConnectorFormTarget) => void;
  /** Saved under this name and shown address, with how switching it on ended. */
  readonly onSaved: (
    switchedOn: McpServerEnableOutcome,
    name: string,
    serverId: string,
    address: string,
  ) => void;
}

export type ConnectorFormScreen =
  | { readonly kind: "form" }
  | { readonly kind: "browser"; readonly serverId: string }
  | {
      readonly kind: "done";
      readonly outcome: CustomConnectorOutcome;
      /** Starts the outcome's detail where another computer gave it. */
      readonly from: string;
    };

/**
 * The connector as this form last saved it, for the next press: its browser
 * sign-in did not finish, or its command is still in the person's hands.
 */
interface AddedConnector {
  readonly serverId: string;
  readonly form: CustomConnectorForm;
  /** Already on the computers. */
  readonly on: boolean;
}

type PastedChoice = Pick<CustomConnectorForm, "servers" | "serverIndex">;

const NOTHING_PASTED: PastedChoice = { servers: [], serverIndex: 0 };

/** The pasted servers the last screen can go on with: an edit has no next one. */
function pastedAfter(
  form: CustomConnectorForm,
  saved: ConfigurationConnectorServer | null,
  aside: PastedChoice | null,
): PastedChoice {
  if (saved !== null) return NOTHING_PASTED;
  const { servers, serverIndex } =
    form.servers.length === 0 && aside !== null ? aside : form;
  return { servers, serverIndex };
}

const FORM: ConnectorFormScreen = { kind: "form" };
const NOT_TRIED: CustomConnectorTrial = { accepted: null, tools: null };

export type FormControl =
  | CustomConnectorField
  | "submit"
  | "keyReplace"
  | "addHeader";

export interface CustomConnectorFormWork {
  readonly blocked: boolean;
  readonly form: CustomConnectorForm;
  readonly screen: ConnectorFormScreen;
  /** Where the cursor was last sent. Each request is a new object. */
  readonly cursor: { readonly at: FormControl } | null;
  /** The button's words while it tries or saves, null while it can be pressed. */
  readonly busy: string | null;
  /** Saving waits for a fresh render of the page behind. */
  readonly held: boolean;
  /** A team's environment, not the person's own. */
  readonly team: boolean;
  readonly secrets: {
    readonly choices: readonly { readonly id: string; readonly name: string }[];
    readonly state: "read" | "reading" | "failed";
    readonly retry: () => void;
  };
  readonly signIn: {
    /** The attempt the form waits for, null until it began. */
    readonly attempt: ReturnView | null;
    /** Back to the form, where no attempt is left to cancel. */
    readonly stop: () => void;
  };
  /** A change by the person, and where the cursor goes with it. */
  readonly change: (
    update: (current: CustomConnectorForm) => CustomConnectorForm,
    at: FormControl | null,
  ) => void;
  readonly typeBox: (text: string) => void;
  /** Whether the paste was taken; otherwise the browser pastes it as usual. */
  readonly pasteBox: (text: string, replacesAll: boolean) => boolean;
  /** `anyway`: a key that was not accepted is saved without another try. */
  readonly submit: (anyway: boolean) => void;
  /** Also takes back a command that was saved and could not be started. */
  readonly close: () => void;
  readonly editAgain: () => void;
  readonly addNext: () => void;
}

/** The name on the form's screens: a service that takes only a key goes by its own. */
export function connectorTitle(form: CustomConnectorForm): string {
  return form.mode.kind === "key-only" ? form.mode.service : form.name;
}

function browserSignsIn(form: CustomConnectorForm): boolean {
  return form.target?.kind === "web" && form.signIn === "browser";
}

/** Whether a save has to put the connector on computers, where it isn't yet. */
function switchesOn(
  form: CustomConnectorForm,
  saved: ConfigurationConnectorServer | null,
  added: AddedConnector | null,
): boolean {
  const browser = browserSignsIn(form);
  if (added !== null) return !browser && !added.on;
  if (saved === null || saved.item !== null) return false;
  if (form.mode.kind === "key-only") return true;
  // Nobody switched it off: it still waited for its browser sign-in.
  return (
    !browser &&
    saved.authType === "OAUTH" &&
    !saved.oauthConnected &&
    !saved.ownCredential
  );
}

function listedAs(
  added: AddedConnector | null,
  listed: readonly ConfigurationConnectorServer[] | undefined,
): ConfigurationConnectorServer | null {
  return listed?.find(({ serverId }) => serverId === added?.serverId) ?? null;
}

/** What a press sends: the connector, and what changes in how it signs in. */
function submissionOf(
  form: CustomConnectorForm,
  saved: ConfigurationConnectorServer | null,
  added: AddedConnector | null,
  /** The connector as `added` left it. */
  seen: ConfigurationConnectorServer | null,
): CustomConnectorSubmission {
  const definition = customConnectorDefinition(form);
  const switchOn = switchesOn(form, saved, added);
  const awaitsSignIn =
    browserSignsIn(form) &&
    !(
      form.mode.kind === "edit" && form.mode.saved.signIn?.signIn === "browser"
    );
  if (added !== null)
    return {
      seen,
      definition,
      credential: patchAddedCredential(form, added.form),
      awaitsSignIn,
      switchOn,
    };
  return {
    seen: saved,
    definition,
    credential: saved === null ? createCredential(form) : patchCredential(form),
    awaitsSignIn,
    switchOn,
  };
}

/** The form after a save that was refused, or that got no answer. */
function refusedForm(
  form: CustomConnectorForm,
  added: AddedConnector | null,
  code: string | null,
  secretName: string | null,
): CustomConnectorForm {
  return added !== null && code === "revision_conflict"
    ? connectorChanged(form)
    : saveRefused(form, code, secretName);
}

/** The name of the saved secret the form's key points at, null without one. */
function pickedSecretName(
  { key }: CustomConnectorForm,
  secrets:
    | readonly { readonly secretId: string; readonly name: string }[]
    | undefined,
): string | null {
  if (key.kind !== "picked") return null;
  return (
    secrets?.find(({ secretId }) => secretId === key.secretId)?.name ?? null
  );
}

function refusalCode(
  form: CustomConnectorForm,
  answer: CustomConnectorSaveAnswer | null,
): string | null {
  if (answer === null) return null;
  if (answer.outcome === "forbidden") return "forbidden";
  // A key-only form shows no name to correct.
  return form.mode.kind === "key-only" && answer.reason === "name_taken"
    ? null
    : answer.reason;
}

function secretsState(read: {
  readonly isSuccess: boolean;
  readonly isError: boolean;
  readonly isFetching: boolean;
}): CustomConnectorFormWork["secrets"]["state"] {
  if (read.isSuccess) return "read";
  return read.isError && !read.isFetching ? "failed" : "reading";
}

/** The browser sign-in of the connector the form waits for, null while it waits for none. */
function useBrowserSignIn(
  environmentId: string,
  waitingFor: string | null,
  onEnded: (connected: boolean, failure: ConnectorFailure | null) => void,
): ReturnView | null {
  const listed = useConfigurationMcpServersQuery(false);
  const view = useConnectorReturn(
    waitingFor === null ? null : environmentId,
    null,
    waitingFor,
  );
  const connected =
    waitingFor !== null &&
    listed.data?.some(
      (server) => server.serverId === waitingFor && server.oauthConnected,
    ) === true;
  const ended =
    waitingFor !== null &&
    (view === null
      ? connected || !listed.isFetching
      : view.state.kind === "failed");
  const settle = useEffectEvent((): void =>
    onEnded(connected, view?.failure ?? null),
  );
  useEffect(() => {
    if (ended) settle();
  }, [ended]);
  return view;
}

/**
 * The custom connector form at work: what `custom-connector-form.ts` decides,
 * joined to the requests, the browser sign-in and the cursor.
 */
export function useCustomConnectorForm(
  setup: CustomConnectorFormSetup,
): CustomConnectorFormWork {
  const { saved, fence, onClose, onConnect } = setup;
  const source = useConfigurationSource();
  const personal = useConfigurationIsPersonal();
  const environmentId = source.kind === "pool" ? source.environmentId : "";
  const environment = useKnownConfigurationName();
  const alive = useLiveFlag(true);
  const slot = useWriteSlot<"save">();
  const [form, setForm] = useState(setup.open);
  const [screen, setScreen] = useState<ConnectorFormScreen>(FORM);
  const [added, setAdded] = useState<AddedConnector | null>(null);
  const [addedNames, setAddedNames] = useState<readonly string[]>([]);
  const [testing, setTesting] = useState(false);
  const [cursor, setCursor] = useState<{ readonly at: FormControl } | null>(
    null,
  );
  const [opened, setOpened] = useState(setup.ready);
  if (setup.ready && !opened) {
    setOpened(true);
    const next = setup.open();
    setForm(next);
    // A key-only form has no address box.
    setCursor({ at: next.mode.kind === "key-only" ? "key" : "box" });
  }
  // An answer changes the form as it is then, not as it was when asked.
  const latest = useRef(form);
  useLayoutEffect(() => {
    latest.current = form;
  }, [form]);
  const settling = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(settling.current), []);

  const listed = useConfigurationMcpServersQuery(false);
  const secrets = useConnectorSecrets(
    form.signIn === "key" && form.target?.kind === "web",
    null,
  );
  const addressInput = useSubmittedSecretInput<CustomConnectorCheckBody>(
    "The address was cleared before it was sent",
  );
  const trialInput = useSubmittedSecretInput<CustomConnectorCheckBody>(
    "The key was cleared before it was sent",
  );
  const submission = useSubmittedSecretInput<CustomConnectorSubmission>(
    "The connector was cleared before it was sent",
  );
  const pressNow = useCloudSavePress();
  // The press of an Add made while the address was checked, which the answer
  // presses again.
  const waitingPress = useRef<PressedCloudSave | null>(null);
  const checkAddress = useCustomConnectorCheck(addressInput.read);
  const tryConnection = useCustomConnectorCheck(trialInput.read);
  const save = useCustomConnectorSave(
    submission.read,
    useCanEditConfigurationNow(),
  );

  const commit = useCallback((next: CustomConnectorForm): void => {
    latest.current = next;
    setForm(next);
  }, []);
  const command = useCommandTrial(environmentId, saved);
  /** The other pasted servers, while the form is back on an added one. */
  const aside = useRef<PastedChoice | null>(null);
  const change = (
    update: (current: CustomConnectorForm) => CustomConnectorForm,
    at: FormControl | null,
  ): void => {
    commit(update(latest.current));
    if (at !== null) setCursor({ at });
  };
  /** The form with what stopped it, the cursor in its first problem. */
  const stop = (stopped: CustomConnectorForm): void => {
    commit(stopped);
    const at = firstProblem(stopped);
    if (at !== null) setCursor({ at });
  };

  const typeBox = (text: string): void => {
    commit(typeInBox(latest.current, text));
    window.clearTimeout(settling.current);
    settling.current = window.setTimeout(
      () => commit(settleBox(latest.current)),
      BOX_SETTLE_MS,
    );
  };
  const pasteBox = (text: string, replacesAll: boolean): boolean => {
    const before = latest.current;
    const next = pasteIntoBox(before, text, replacesAll);
    if (next === null) return false;
    window.clearTimeout(settling.current);
    commit(next);
    // Only a key was in it, so the box stays and its field has it.
    if (next.key !== before.key && next.box === before.box && next.box !== "")
      setCursor({ at: "key" });
    return true;
  };

  const close = (): void => {
    command.cancel();
    onClose();
  };

  const ownId = added?.serverId ?? saved?.serverId ?? null;
  const taken =
    form.mode.kind === "key-only"
      ? []
      : [
          ...(listed.data ?? [])
            .filter((server) => server.serverId !== ownId)
            .map((server) => server.name),
          ...addedNames,
        ];

  /** Tries and saves. Answers what the form does then, once it is free again. */
  const attempt = async (
    next: CustomConnectorForm,
    press: {
      /** The sign-in Add was pressed on: the try and the save both use it. */
      readonly pressed: PressedCloudSave;
      readonly fence: GuardedConnectorFence | null;
      /** How the last try ended, for a press that saves without another one. */
      readonly untried: CustomConnectorTrial | null;
    },
  ): Promise<() => void> => {
    const pressedAt = Date.now();
    let trial = press.untried;
    const body = trial === null ? trialBody(next) : null;
    if (body !== null) {
      setTesting(true);
      trialInput.set(body);
      trial = await tryConnection
        .mutateAsync({ environmentId, pressed: press.pressed })
        .then(({ accepted, tools }) => ({ accepted, tools }))
        .catch(() => NOT_TRIED);
      setTesting(false);
      const tried = trialAnswered(next, trial.accepted);
      if (tried.step === "stopped") return () => stop(tried.form);
    }
    const seen = command.version() ?? listedAs(added, listed.data);
    submission.set(submissionOf(next, saved, added, seen));
    const answer = await save
      .mutateAsync({
        environmentId,
        serverId: ownId,
        fence: press.fence,
        pressed: press.pressed,
      })
      .catch(() => null);
    if (answer?.outcome !== "saved" || answer.server === null) {
      const code = refusalCode(next, answer);
      const secret = pickedSecretName(next, secrets.data);
      return () => stop(refusedForm(next, added, code, secret));
    }
    const { id, updatedAt } = answer.server;
    command.replaced();
    if (submitOpensBrowser(next))
      return () => {
        setAdded({ serverId: id, form: next, on: false });
        if (updatedAt === undefined) {
          stop(signInNotFinished(next));
          return;
        }
        setScreen({ kind: "browser", serverId: id });
        onConnect({
          kind: "custom",
          serverId: id,
          updatedAt: new Date(updatedAt).toISOString(),
          name: next.name,
        });
      };
    const { switchedOn } = answer;
    const stillOff = switchedOn === "refused" || switchedOn === "unknown";
    const definition = customConnectorDefinition(next);
    const address = connectorAddress(definition);
    let outcome = customConnectorOutcome(next, trial);
    let from = "";
    if (!stillOff && startsCommand(definition, saved, added !== null)) {
      const { start, from: answeredBy } = await command.start(
        { serverId: id, definition },
        pressedAt,
      );
      if (start.kind === "cancelled") return () => undefined;
      setAdded({ serverId: id, form: next, on: true });
      if (start.kind === "failed")
        return () => {
          const stopped = commandNotStarted(next);
          stop({ ...stopped, formError: `${answeredBy}${stopped.formError}` });
        };
      if (start.kind !== "started") from = answeredBy;
      outcome = { kind: "command", start, edited: saved !== null };
    }
    return () => {
      setup.onSaved(switchedOn, next.name, id, address);
      commit({ ...latest.current, ...pastedAfter(next, saved, aside.current) });
      // The page says that what was saved is still off.
      if (stillOff) onClose();
      else setScreen({ kind: "done", outcome, from });
    };
  };

  const submit = (anyway: boolean): void => {
    pressOn(anyway, pressNow(setup.setupCloud ?? null));
  };
  const pressOn = (anyway: boolean, pressed: PressedCloudSave): void => {
    if (fence === "pending" || signInBlocked(latest.current, !personal)) return;
    const release = slot.take("save");
    if (release === null) return;
    window.clearTimeout(settling.current);
    const untried = anyway ? lastTrial(latest.current) : null;
    const { form: next, step } = submitCustomConnector(latest.current, taken);
    if (step === "save" && !signInBlocked(next, !personal)) {
      commit(next);
      setCursor({ at: "submit" });
      void attempt(next, { pressed, fence, untried }).then((end) => {
        release();
        if (alive()) end();
      });
      return;
    }
    release();
    waitingPress.current = step === "waiting" ? pressed : null;
    stop(next);
    if (step === "use-service" && next.target?.kind === "service") {
      onConnect({ kind: "service", catalogueId: next.target.catalogueId });
      onClose();
    }
  };

  const askAboutAddress = useEffectEvent((url: string) => {
    addressInput.set({ url });
    return checkAddress
      .mutateAsync({
        environmentId,
        pressed: pressNow(setup.setupCloud ?? null),
      })
      .catch(() => null);
  });
  const onAddressAnswer = useEffectEvent(
    (url: string, answer: CustomConnectorCheckAnswer | null): void => {
      const before = latest.current;
      const next = addressChecked(before, url, answer);
      if (!alive() || next === before) return;
      const suggested = connectorKey(next.name).toLowerCase();
      const hiddenName =
        next.mode.kind === "add" &&
        !next.nameTyped &&
        listed.data?.some(
          (server) =>
            server.omittedFromComputers &&
            connectorKey(server.name).toLowerCase() === suggested,
        );
      commit(
        hiddenName
          ? { ...next, name: availableConnectorName(suggested, taken) }
          : next,
      );
      const pressed = waitingPress.current;
      if (before.pressed && pressed !== null) pressOn(false, pressed);
    },
  );
  const address = addressToCheck(form);
  useEffect(() => {
    if (address === null) return;
    void askAboutAddress(address).then((answer) =>
      onAddressAnswer(address, answer),
    );
  }, [address]);

  const onSignInEnded = (
    connected: boolean,
    failure: ConnectorFailure | null,
  ): void => {
    if (connected) {
      setScreen({
        kind: "done",
        outcome: { kind: "connected", tools: null },
        from: "",
      });
      return;
    }
    const stopped = signInNotFinished(latest.current);
    commit(
      failure === null
        ? stopped
        : {
            ...stopped,
            formError: connectorFailureLine(failure, {
              catalogueId: null,
              name: stopped.name,
              environment,
              connectorsUrl: null,
            }).line,
          },
    );
    setScreen(FORM);
    setCursor({ at: "submit" });
  };
  const attemptView = useBrowserSignIn(
    environmentId,
    screen.kind === "browser" ? screen.serverId : null,
    onSignInEnded,
  );

  return {
    form,
    screen,
    cursor,
    busy: slot.holder === null ? null : busyLabel(form, testing),
    held: fence === "pending",
    team: !personal,
    blocked: signInBlocked(form, !personal),
    secrets: {
      choices: savedSecretsFor(form, secrets.data ?? []),
      state: secretsState(secrets),
      retry: () => void secrets.refetch(),
    },
    signIn: {
      attempt: attemptView,
      stop: () => onSignInEnded(false, null),
    },
    change,
    typeBox,
    pasteBox,
    submit,
    close,
    editAgain: () => {
      const { servers, serverIndex } = latest.current;
      aside.current = { servers, serverIndex };
      commit({ ...latest.current, ...NOTHING_PASTED });
      setScreen(FORM);
      setCursor({ at: "box" });
    },
    addNext: () => {
      const { name } = latest.current;
      const next = openNextServer(latest.current);
      if (next === null) return;
      setAddedNames((names) => [...names, name]);
      setAdded(null);
      command.startOver();
      aside.current = null;
      commit(next);
      setScreen(FORM);
      setCursor({ at: "box" });
    },
  };
}
