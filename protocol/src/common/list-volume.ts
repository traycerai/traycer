import { isListRead, type ListRead } from "./list-read";

const lists = [
  "sandboxes",
  "hosts",
  "chats",
  "status",
  "records",
  "tools",
  "prs",
] as const;
type List = (typeof lists)[number];
type Platform = "desktop" | "phone" | "host";
type Observation = {
  list: List;
  accepted: number;
  fallbacks: number;
  ageMs: number | null;
};
type Interval = {
  activeMs: number;
  idleMs: number;
  observations: Observation[];
};
export const MAX_LIST_REPORT_MS = 300_000;
const day = 86_400_000;
const releasePattern =
  /^\d{1,2}\.\d{1,3}\.\d{1,3}(?:-rc\.\d{1,3}|-staging\.\d{1,7})?$/u;

// Keep the original IPC field strict. Only the last HTTP hop may append
// diagnostics. An older server ignores the unfamiliar attribution.
export function parseListVolume(value: unknown) {
  if (typeof value !== "string" || value.length > 512) return null;
  const [read, platform, release, activity, active, idle, ...rows] =
    value.split(";");
  const stamp = rows[0]?.startsWith("@") ? rows.shift() : undefined;
  if (stamp && !/^@\d{13}\.\d{1,16}$/u.test(stamp)) return null;
  if (
    !isListRead(read) ||
    (platform !== "host" && platform !== "desktop" && platform !== "phone") ||
    (release !== "other" && !releasePattern.test(release)) ||
    (activity !== "active" && activity !== "idle") ||
    !validCount(active) ||
    !validCount(idle) ||
    rows.length > lists.length
  )
    return null;
  const observations: Observation[] = [];
  for (const row of rows) {
    const [name, accepted, fallbacks, age, extra] = row.split("/");
    const list = lists.find((item) => item === name);
    if (
      !list ||
      observations.some((item) => item.list === list) ||
      extra !== undefined ||
      !validCount(accepted) ||
      !validCount(fallbacks) ||
      (age !== "-" && !validCount(age))
    )
      return null;
    observations.push({
      list,
      accepted: Number(accepted),
      fallbacks: Number(fallbacks),
      ageMs: age === "-" ? null : Number(age),
    });
  }
  return {
    read,
    platform,
    release,
    activity,
    stamp,
    activeMs: Number(active),
    idleMs: Number(idle),
    observations,
  };
}

function validCount(value: string): boolean {
  return /^\d{1,8}$/u.test(value) && Number(value) <= day;
}

// One clock in the process doing the HTTP reads. Never one per window,
// credential, task or endpoint. The timer only writes a local summary.
class ListVolume {
  private reader: {
    stamp: (read: ListRead, drain: boolean) => string;
    note: (list: List, event: "accepted" | "fallbacks") => void;
    close: () => void;
  } | null = null;

  start(
    platform: Platform,
    version: string,
    active: () => boolean,
    log: (interval: Interval) => void,
  ): () => void {
    this.reader?.close();
    // A staging train number identifies the release without the commit suffix.
    const train = version.replace(/(-staging\.\d{1,7})\.g[0-9a-f]{7}$/u, "$1");
    const release = releasePattern.test(train) ? train : "other";
    const isActive = () => {
      try {
        return active();
      } catch {
        // A disappearing window or connection cannot prevent a dispatch.
        return false;
      }
    };
    const now = () => Math.floor(performance.now());
    let last = now();
    let busy = isActive();
    let activeMs = 0;
    let idleMs = 0;
    const events = new Map<
      List,
      { accepted: number; fallbacks: number; last: number | null }
    >();
    const pending: Interval = { activeMs: 0, idleMs: 0, observations: [] };
    const sample = () => {
      const time = now();
      const elapsed = time - last;
      if (elapsed >= 0 && elapsed <= 120_000) {
        if (busy) activeMs += elapsed;
        else idleMs += elapsed;
      }
      last = time;
      busy = isActive();
    };
    const minutes: { activeMs: number; idleMs: number }[] = [];
    const tick = () => {
      sample();
      minutes.push({ activeMs, idleMs });
      pending.activeMs += activeMs;
      pending.idleMs += idleMs;
      while (
        minutes.length > 5 ||
        pending.activeMs + pending.idleMs > MAX_LIST_REPORT_MS
      ) {
        const expired = minutes.shift();
        if (!expired) break;
        pending.activeMs -= expired.activeMs;
        pending.idleMs -= expired.idleMs;
      }
      const observations: Observation[] = [];
      for (const [list, row] of events) {
        const ageMs = row.last === null ? null : Math.min(day, last - row.last);
        observations.push({
          list,
          accepted: row.accepted,
          fallbacks: row.fallbacks,
          ageMs,
        });
        let total = pending.observations.find((item) => item.list === list);
        if (!total) {
          total = { list, accepted: 0, fallbacks: 0, ageMs };
          pending.observations.push(total);
        }
        total.accepted = Math.min(day, total.accepted + row.accepted);
        total.fallbacks = Math.min(day, total.fallbacks + row.fallbacks);
        total.ageMs = ageMs;
        row.accepted = row.fallbacks = 0;
      }
      const interval = { activeMs, idleMs, observations };
      activeMs = idleMs = 0;
      log(interval);
    };
    const timer = setInterval(tick, 60_000);
    if (
      typeof timer === "object" &&
      timer !== null &&
      "unref" in timer &&
      typeof timer.unref === "function"
    )
      timer.unref();
    const close = () => {
      clearInterval(timer);
      if (this.reader?.close === close) this.reader = null;
    };
    this.reader = {
      close,
      note: (list, event) => {
        const row = events.get(list) ?? {
          accepted: 0,
          fallbacks: 0,
          last: null,
        };
        row[event]++;
        if (event === "accepted") row.last = now();
        events.set(list, row);
      },
      stamp: (read, drain) => {
        sample();
        const prefix = [read, platform, release, busy ? "active" : "idle"];
        if (!drain) return [...prefix, 0, 0].join(";");
        // One attempt, including on refusal. Local logs retain each minute.
        // The stamp distinguishes reports, never readers or accounts.
        const report = [
          ...prefix,
          pending.activeMs,
          pending.idleMs,
          ...(minutes.length || pending.observations.length
            ? [`@${Date.now()}.${Math.floor(Math.random() * 1e15)}`]
            : []),
          ...pending.observations.map((row) =>
            [row.list, row.accepted, row.fallbacks, row.ageMs ?? "-"].join("/"),
          ),
        ];
        minutes.length = 0;
        pending.activeMs = pending.idleMs = 0;
        pending.observations = [];
        return report.join(";");
      },
    };
    return close;
  }

  note(list: List, event: "accepted" | "fallbacks"): void {
    this.reader?.note(list, event);
  }

  header(read: ListRead, drain: boolean): string {
    return this.reader?.stamp(read, drain) ?? read;
  }
}

export const listVolume = new ListVolume();
