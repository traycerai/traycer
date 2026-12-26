import { describe, expect, it } from "vitest";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { CLIENT_SERVED_STREAM_MAJORS } from "../served-stream-majors";

describe("the stream majors this client advertises", () => {
  it("advertises epic.state.subscribe at @1 although the registry installs @2", () => {
    const advertised = buildStreamManifest(
      hostStreamRpcRegistry,
      CLIENT_SERVED_STREAM_MAJORS,
    )["epic.state.subscribe"];
    const installed = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    )["epic.state.subscribe"];

    expect(installed.supportedMajors).toEqual([1, 2]);
    expect(advertised.major).toBe(1);
    expect(advertised.supportedMajors ?? [advertised.major]).toEqual([1]);
  });
});
