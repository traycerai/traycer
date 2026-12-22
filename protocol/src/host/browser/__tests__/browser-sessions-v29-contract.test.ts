import { describe, expect, it } from "vitest";
import {
  browserSessionsClientFrameSchema,
  browserSessionsServerFrameSchema,
  browserSessionsServerFrameV210Schema,
  browserSessionsV28,
  browserSessionsV29,
  browserSessionsV210,
  browserSessionsV211,
  BROWSER_SESSIONS_PHONE_DENSITY_MINOR,
  BROWSER_SESSIONS_SHARED_AGENT_INPUT_MINOR,
  projectBrowserSessionsClientFrameToV28,
  projectBrowserSessionsServerFrameToV210,
  projectBrowserSessionsServerFrameToV28,
} from "@traycer/protocol/host/browser/contracts";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const session = {
  openedBy: "agent",
  sessionId: "session-1",
  scope: { kind: "independent" },
  hostId: "host-1",
  profile: "primary",
  lastActivityAt: 1,
  runtime: { kind: "headless", revision: 1 },
  tabs: [
    {
      tabId: "tab-1",
      url: "https://example.com",
      originTier: "external",
      status: "ready",
      title: "Example",
      viewed: false,
      drivenBy: [],
      boundWindowId: null,
      nativePlacement: null,
      agentDriven: true,
    },
  ],
};

const fieldSample = {
  documentToken: "doc-1",
  sampleSeq: 3,
  targetToken: "field-1",
  mode: "mirrored",
  inputType: "text",
  inputMode: null,
  enterKeyHint: null,
  autocapitalize: null,
  autocorrect: null,
  spellcheck: null,
  multiline: false,
  text: "x",
  windowStart: 0,
  selectionStart: 1,
  selectionEnd: 1,
  composingStart: null,
  composingEnd: null,
  rect: null,
  caret: null,
} as const;

