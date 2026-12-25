/**
 * Fills the record. Imported before the rest of the app, so a failure while the
 * app loads is kept too. Everything the shared code logs about signing in and
 * connecting passes through the console.
 */
import { File } from "expo-file-system";
import { AppState } from "react-native";
import { STRUCTURED_LOG_PREFIX } from "@traycer-clients/shared/platform/console-breadcrumb";
import app from "../../../app.json";
import { privateFolder } from "../private-folder";
import { describeError, describeLogged } from "./describe";
import { flushRecord, record, recordFailure } from "./record";
import { watchRequests } from "./requests";

type Level = "error" | "warn" | "info";

/** React Native and React repeat an error on the console once it is handled. */
let last = { said: "", at: 0 };
const repeatWindow = 1000;

function note(where: string, error: unknown): void {
  recordFailure(where, error);
  const said = error instanceof Error ? error.message : String(error);
  last = { said, at: Date.now() };
}

function repeats(text: string): boolean {
  return (
    last.said !== "" &&
    Date.now() - last.at < repeatWindow &&
    text.includes(last.said)
  );
}

function hear(level: Level, args: readonly unknown[]): void {
  const [first] = args;
  if (typeof first === "string" && first.startsWith(STRUCTURED_LOG_PREFIX)) {
    const logged = describeLogged(first.slice(STRUCTURED_LOG_PREFIX.length));
    if (logged === null || logged.level === "debug") return;
    record(
      logged.level === "error"
        ? "failure"
        : logged.level === "warn"
          ? "warning"
          : "step",
      logged.text,
    );
    return;
  }
  // The transport tags its lines "[remote-session]" and the like.
  if (
    level !== "error" &&
    !(typeof first === "string" && first.startsWith("["))
  )
    return;
  const text = args.map(describeError).join(" ");
  if (level === "error") {
    if (repeats(args.map(String).join(" "))) return;
    last = {
      said:
        first instanceof Error ? first.message : String(first).split("\n")[0],
      at: Date.now(),
    };
    record("failure", text);
  } else record(level === "warn" ? "warning" : "step", text);
}

let hearing = false;
for (const level of ["error", "warn", "info"] as const) {
  const write = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    if (!hearing) {
      hearing = true;
      try {
        hear(level, args);
      } catch {
        // The line still reaches the console.
      } finally {
        hearing = false;
      }
    }
    write(...args);
  };
}

const report = ErrorUtils.getGlobalHandler();
ErrorUtils.setGlobalHandler((error: unknown, fatal) => {
  note(fatal ? "Closed the app" : "Uncaught", error);
  report(error, fatal);
});

// A development build has React Native's own, which shows them on screen.
if (!__DEV__) {
  const engine: unknown = Reflect.get(globalThis, "HermesInternal");
  const track: unknown =
    typeof engine === "object" && engine !== null
      ? Reflect.get(engine, "enablePromiseRejectionTracker")
      : undefined;
  if (typeof track === "function") {
    Reflect.apply(track, engine, [
      {
        allRejections: true,
        onUnhandled: (_id: number, reason: unknown) => {
          const stopped =
            reason instanceof Error &&
            /^(?:Abort|Cancelled)Error$/.test(reason.name);
          if (!stopped) note("Unhandled rejection", reason);
        },
        onHandled: () => undefined,
      },
    ]);
  }
}

watchRequests();

/** Exists while the app is on screen, so one found at launch was left behind. */
const onScreen = new File(privateFolder("diagnostics"), "on-screen");

function markOnScreen(shown: boolean): void {
  try {
    if (shown) {
      onScreen.create({ intermediates: true, overwrite: true });
    } else if (onScreen.exists) onScreen.delete();
  } catch {
    // Only the next launch's note depends on it.
  }
}

const cutShort = onScreen.exists;
record(
  "launch",
  `${app.expo.name} ${app.expo.version} ${process.env.EXPO_PUBLIC_LAB_BUILD ?? ""}`,
);
if (cutShort) {
  record(
    "failure",
    "The last run ended while the app was on screen: it crashed, froze, ran out of memory or was replaced by a new build.",
  );
}
markOnScreen(AppState.currentState !== "background");
AppState.addEventListener("change", (state) => {
  markOnScreen(state !== "background");
  if (state === "background") flushRecord();
});
AppState.addEventListener("memoryWarning", () =>
  record("warning", "iOS asked the app to free memory."),
);
