import { z } from "zod";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  USER_SETTINGS_LIMITS,
  type UserSettingsChange,
  type UserSettingsResponse,
} from "@traycer/protocol/host/user-settings/contracts";
import {
  accountSettings,
  ACCOUNT_SETTINGS_SOURCE_KEYS,
  forgetPreviousPerson,
  subscribeAccountSettings,
  type AccountSetting,
  type ParsedSetting,
} from "@/lib/account-settings/settings-table";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import {
  ACCOUNT_SETTINGS_PERSIST_KEY,
  useAccountSettingsSyncStore,
} from "@/stores/settings/account-settings-sync-store";

/** How long the person has stopped changing settings before they are sent. */
const SEND_AFTER_MS = 2_000;
/** The least time between two reads that a return to the front starts. */
const READ_AGAIN_AFTER_MS = 60_000;
/** Half the server's limit: the request also carries names and an envelope. */
const REQUEST_BYTES = USER_SETTINGS_LIMITS.requestBytes / 2;

const jsonSchema = z.json();

export interface AccountSettingsCloud {
  readonly read: () => Promise<UserSettingsResponse>;
  readonly merge: (
    changes: UserSettingsChange[],
  ) => Promise<UserSettingsResponse>;
}

export interface AccountSettingsSync {
  /** The app came to the front. */
  readonly refresh: () => void;
  /** The person is gone: an answer still on its way writes nothing. */
  readonly stop: () => void;
}

function readAll(
  settings: readonly AccountSetting[],
): ReadonlyMap<string, unknown> {
  return new Map(settings.map(({ name, read }) => [name, read()]));
}

function settingsServed(): Promise<unknown> {
  return Promise.all(
    [ACCOUNT_SETTINGS_PERSIST_KEY, ...ACCOUNT_SETTINGS_SOURCE_KEYS].map((key) =>
      preferenceStorage.whenServed(key),
    ),
  );
}

/**
 * Puts the record in this person's name. What tells of the person before them
 * goes; what else that one chose here stays, noted as known, and so is never
 * sent. What was here before anybody signed in is the first person's to offer.
 */
function claimRecord(accountId: string): void {
  const record = useAccountSettingsSyncStore;
  const owner = record.getState().accountId;
  if (owner === accountId) return;
  if (owner !== null) forgetPreviousPerson();
  const here = Object.fromEntries(readAll(accountSettings()));
  record.setState({
    accountId,
    revision: 0,
    known: owner === null ? {} : here,
    agreed: {},
    unsent: {},
    baseline: owner === null ? here : {},
  });
}

/**
 * {@link claimRecord} as soon as the person is in, whether or not the cloud
 * answers: what they choose until it does is theirs, and never the next
 * person's.
 */
export async function claimAccountSettings(
  accountId: string,
  isCurrent: () => boolean,
): Promise<void> {
  await settingsServed();
  if (isCurrent()) claimRecord(accountId);
}

/** A value that may be `null`, kept apart from there being none. */
interface Held {
  readonly value: unknown;
}

type Step =
  /** Note the value: from here on, a difference from it is a new change. */
  | {
      readonly kind: "agree";
      readonly value: unknown;
      /** It is the account's value, not only what this device had. */
      readonly account: boolean;
    }
  | { readonly kind: "put"; readonly setting: ParsedSetting }
  /** The account has none, and this device made a choice: offer it. */
  | { readonly kind: "seed" }
  | { readonly kind: "leave" };

/** What an answer means for one setting. */
function stepFor(
  setting: AccountSetting,
  at: {
    readonly cloud: Held | null;
    readonly known: Held | null;
    readonly atStart: unknown;
    /** The value the answered request carried. */
    readonly sent: Held | null;
  },
): Step {
  const local = setting.read();
  const parsed = at.cloud === null ? null : setting.parse(at.cloud.value);
  if (parsed !== null && jsonValuesEqual(parsed.value, local)) {
    return { kind: "agree", value: local, account: true };
  }
  const agreed = at.known === null ? at.atStart : at.known.value;
  const before = at.sent === null ? agreed : at.sent.value;
  if (local !== null && !jsonValuesEqual(local, before)) {
    // Changed here since: it stays, and noting the other value makes it new.
    return {
      kind: "agree",
      value: at.cloud === null ? agreed : at.cloud.value,
      account: at.cloud !== null,
    };
  }
  if (at.cloud !== null) {
    // A value this app does not understand is neither put nor sent over.
    return parsed === null
      ? { kind: "agree", value: local, account: false }
      : { kind: "put", setting: parsed };
  }
  if (at.known !== null) return { kind: "leave" };
  return local === null || jsonValuesEqual(local, setting.initial)
    ? { kind: "agree", value: local, account: false }
    : { kind: "seed" };
}

