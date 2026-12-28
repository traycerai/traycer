import { EventEmitter } from "node:events";
import { expect, it, onTestFinished, vi } from "vitest";

it("waits for a GPU report and follows software fallback and recovery without a theme change", async () => {
  let status = "disabled_software";
  let accelerated = false;
  const app = Object.assign(new EventEmitter(), {
    isReady: () => true,
    getGPUFeatureStatus: () => ({ gpu_compositing: status }),
    isHardwareAccelerationEnabled: () => accelerated,
  });
  vi.doMock("electron", () => ({ app, nativeTheme: new EventEmitter() }));
  vi.doMock("../logger", () => ({ log: {} }));
  onTestFinished(() => {
    vi.doUnmock("electron");
    vi.doUnmock("../logger");
    vi.resetModules();
  });
  const { installAccessibilityThemeForwarder, readAccessibilityTheme } =
    await import("../resilience");
  const reports: boolean[] = [];
  installAccessibilityThemeForwarder((theme) =>
    reports.push(theme.softwareCompositing),
  );
  app.emit("ready");
  expect(readAccessibilityTheme().softwareCompositing).toBe(false);

  app.emit("gpu-info-update");
  expect(readAccessibilityTheme().softwareCompositing).toBe(true);
  accelerated = true;
  app.emit("gpu-info-update");
  accelerated = false;
  status = "unknown";
  app.emit("gpu-info-update");
  status = "disabled_software";
  app.emit("gpu-info-update");
  status = "enabled";
  app.emit("gpu-info-update");

  expect(reports).toEqual([true, false, true, false]);
});
