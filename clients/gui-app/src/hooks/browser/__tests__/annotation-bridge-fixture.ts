import { vi, type Mock } from "vitest";

import type { BrowserAnnotationAttachedIpcEvent } from "@traycer-clients/shared/platform/browser-annotation";
import type { BrowserViewBridge } from "@traycer-clients/shared/platform/browser-view";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

export interface AnnotationBridgeFixture {
  readonly browserView: BrowserViewBridge;
  readonly attachedHandlers: Array<
    (change: BrowserAnnotationAttachedIpcEvent) => void
  >;
  readonly report: BrowserViewBridge["reportAnnotationAttachResult"];
  readonly start: Mock<BrowserViewBridge["startAnnotation"]>;
  readonly setTargets: Mock<BrowserViewBridge["setAnnotationTargetChatLabel"]>;
}

/**
 * The annotation half of the browser bridge, recording what the renderer asks
 * of the page layer. Every other bridge method answers nothing.
 */
export function createAnnotationBridge(): AnnotationBridgeFixture {
  const attachedHandlers: Array<
    (change: BrowserAnnotationAttachedIpcEvent) => void
  > = [];
  const report = vi.fn<BrowserViewBridge["reportAnnotationAttachResult"]>(() =>
    Promise.resolve(),
  );
  const start = vi.fn<BrowserViewBridge["startAnnotation"]>(() =>
    Promise.resolve({ ok: true }),
  );
  const setTargets = vi.fn<BrowserViewBridge["setAnnotationTargetChatLabel"]>(
    () => Promise.resolve(),
  );
  const browserView = Object.assign(createFakeRunnerHost({}), {
    browserView: new Proxy<Record<string, unknown>>(
      {
        startAnnotation: start,
        cancelAnnotation: () => Promise.resolve(),
        setAnnotationTargetChatLabel: setTargets,
        reportAnnotationAttachResult: report,
        onAnnotationEvent: () => ({ dispose: () => undefined }),
        onAnnotationAttached: (
          handler: (change: BrowserAnnotationAttachedIpcEvent) => void,
        ) => {
          attachedHandlers.push(handler);
          return { dispose: () => undefined };
        },
      },
      {
        get: (target, property): unknown =>
          typeof property === "string"
            ? (target[property] ?? (() => undefined))
            : undefined,
      },
    ),
  }).browserView;
  return { browserView, attachedHandlers, report, start, setTargets };
}