describe("browser.sessions@2.9 native browser contract", () => {
  it("registers 2.9 and freezes the released 2.8 wire line", () => {
    const line = hostStreamRpcRegistry["browser.sessions"][2];
    expect(line.latestMinor).toBe(11);
    expect(line.versions[8]?.contract).toBe(browserSessionsV28);
    expect(line.versions[9]?.contract).toBe(browserSessionsV29);
    expect(browserSessionsV29.schemaVersion).toEqual({ major: 2, minor: 9 });
  });

  it("lifts agentDriven inventory and strips it when projecting a snapshot to 2.8", () => {
    const snapshot = {
      kind: "snapshot",
      hasBinaryPayload: false,
      sessions: [session],
    } as const;
    expect(
      browserSessionsV28.serverFrameSchema.safeParse(snapshot).success,
    ).toBe(false);
    expect(browserSessionsV29.serverFrameSchema.parse(snapshot)).toEqual(
      snapshot,
    );

    const projected = projectBrowserSessionsServerFrameToV28(
      browserSessionsV29.serverFrameSchema.parse(snapshot),
    );
    expect(projected).toEqual({
      ...snapshot,
      sessions: [
        {
          ...session,
          tabs: [
            {
              tabId: "tab-1",
              url: "https://example.com",
              originTier: "external",
              status: "ready",
              title: "Example",
              viewed: false,
              drivenBy: [],
              boundWindowId: null,
              nativePlacement: null,
            },
          ],
        },
      ],
    });
    expect(
      browserSessionsV28.serverFrameSchema.safeParse(projected).success,
    ).toBe(true);
  });

  it("gates touch shape state and desktop viewport flags to 2.9", () => {
    const report = {
      kind: "reportViewport",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      viewerId: "viewer-1",
      claim: false,
      width: 390,
      height: 844,
      dpr: 3,
      touch: true,
    } as const;
    expect(browserSessionsV28.clientFrameSchema.safeParse(report).success).toBe(
      false,
    );
    expect(browserSessionsV29.clientFrameSchema.parse(report)).toEqual(report);
    expect(
      projectBrowserSessionsClientFrameToV28(
        browserSessionsV29.clientFrameSchema.parse(report),
      ),
    ).toEqual({
      kind: "reportViewport",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      viewerId: "viewer-1",
      claim: false,
      width: 390,
      height: 844,
      dpr: 3,
    });

    const state = {
      kind: "viewportState",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      intent: { mode: "fit" },
      applied: { width: 390, height: 844, dpr: 3 },
      revision: 2,
      source: "user",
      fitOwnerId: "viewer-1",
      touch: true,
    } as const;
    expect(browserSessionsV28.serverFrameSchema.safeParse(state).success).toBe(
      false,
    );
    expect(
      projectBrowserSessionsServerFrameToV28(
        browserSessionsV29.serverFrameSchema.parse(state),
      ),
    ).toEqual({
      kind: "viewportState",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      intent: { mode: "fit" },
      applied: { width: 390, height: 844, dpr: 3 },
      revision: 2,
      source: "user",
      fitOwnerId: "viewer-1",
    });

    const desktopViewport = {
      kind: "electronViewportRequest",
      hasBinaryPayload: false,
      requestId: "viewport-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      revision: 3,
      intent: { mode: "fit" },
      geometry: { width: 390, height: 844, dpr: 3 },
      touch: true,
      remoteHolder: true,
    } as const;
    const liveDesktopViewport = {
      ...desktopViewport,
      phoneDensity: true,
    } as const;
    expect(
      browserSessionsV28.serverFrameSchema.safeParse(desktopViewport).success,
    ).toBe(false);
    expect(browserSessionsV29.serverFrameSchema.parse(desktopViewport)).toEqual(
      desktopViewport,
    );
    expect(browserSessionsServerFrameSchema.parse(liveDesktopViewport)).toEqual(
      liveDesktopViewport,
    );
    expect(
      projectBrowserSessionsServerFrameToV28(
        browserSessionsServerFrameSchema.parse(liveDesktopViewport),
      ),
    ).toEqual({
      kind: "electronViewportRequest",
      hasBinaryPayload: false,
      requestId: "viewport-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      revision: 3,
      intent: { mode: "fit" },
      geometry: { width: 390, height: 844, dpr: 3 },
    });
  });

  it("drops ownership control frames for 2.8 and keeps them on 2.9", () => {
    for (const kind of ["takeOverTab", "releaseTab"] as const) {
      const frame = {
        kind,
        hasBinaryPayload: false,
        sessionId: "session-1",
        tabId: "tab-1",
        viewerId: "viewer-1",
      } as const;
      expect(
        browserSessionsV28.clientFrameSchema.safeParse(frame).success,
      ).toBe(false);
      expect(browserSessionsV29.clientFrameSchema.parse(frame)).toEqual(frame);
      expect(
        projectBrowserSessionsClientFrameToV28(
          browserSessionsV29.clientFrameSchema.parse(frame),
        ),
      ).toBeNull();
    }
  });

  it("accepts retryCrashedTab only on 2.9 and with a nonempty viewer identity", () => {
    const frame = {
      kind: "retryCrashedTab",
      hasBinaryPayload: false,
      requestId: "retry-1",
      sessionId: "session-1",
      tabId: "tab-1",
      viewerId: "viewer-1",
    } as const;

    expect(browserSessionsV29.clientFrameSchema.parse(frame)).toEqual(frame);
    expect(browserSessionsV28.clientFrameSchema.safeParse(frame).success).toBe(
      false,
    );
    expect(
      projectBrowserSessionsClientFrameToV28(
        browserSessionsV29.clientFrameSchema.parse(frame),
      ),
    ).toBeNull();
    expect(
      browserSessionsV29.clientFrameSchema.safeParse({
        ...frame,
        viewerId: "",
      }).success,
    ).toBe(false);
    expect(
      browserSessionsV29.clientFrameSchema.safeParse({
        ...frame,
        extra: true,
      }).success,
    ).toBe(false);
  });

  it("keeps curated CDP field edits and acknowledgements off the 2.8 wire", () => {
    for (const operation of [
      {
        kind: "edit",
        documentToken: "doc-1",
        targetToken: "field-1",
        deleteBefore: 1,
        deleteAfter: 0,
        replaceComposing: false,
        expectedSelection: null,
        text: "x",
        composing: false,
      },
      {
        kind: "select",
        documentToken: "doc-1",
        targetToken: "field-1",
        selectionStart: 1,
        selectionEnd: 2,
      },
    ] as const) {
      const commandFrame = {
        kind: "cdpRequest",
        hasBinaryPayload: false,
        requestId: "cdp-1",
        tabId: "tab-1",
        registrationId: "registration-1",
        target: { kind: "root" },
        command: { kind: "cdpApplyTextEdit", operation },
      } as const;
      expect(
        browserSessionsV28.serverFrameSchema.safeParse(commandFrame).success,
      ).toBe(false);
      expect(browserSessionsServerFrameSchema.parse(commandFrame)).toEqual(
        commandFrame,
      );
      expect(
        projectBrowserSessionsServerFrameToV28(
          browserSessionsServerFrameSchema.parse(commandFrame),
        ),
      ).toBeNull();

      const resultFrame = {
        kind: "cdpResult",
        hasBinaryPayload: false,
        requestId: "cdp-1",
        result: {
          kind: "cdpApplyTextEdit",
          ok: true,
          outcome: operation.kind === "edit" ? "applied" : "target-changed",
          sample: operation.kind === "edit" ? fieldSample : null,
        },
      } as const;
      expect(
        browserSessionsV28.clientFrameSchema.safeParse(resultFrame).success,
      ).toBe(false);
      expect(browserSessionsClientFrameSchema.parse(resultFrame)).toEqual(
        resultFrame,
      );
      expect(
        projectBrowserSessionsClientFrameToV28(
          browserSessionsClientFrameSchema.parse(resultFrame),
        ),
      ).toBeNull();

      if (operation.kind === "edit") {
        expect(
          browserSessionsClientFrameSchema.safeParse({
            kind: "cdpResult",
            hasBinaryPayload: false,
            requestId: "cdp-1",
            result: {
              kind: "cdpApplyTextEdit",
              ok: true,
              outcome: "applied",
            },
          }).success,
        ).toBe(false);
      }
    }
  });

  it("accepts only the strict read operation and withholds it from 2.8", () => {
    const commandFrame = {
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId: "cdp-read-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      target: { kind: "root" },
      command: {
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "read",
          documentToken: "doc-1",
          targetToken: "field-1",
        },
      },
    } as const;

    const parsed = browserSessionsServerFrameSchema.parse(commandFrame);
    expect(parsed).toEqual(commandFrame);
    expect(
      browserSessionsV28.serverFrameSchema.safeParse(commandFrame).success,
    ).toBe(false);
    expect(projectBrowserSessionsServerFrameToV28(parsed)).toBeNull();

    for (const operation of [
      {
        kind: "read",
        documentToken: "doc-1",
        targetToken: "field-1",
        selectionStart: 1,
      },
      {
        kind: "read",
        documentToken: "doc-1",
        targetToken: "field-1",
        text: "mutation",
      },
      {
        kind: "read",
        documentToken: "doc-1",
        targetToken: "field-1",
        deleteBefore: 1,
      },
    ]) {
      expect(
        browserSessionsServerFrameSchema.safeParse({
          ...commandFrame,
          command: { kind: "cdpApplyTextEdit", operation },
        }).success,
      ).toBe(false);
    }
  });

  it("accepts compositionNotSent only as true on a target-changed 2.9 result", () => {
    const resultFrame = {
      kind: "cdpResult",
      hasBinaryPayload: false,
      requestId: "cdp-composition-1",
      result: {
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "target-changed",
        sample: fieldSample,
        compositionNotSent: true,
      },
    } as const;

    const parsed = browserSessionsClientFrameSchema.parse(resultFrame);
    expect(parsed).toEqual(resultFrame);
    expect(browserSessionsV29.clientFrameSchema.parse(resultFrame)).toEqual(
      resultFrame,
    );
    expect(
      browserSessionsV28.clientFrameSchema.safeParse(resultFrame).success,
    ).toBe(false);
    expect(projectBrowserSessionsClientFrameToV28(parsed)).toBeNull();

    for (const invalidResult of [
      {
        ...resultFrame.result,
        compositionNotSent: false,
      },
      {
        ...resultFrame.result,
        outcome: "applied",
      },
      {
        kind: "cdpApplyTextEdit",
        ok: false,
        error: { kind: "cdp_error", message: "refused", code: null },
        compositionNotSent: true,
      },
    ]) {
      expect(
        browserSessionsClientFrameSchema.safeParse({
          ...resultFrame,
          result: invalidResult,
        }).success,
      ).toBe(false);
    }

    const validTouchResult = {
      kind: "cdpResult",
      hasBinaryPayload: false,
      requestId: "cdp-touch-1",
      result: { kind: "cdpDispatchTouchEvent", ok: true },
    } as const;
    expect(
      browserSessionsV29.clientFrameSchema.parse(validTouchResult),
    ).toEqual(validTouchResult);
    expect(
      browserSessionsV29.clientFrameSchema.safeParse({
        ...validTouchResult,
        result: { ...validTouchResult.result, compositionNotSent: true },
      }).success,
    ).toBe(false);
  });
});

