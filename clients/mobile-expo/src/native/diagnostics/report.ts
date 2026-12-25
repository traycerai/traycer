import { Platform } from "react-native";
import { nativeApplicationVersion, nativeBuildVersion } from "expo-application";
import app from "../../../app.json";
import { readRecord, type Entry } from "./record";
import { scrubLine } from "./scrub";

const entriesWithProblem = 120;

function headed(problem: string | null, entries: readonly Entry[]): string {
  const build = process.env.EXPO_PUBLIC_LAB_BUILD;
  const minutes = -new Date().getTimezoneOffset();
  return [
    `${app.expo.name} ${nativeApplicationVersion ?? "?"} (${nativeBuildVersion ?? "?"})${build === undefined ? "" : `, build ${build}`}`,
    `${Platform.OS} ${Platform.Version}, ${process.env.EXPO_PUBLIC_TRAYCER_ENVIRONMENT ?? "staging"}`,
    `Copied ${new Date().toISOString()}, phone is UTC${minutes < 0 ? "-" : "+"}${Math.abs(minutes) / 60}`,
    ...(problem === null ? [] : [`On screen: ${scrubLine(problem)}`]),
    "",
    ...entries.map(({ at, kind, text }) => `${at} ${kind} ${text}`),
    "",
  ].join("\n");
}

/** The whole record, as text to send. */
export function wholeReport(): string {
  return headed(null, readRecord());
}

/** What an error screen said, and what led up to it. */
export function reportOf(problem: string): string {
  return headed(problem, readRecord().slice(-entriesWithProblem));
}
