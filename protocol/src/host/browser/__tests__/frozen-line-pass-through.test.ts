import { describe, expectTypeOf, it } from "vitest";
import type {
  BrowserSessionsClientFrame,
  BrowserSessionsClientFrameV22,
  BrowserSessionsClientFrameV23,
  BrowserSessionsClientFrameV24,
  BrowserSessionsClientFrameV25,
  BrowserSessionsClientFrameV26,
  BrowserSessionsClientFrameV27,
  BrowserSessionsClientFrameV28,
  BrowserSessionsClientFrameV29,
  BrowserSessionsClientFrameV212,
  BrowserSessionsClientFrameV214,
  BrowserSessionsServerFrame,
  BrowserSessionsServerFrameV21,
  BrowserSessionsServerFrameV23,
  BrowserSessionsServerFrameV24,
  BrowserSessionsServerFrameV25,
  BrowserSessionsServerFrameV26,
  BrowserSessionsServerFrameV27,
  BrowserSessionsServerFrameV28,
  BrowserSessionsServerFrameV210,
} from "@traycer/protocol/host/browser/contracts";
import type { LiveOnlyKeyPathsOfFrames } from "@traycer/protocol/host/browser/frozen-line-keys";

/**
 * Every key, at any depth, that a frame the `browser.sessions` 2.x
 * projections pass through as it is carries and the frozen line it is passed
 * to has no key for. Each projection's rebuilt arms are left out, and each
 * line is checked against the line above it, which is what its projection
 * receives.
 */
type KeysPassedToAFrozenLineThatItLacks =
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsClientFrame,
      BrowserSessionsClientFrameV214,
      BrowserSessionsClientFrameV214["kind"]
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsClientFrameV214,
      BrowserSessionsClientFrameV212,
      Exclude<
        BrowserSessionsClientFrameV214["kind"],
        | "electronTabState"
        | "primaryProfileDelta"
        | "remotePartitionCookiesDelta"
        | "primaryProfileCaptured"
        | "electronTabLifecycleReadyOnDemand"
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsClientFrameV212,
      BrowserSessionsClientFrameV29,
      Exclude<
        Extract<
          BrowserSessionsClientFrameV212["kind"],
          BrowserSessionsClientFrameV29["kind"]
        >,
        "cdpResult" | "electronViewportResult"
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsClientFrameV29,
      BrowserSessionsClientFrameV28,
      Exclude<
        Extract<
          BrowserSessionsClientFrameV29["kind"],
          BrowserSessionsClientFrameV28["kind"]
        >,
        "cdpResult" | "reportViewport"
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsClientFrameV28,
      BrowserSessionsClientFrameV27,
      Extract<
        BrowserSessionsClientFrameV28["kind"],
        BrowserSessionsClientFrameV27["kind"]
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsClientFrameV27,
      BrowserSessionsClientFrameV26,
      Exclude<
        Extract<
          BrowserSessionsClientFrameV27["kind"],
          BrowserSessionsClientFrameV26["kind"]
        >,
        | "primaryProfileDelta"
        | "remotePartitionCookiesDelta"
        | "forgetRemotePartitionCookies"
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsClientFrameV26,
      BrowserSessionsClientFrameV25,
      Extract<
        BrowserSessionsClientFrameV26["kind"],
        BrowserSessionsClientFrameV25["kind"]
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsClientFrameV25,
      BrowserSessionsClientFrameV24,
      Extract<
        BrowserSessionsClientFrameV25["kind"],
        BrowserSessionsClientFrameV24["kind"]
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsClientFrameV24,
      BrowserSessionsClientFrameV23,
      Extract<
        BrowserSessionsClientFrameV24["kind"],
        BrowserSessionsClientFrameV23["kind"]
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsClientFrameV23,
      BrowserSessionsClientFrameV22,
      Exclude<
        Extract<
          BrowserSessionsClientFrameV23["kind"],
          BrowserSessionsClientFrameV22["kind"]
        >,
        "cdpResult" | "electronTabState"
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsServerFrame,
      BrowserSessionsServerFrameV210,
      Exclude<
        Extract<
          BrowserSessionsServerFrame["kind"],
          BrowserSessionsServerFrameV210["kind"]
        >,
        "cdpRequest" | "electronViewportRequest"
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsServerFrameV210,
      BrowserSessionsServerFrameV28,
      Exclude<
        Extract<
          BrowserSessionsServerFrame["kind"],
          BrowserSessionsServerFrameV28["kind"]
        >,
        | "snapshot"
        | "sessionCreated"
        | "sessionUpdated"
        | "cdpRequest"
        | "viewportState"
        | "electronViewportRequest"
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsServerFrameV28,
      BrowserSessionsServerFrameV27,
      Extract<
        BrowserSessionsServerFrameV28["kind"],
        BrowserSessionsServerFrameV27["kind"]
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsServerFrameV27,
      BrowserSessionsServerFrameV26,
      Extract<
        BrowserSessionsServerFrameV27["kind"],
        BrowserSessionsServerFrameV26["kind"]
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsServerFrameV26,
      BrowserSessionsServerFrameV25,
      Extract<
        BrowserSessionsServerFrameV26["kind"],
        BrowserSessionsServerFrameV25["kind"]
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsServerFrameV25,
      BrowserSessionsServerFrameV24,
      Exclude<
        Extract<
          BrowserSessionsServerFrameV25["kind"],
          BrowserSessionsServerFrameV24["kind"]
        >,
        "snapshot" | "sessionCreated" | "sessionUpdated"
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsServerFrameV24,
      BrowserSessionsServerFrameV23,
      Extract<
        BrowserSessionsServerFrameV24["kind"],
        BrowserSessionsServerFrameV23["kind"]
      >
    >
  | LiveOnlyKeyPathsOfFrames<
      BrowserSessionsServerFrameV23,
      BrowserSessionsServerFrameV21,
      Exclude<
        Extract<
          BrowserSessionsServerFrameV23["kind"],
          BrowserSessionsServerFrameV21["kind"]
        >,
        "cdpRequest"
      >
    >;

describe("browser.sessions frozen-line projections", () => {
  it("pass no frame to a frozen line carrying a key its strict schemas refuse, at any depth", () => {
    // A type-level check: a key added to a passed-through frame, anywhere
    // inside it, fails the type-check here.
    expectTypeOf<KeysPassedToAFrozenLineThatItLacks>().toEqualTypeOf<never>();
  });
});