describe("browser.sessions@2.10 shared agent input", () => {
  it("registers 2.10 over 2.9's frames and names the minor the apps gate on", () => {
    const line = hostStreamRpcRegistry["browser.sessions"][2];
    expect(BROWSER_SESSIONS_SHARED_AGENT_INPUT_MINOR).toBe(10);
    expect(line.versions[10]?.contract).toBe(browserSessionsV210);
    expect(browserSessionsV210.schemaVersion).toEqual({ major: 2, minor: 10 });
    expect(browserSessionsV210.serverFrameSchema).toBe(
      browserSessionsV29.serverFrameSchema,
    );
    expect(browserSessionsV210.clientFrameSchema).toBe(
      browserSessionsV29.clientFrameSchema,
    );
  });
});

describe("browser.sessions@2.11 phone density", () => {
  it("registers 2.11 as latestMinor with phoneDensity required only on 2.11", () => {
    const line = hostStreamRpcRegistry["browser.sessions"][2];
    expect(BROWSER_SESSIONS_PHONE_DENSITY_MINOR).toBe(11);
    expect(line.latestMinor).toBe(11);
    expect(line.versions[11]?.contract).toBe(browserSessionsV211);
    expect(browserSessionsV211.schemaVersion).toEqual({ major: 2, minor: 11 });
    expect(browserSessionsV210.serverFrameSchema).toBe(
      browserSessionsServerFrameV210Schema,
    );

    const baseViewportRequest = {
      kind: "electronViewportRequest",
      hasBinaryPayload: false,
      requestId: "viewport-211",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      revision: 4,
      intent: { mode: "fit" },
      geometry: { width: 390, height: 844, dpr: 2.509915 },
      touch: true,
      remoteHolder: true,
    } as const;
    const densityViewportRequest = {
      ...baseViewportRequest,
      phoneDensity: true,
    } as const;

    expect(
      browserSessionsV211.serverFrameSchema.safeParse(baseViewportRequest)
        .success,
    ).toBe(false);
    expect(
      browserSessionsV211.serverFrameSchema.parse(densityViewportRequest),
    ).toEqual(densityViewportRequest);

    expect(
      browserSessionsV210.serverFrameSchema.parse(baseViewportRequest),
    ).toEqual(baseViewportRequest);
    expect(
      browserSessionsV210.serverFrameSchema.safeParse(densityViewportRequest)
        .success,
    ).toBe(false);
    expect(
      browserSessionsServerFrameV210Schema.safeParse({
        ...baseViewportRequest,
        phoneDensity: false,
      }).success,
    ).toBe(false);
  });

  it("projects phoneDensity out for 2.10 while keeping touch/remoteHolder, and strips all three for 2.8", () => {
    const parsed = browserSessionsV211.serverFrameSchema.parse({
      kind: "electronViewportRequest",
      hasBinaryPayload: false,
      requestId: "viewport-project",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      revision: 5,
      intent: { mode: "fit" },
      geometry: { width: 390, height: 844, dpr: 2.5 },
      touch: true,
      remoteHolder: true,
      phoneDensity: true,
    });

    const v210Projected = projectBrowserSessionsServerFrameToV210(parsed);
    expect(v210Projected).not.toBeNull();
    if (v210Projected === null) {
      throw new Error("expected electronViewportRequest to project to 2.10");
    }
    expect(v210Projected).toEqual({
      kind: "electronViewportRequest",
      hasBinaryPayload: false,
      requestId: "viewport-project",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      revision: 5,
      intent: { mode: "fit" },
      geometry: { width: 390, height: 844, dpr: 2.5 },
      touch: true,
      remoteHolder: true,
    });
    expect("phoneDensity" in v210Projected).toBe(false);
    expect(browserSessionsServerFrameV210Schema.parse(v210Projected)).toEqual(
      v210Projected,
    );

    const v28Projected = projectBrowserSessionsServerFrameToV28(parsed);
    expect(v28Projected).toEqual({
      kind: "electronViewportRequest",
      hasBinaryPayload: false,
      requestId: "viewport-project",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      revision: 5,
      intent: { mode: "fit" },
      geometry: { width: 390, height: 844, dpr: 2.5 },
    });
    expect(v28Projected !== null && "phoneDensity" in v28Projected).toBe(false);
    expect(v28Projected !== null && "touch" in v28Projected).toBe(false);
    expect(v28Projected !== null && "remoteHolder" in v28Projected).toBe(false);
  });
});