/**
 * Keeps the settings of `accountSettings` on this device and in the cloud the
 * same for one signed-in person.
 *
 * One rule says what is new: a setting is changed here and not sent while its
 * value is not what the saved record knows. So a failed send needs no memory
 * of its own, and a restart or another window sees the same answer.
 *
 * One request or put at a time. `onFirstAnswer` is called once the first read
 * is done, whether it was answered or failed.
 */
export function startAccountSettingsSync(options: {
  readonly accountId: string;
  readonly cloud: AccountSettingsCloud;
  readonly onFirstAnswer: () => void;
}): AccountSettingsSync {
  const { accountId, cloud, onFirstAnswer } = options;
  const record = useAccountSettingsSyncStore;
  const settings = accountSettings();
  /** What each setting was before the person could change it. */
  let atStart: ReadonlyMap<string, unknown> = new Map();
  /** Settings the account has no value for and this device may fill. */
  let seeds: ReadonlySet<string> = new Set();
  /** Values the server refused for good: the same one is never sent twice. */
  const refused = new Map<string, unknown>();
  let stopped = false;
  let answered = false;
  let readWanted = true;
  let readAt = 0;
  let running = false;
  let runAgain = false;
  let sendTimer: number | undefined;
  let unsubscribe: (() => void) | null = null;
  let unfollow: (() => void) | null = null;
  let writingRecord = false;

  const isCurrent = (): boolean => !stopped;

  const isOld = (answer: UserSettingsResponse): boolean => {
    const { accountId: owner, revision } = record.getState();
    return owner === accountId && (answer.revision ?? 0) < revision;
  };

  const writeRecord = (next: Parameters<typeof record.setState>[0]): void => {
    writingRecord = true;
    try {
      record.setState(next);
    } finally {
      writingRecord = false;
    }
  };

  /**
   * Takes the settings only memory holds from the record, unless this window
   * changed one since `before`, what the record knew when they last agreed.
   */
  const followRecord = (before: Readonly<Record<string, unknown>>): void => {
    const { accountId: owner, known } = record.getState();
    if (owner !== accountId) return;
    for (const { name, inMemory, read, parse } of settings) {
      if (!inMemory || !Object.hasOwn(known, name)) continue;
      const local = read();
      if (local !== null && !jsonValuesEqual(local, before[name])) continue;
      void parse(known[name])?.put(isCurrent, null);
    }
  };

  /** Takes what only the record holds and was never sent, and notes the rest. */
  const takeUnsent = (): void => {
    const { known, unsent } = record.getState();
    const next: Record<string, unknown> = { ...unsent };
    for (const { name, inMemory, read, parse } of settings) {
      if (!inMemory) continue;
      const local = read();
      if (local !== null && !jsonValuesEqual(local, known[name]))
        next[name] = local;
      else if (Object.hasOwn(unsent, name))
        void parse(unsent[name])?.put(isCurrent, null);
    }
    if (!jsonValuesEqual(next, unsent))
      writeRecord((state) => ({ ...state, unsent: next }));
  };

  /** Claims the record, and takes what the settings were before from it. */
  const ownRecord = (): void => {
    if (unfollow !== null && record.getState().accountId === accountId) return;
    writingRecord = true;
    try {
      claimRecord(accountId);
    } finally {
      writingRecord = false;
    }
    const { baseline } = record.getState();
    atStart = new Map(
      settings.map(({ name, read }) => [
        name,
        Object.hasOwn(baseline, name) ? baseline[name] : read(),
      ]),
    );
  };

  /**
   * `value` of an older answer was saved here after another window had used a
   * newer one: what that one knows goes back, or `value` would look like the
   * person's change to it.
   */
  const giveWay = async (
    setting: AccountSetting,
    value: unknown,
  ): Promise<void> => {
    const { name, read, parse } = setting;
    const known = () => record.getState().known[name];
    const newer = known();
    if (newer === undefined || !jsonValuesEqual(read(), value)) return;
    const shown = await parse(newer)?.put(isCurrent, value);
    // And again when an even newer answer was used during this save.
    if (isCurrent() && !jsonValuesEqual(known(), newer))
      await giveWay(setting, shown);
  };

  /** Answers whether the answer was used: an older one, or a late one, is not. */
  const apply = async (
    answer: UserSettingsResponse,
    sent: ReadonlyMap<string, unknown>,
  ): Promise<boolean> => {
    if (stopped || isOld(answer)) return false;
    // The device was cleared since: what that leaves behind is nobody's change.
    ownRecord();
    const known: Record<string, unknown> = { ...record.getState().known };
    const agreed: Record<string, true> = { ...record.getState().agreed };
    const note = (name: string, value: unknown, account: boolean): void => {
      known[name] = value;
      if (account) agreed[name] = true;
    };
    const accountValue = (name: string): unknown =>
      Object.hasOwn(agreed, name) ? known[name] : null;
    const nextSeeds = new Set<string>();
    for (const setting of settings) {
      // Another window may have used a newer answer while a put was away.
      if (isOld(answer)) return false;
      const { name } = setting;
      const next = stepFor(setting, {
        cloud: Object.hasOwn(answer.settings, name)
          ? { value: answer.settings[name] }
          : null,
        known: Object.hasOwn(known, name) ? { value: known[name] } : null,
        atStart: atStart.get(name),
        sent: sent.has(name) ? { value: sent.get(name) } : null,
      });
      if (next.kind === "agree") note(name, next.value, next.account);
      if (next.kind === "seed") nextSeeds.add(name);
      if (next.kind !== "put") continue;
      const shown = await next.setting.put(isCurrent, accountValue(name));
      if (!isCurrent()) return false;
      if (isOld(answer)) {
        await giveWay(setting, next.setting.value);
        return false;
      }
      // Not saved: nothing is noted, and the next answer tries again.
      if (shown !== null) note(name, shown, true);
    }
    seeds = nextSeeds;
    const baseline = Object.fromEntries(
      Object.entries(record.getState().baseline).filter(
        ([name]) => !Object.hasOwn(known, name),
      ),
    );
    writeRecord({
      accountId,
      revision: answer.revision ?? 0,
      known,
      agreed,
      baseline,
      unsent: Object.fromEntries(
        Object.entries(record.getState().unsent).filter(
          ([name, value]) => !jsonValuesEqual(value, known[name]),
        ),
      ),
    });
    return true;
  };

  /** What is new here, as far as one request carries it. */
  const nextRequest = (): {
    readonly changes: UserSettingsChange[];
    readonly sent: ReadonlyMap<string, unknown>;
  } => {
    const changes: UserSettingsChange[] = [];
    const sent = new Map<string, unknown>();
    const { accountId: owner, known } = record.getState();
    if (owner !== accountId) return { changes, sent };
    let bytes = 0;
    for (const { name, read } of settings) {
      const value = read();
      const firstTime = !Object.hasOwn(known, name);
      if (
        value === null ||
        (firstTime ? !seeds.has(name) : jsonValuesEqual(value, known[name])) ||
        (refused.has(name) && jsonValuesEqual(value, refused.get(name)))
      ) {
        continue;
      }
      const text = JSON.stringify(value);
      const size = new TextEncoder().encode(text).byteLength;
      if (size > USER_SETTINGS_LIMITS.valueBytes) continue;
      if (
        changes.length === USER_SETTINGS_LIMITS.changes ||
        bytes + size > REQUEST_BYTES
      ) {
        break;
      }
      bytes += size;
      sent.set(name, value);
      changes.push({
        name,
        value: jsonSchema.parse(JSON.parse(text)),
        onlyIfEmpty: firstTime && jsonValuesEqual(value, atStart.get(name)),
      });
    }
    return { changes, sent };
  };

  const readCloud = async (): Promise<void> => {
    readWanted = false;
    readAt = Date.now();
    try {
      const answer = await cloud.read();
      if (await apply(answer, new Map())) answered = true;
    } finally {
      if (!stopped) onFirstAnswer();
    }
  };

  const sendNew = async (): Promise<void> => {
    while (isCurrent()) {
      const { changes, sent } = nextRequest();
      if (changes.length === 0) return;
      let answer: UserSettingsResponse;
      try {
        answer = await cloud.merge(changes);
      } catch (error) {
        if (
          error instanceof HostRpcError &&
          error.code === "E_INVALID_ARGUMENT"
        ) {
          for (const [name, value] of sent) refused.set(name, value);
        }
        throw error;
      }
      if (!(await apply(answer, sent))) return;
    }
  };

  const run = async (): Promise<void> => {
    runAgain = true;
    if (running) return;
    running = true;
    while (runAgain && isCurrent()) {
      runAgain = false;
      try {
        if (!answered || readWanted) await readCloud();
        if (answered) await sendNew();
      } catch {
        // Nothing is lost: what is new here still differs from the record,
        // and the next change, return to the front or start tries again.
      }
    }
    running = false;
  };

  const begin = async (): Promise<void> => {
    await settingsServed();
    if (stopped) return;
    followRecord({});
    ownRecord();
    takeUnsent();
    unfollow = record.subscribe((_next, previous) => {
      if (!writingRecord) followRecord(previous.known);
    });
    unsubscribe = subscribeAccountSettings(() => {
      window.clearTimeout(sendTimer);
      sendTimer = window.setTimeout(() => void run(), SEND_AFTER_MS);
    });
    await run();
  };
  void begin();

  return {
    refresh: () => {
      if (unsubscribe === null) return;
      if (Date.now() - readAt >= READ_AGAIN_AFTER_MS) readWanted = true;
      else if (!answered) return;
      void run();
    },
    stop: () => {
      stopped = true;
      window.clearTimeout(sendTimer);
      unsubscribe?.();
      unfollow?.();
    },
  };
}
