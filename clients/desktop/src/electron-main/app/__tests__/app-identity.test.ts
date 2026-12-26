import { join } from "node:path";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

const dock = vi.hoisted(() => ({
  pictures: [] as Array<readonly [width: number, height: number]>,
}));

vi.mock("electron", () => ({
  app: {
    getName: () => "Traycer",
    getVersion: () => "1.0.0",
    setAboutPanelOptions: () => undefined,
    dock: {
      setIcon: (image: { readonly size: readonly [number, number] }) => {
        dock.pictures.push(image.size);
      },
    },
  },
  nativeImage: {
    createFromBuffer: (png: Buffer) => ({
      size: [png.readUInt32BE(16), png.readUInt32BE(20)],
      isEmpty: () => false,
    }),
  },
}));
vi.mock("../../../config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../config")>()),
  isDevBuild: false,
}));

import { resolveDesktopConfig } from "../../config/desktop-config";
import { configureAppIdentity } from "../app-identity";

function replaceProcessProperty(name: string, value: string): void {
  const original = Object.getOwnPropertyDescriptor(process, name);
  onTestFinished(() => {
    if (original === undefined) Reflect.deleteProperty(process, name);
    else Object.defineProperty(process, name, original);
  });
  Object.defineProperty(process, name, { configurable: true, value });
}

beforeEach(() => {
  dock.pictures = [];
});

// The start waits while the picture is decoded, so it must be the small one.
it.each([
  { platform: "darwin", pictures: [[512, 512]] },
  { platform: "win32", pictures: [] },
  { platform: "linux", pictures: [] },
])("gives the Dock its shipped picture on $platform: $pictures", async (on) => {
  replaceProcessProperty("platform", on.platform);
  replaceProcessProperty(
    "resourcesPath",
    join(import.meta.dirname, "../../../../resources"),
  );

  await configureAppIdentity(resolveDesktopConfig());

  expect(dock.pictures).toEqual(on.pictures);
});
