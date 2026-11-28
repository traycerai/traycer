import { describe, expect, it, vi } from "vitest";
import type { Input } from "electron";
import { heldKeyEvents } from "../held-key-events";

function keyInput(
  type: "keyDown" | "keyUp",
  key: string,
  code: string,
  control: boolean,
  alt: boolean,
  meta: boolean,
  location: number,
  isAutoRepeat: boolean,
): Input {
  return {
    type,
    key,
    code,
    isAutoRepeat,
    isComposing: false,
    shift: false,
    control,
    alt,
    meta,
    location,
    modifiers: [],
  };
}

function editedKey(
  key: string,
  code: string,
  shift: boolean,
  control: boolean,
  alt: boolean,
): Input {
  return {
    type: "keyDown",
    key,
    code,
    isAutoRepeat: false,
    isComposing: false,
    shift,
    control,
    alt,
    meta: false,
    location: 0,
    modifiers: [],
  };
}

function editedDown(
  key: string,
  code: string,
  modifiers: number,
  keyCode: number,
  nativeCode: number,
  commands: readonly string[] | null,
  text: string | null,
): Record<string, unknown> {
  const event = cdpKey(
    "rawKeyDown",
    key,
    code,
    modifiers,
    false,
    false,
    0,
    keyCode,
    nativeCode,
    text,
  );
  if (commands !== null) event.commands = commands;
  return event;
}

function cdpKey(
  type: string,
  key: string,
  code: string,
  modifiers: number,
  autoRepeat: boolean,
  isKeypad: boolean,
  location: number,
  keyCode: number | null,
  nativeCode: number | null,
  text: string | null,
): Record<string, unknown> {
  const event: Record<string, unknown> = {
    type,
    key,
    code,
    modifiers,
    autoRepeat,
    isKeypad,
    location,
  };
  if (text !== null) {
    event.text = text;
    event.unmodifiedText = text;
  }
  if (keyCode !== null) event.windowsVirtualKeyCode = keyCode;
  if (nativeCode !== null) event.nativeVirtualKeyCode = nativeCode;
  return event;
}

function withPlatform(
  platform: "linux" | "win32" | "darwin",
  run: () => void,
): void {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  if (descriptor === undefined) {
    throw new Error("process.platform cannot be stubbed");
  }
  Object.defineProperty(process, "platform", {
    configurable: true,
    enumerable: descriptor.enumerable,
    writable: true,
    value: platform,
  });
  try {
    run();
  } finally {
    Object.defineProperty(process, "platform", descriptor);
  }
}

async function withImportedPlatform(
  platform: "linux" | "win32" | "darwin",
  run: (events: typeof heldKeyEvents) => void,
): Promise<void> {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  if (descriptor === undefined) {
    throw new Error("process.platform cannot be stubbed");
  }
  vi.resetModules();
  Object.defineProperty(process, "platform", {
    configurable: true,
    enumerable: descriptor.enumerable,
    writable: true,
    value: platform,
  });
  try {
    const loaded = await import("../held-key-events");
    run(loaded.heldKeyEvents);
  } finally {
    Object.defineProperty(process, "platform", descriptor);
    vi.resetModules();
  }
}

describe("heldKeyEvents", () => {
  it("uses each platform's code for KeyA and omits macOS's zero", () => {
    const input = keyInput(
      "keyDown",
      "a",
      "KeyA",
      false,
      false,
      false,
      0,
      false,
    );
    withPlatform("linux", () => {
      expect(heldKeyEvents(input)).toEqual([
        cdpKey("rawKeyDown", "a", "KeyA", 0, false, false, 0, 0x41, 0x26, "a"),
        cdpKey("char", "a", "KeyA", 0, false, false, 0, 0x41, 0x26, "a"),
      ]);
    });
    withPlatform("win32", () => {
      expect(heldKeyEvents(input)).toEqual([
        cdpKey("rawKeyDown", "a", "KeyA", 0, false, false, 0, 0x41, 0x1e, "a"),
        cdpKey("char", "a", "KeyA", 0, false, false, 0, 0x41, 0x1e, "a"),
      ]);
    });
    withPlatform("darwin", () => {
      expect(heldKeyEvents(input)).toEqual([
        cdpKey("rawKeyDown", "a", "KeyA", 0, false, false, 0, 0x41, null, "a"),
        cdpKey("char", "a", "KeyA", 0, false, false, 0, 0x41, null, "a"),
      ]);
    });
  });

  it("omits the native code when the platform has no such key", () => {
    const input = keyInput(
      "keyDown",
      "PrintScreen",
      "PrintScreen",
      false,
      false,
      false,
      0,
      false,
    );
    withPlatform("linux", () => {
      expect(heldKeyEvents(input)).toEqual([
        cdpKey(
          "rawKeyDown",
          "PrintScreen",
          "PrintScreen",
          0,
          false,
          false,
          0,
          0x2c,
          0x6b,
          null,
        ),
      ]);
    });
    withPlatform("darwin", () => {
      expect(heldKeyEvents(input)).toEqual([
        cdpKey(
          "rawKeyDown",
          "PrintScreen",
          "PrintScreen",
          0,
          false,
          false,
          0,
          0x2c,
          null,
          null,
        ),
      ]);
    });
  });

  it("reads a non-US letter's windows code from the letter and its native code from the key position", () => {
    const input = keyInput(
      "keyDown",
      "a",
      "KeyQ",
      false,
      false,
      false,
      0,
      false,
    );
    withPlatform("linux", () => {
      expect(heldKeyEvents(input)).toEqual([
        cdpKey("rawKeyDown", "a", "KeyQ", 0, false, false, 0, 0x41, 0x18, "a"),
        cdpKey("char", "a", "KeyQ", 0, false, false, 0, 0x41, 0x18, "a"),
      ]);
    });
  });

  it("sends Enter as a carriage return, a keypad key with location cleared, and repeats", () => {
    withPlatform("linux", () => {
      expect(
        heldKeyEvents(
          keyInput("keyDown", "Enter", "Enter", false, false, false, 0, false),
        ),
      ).toEqual([
        cdpKey(
          "rawKeyDown",
          "Enter",
          "Enter",
          0,
          false,
          false,
          0,
          0x0d,
          0x24,
          "\r",
        ),
        cdpKey("char", "Enter", "Enter", 0, false, false, 0, 0x0d, 0x24, "\r"),
      ]);
      expect(
        heldKeyEvents(
          keyInput("keyDown", "5", "Numpad5", false, false, false, 3, false),
        ),
      ).toEqual([
        cdpKey(
          "rawKeyDown",
          "5",
          "Numpad5",
          0,
          false,
          true,
          0,
          0x65,
          0x54,
          "5",
        ),
        cdpKey("char", "5", "Numpad5", 0, false, true, 0, 0x65, 0x54, "5"),
      ]);
      expect(
        heldKeyEvents(
          keyInput("keyDown", "b", "KeyB", false, false, false, 0, true),
        ),
      ).toEqual([
        cdpKey("rawKeyDown", "b", "KeyB", 0, true, false, 0, 0x42, 0x38, "b"),
        cdpKey("char", "b", "KeyB", 0, true, false, 0, 0x42, 0x38, "b"),
      ]);
    });
  });

  it("sends each platform's native code for numpad equal, numpad comma, IntlRo, and IntlYen", () => {
    const keys = [
      {
        key: "=",
        code: "NumpadEqual",
        location: 3,
        isKeypad: true,
        keyCode: null,
        native: { linux: 0x7d, win32: 0x59, darwin: 0x51 },
      },
      {
        key: ",",
        code: "NumpadComma",
        location: 3,
        isKeypad: true,
        keyCode: 0xbc,
        native: { linux: 0x81, win32: 0x7e, darwin: 0x5f },
      },
      {
        key: "\\",
        code: "IntlRo",
        location: 0,
        isKeypad: false,
        keyCode: 0xe2,
        native: { linux: 0x61, win32: 0x73, darwin: 0x5e },
      },
      {
        key: "¥",
        code: "IntlYen",
        location: 0,
        isKeypad: false,
        keyCode: 0xdc,
        native: { linux: 0x84, win32: 0x7d, darwin: 0x5d },
      },
    ];
    for (const platform of ["linux", "win32", "darwin"] as const) {
      withPlatform(platform, () => {
        for (const entry of keys) {
          const down = keyInput(
            "keyDown",
            entry.key,
            entry.code,
            false,
            false,
            false,
            entry.location,
            false,
          );
          expect(heldKeyEvents(down)).toEqual([
            cdpKey(
              "rawKeyDown",
              entry.key,
              entry.code,
              0,
              false,
              entry.isKeypad,
              0,
              entry.keyCode,
              entry.native[platform],
              entry.key,
            ),
            cdpKey(
              "char",
              entry.key,
              entry.code,
              0,
              false,
              entry.isKeypad,
              0,
              entry.keyCode,
              entry.native[platform],
              entry.key,
            ),
          ]);
        }
      });
    }
  });

  it("sends keyUp without text", () => {
    withPlatform("linux", () => {
      expect(
        heldKeyEvents(
          keyInput("keyUp", "a", "KeyA", false, false, false, 0, false),
        ),
      ).toEqual([
        cdpKey("keyUp", "a", "KeyA", 0, false, false, 0, 0x41, 0x26, null),
      ]);
    });
  });

  it("on linux Alt types nothing and Super types", async () => {
    await withImportedPlatform("linux", (events) => {
      expect(
        events(keyInput("keyDown", "a", "KeyA", false, true, false, 0, false)),
      ).toEqual([
        cdpKey("rawKeyDown", "a", "KeyA", 1, false, false, 0, 0x41, 0x26, "a"),
      ]);
      expect(
        events(keyInput("keyDown", "a", "KeyA", false, false, true, 0, false)),
      ).toEqual([
        cdpKey("rawKeyDown", "a", "KeyA", 4, false, false, 0, 0x41, 0x26, "a"),
        cdpKey("char", "a", "KeyA", 4, false, false, 0, 0x41, 0x26, "a"),
      ]);
    });
  });

  it("on windows Alt or Ctrl types nothing and AltGr or the Windows key types", async () => {
    await withImportedPlatform("win32", (events) => {
      expect(
        events(keyInput("keyDown", "a", "KeyA", false, true, false, 0, false)),
      ).toEqual([
        cdpKey("rawKeyDown", "a", "KeyA", 1, false, false, 0, 0x41, 0x1e, "a"),
      ]);
      expect(
        events(keyInput("keyDown", "a", "KeyA", true, false, false, 0, false)),
      ).toEqual([
        cdpKey("rawKeyDown", "a", "KeyA", 2, false, false, 0, 0x41, 0x1e, "a"),
      ]);
      expect(
        events(keyInput("keyDown", "q", "KeyQ", true, true, false, 0, false)),
      ).toEqual([
        cdpKey("rawKeyDown", "q", "KeyQ", 3, false, false, 0, 0x51, 0x10, "q"),
        cdpKey("char", "q", "KeyQ", 3, false, false, 0, 0x51, 0x10, "q"),
      ]);
      expect(
        events(keyInput("keyDown", "a", "KeyA", false, false, true, 0, false)),
      ).toEqual([
        cdpKey("rawKeyDown", "a", "KeyA", 4, false, false, 0, 0x41, 0x1e, "a"),
        cdpKey("char", "a", "KeyA", 4, false, false, 0, 0x41, 0x1e, "a"),
      ]);
    });
  });

  it("on macOS leaves arrow commands Blink moves itself, and names page moves as Chromium does", async () => {
    await withImportedPlatform("darwin", (events) => {
      const arrow = (
        key: string,
        code: string,
        shift: boolean,
        alt: boolean,
        keyCode: number,
        nativeCode: number,
      ): Record<string, unknown>[] => [
        editedDown(
          key,
          code,
          (shift ? 8 : 0) | (alt ? 1 : 0),
          keyCode,
          nativeCode,
          null,
          null,
        ),
      ];
      expect([
        events(editedKey("ArrowLeft", "ArrowLeft", false, false, false)),
        events(editedKey("ArrowRight", "ArrowRight", false, false, false)),
        events(editedKey("ArrowUp", "ArrowUp", false, false, false)),
        events(editedKey("ArrowDown", "ArrowDown", false, false, false)),
        events(editedKey("ArrowLeft", "ArrowLeft", true, false, false)),
        events(editedKey("ArrowRight", "ArrowRight", true, false, false)),
        events(editedKey("ArrowUp", "ArrowUp", true, false, false)),
        events(editedKey("ArrowDown", "ArrowDown", true, false, false)),
        events(editedKey("ArrowLeft", "ArrowLeft", false, false, true)),
        events(editedKey("ArrowRight", "ArrowRight", false, false, true)),
        events(editedKey("ArrowLeft", "ArrowLeft", true, false, true)),
        events(editedKey("ArrowRight", "ArrowRight", true, false, true)),
        events(editedKey("ArrowUp", "ArrowUp", false, false, true)),
        events(editedKey("ArrowDown", "ArrowDown", false, false, true)),
        events(editedKey("PageDown", "PageDown", false, false, true)),
        events(editedKey("PageUp", "PageUp", false, false, true)),
        events(editedKey("v", "KeyV", false, true, false)),
        events(editedKey("v", "KeyV", true, true, false)),
        events(editedKey("PageDown", "PageDown", true, false, false)),
        events(editedKey("PageUp", "PageUp", true, false, false)),
      ]).toEqual([
        arrow("ArrowLeft", "ArrowLeft", false, false, 0x25, 0x7b),
        arrow("ArrowRight", "ArrowRight", false, false, 0x27, 0x7c),
        arrow("ArrowUp", "ArrowUp", false, false, 0x26, 0x7e),
        arrow("ArrowDown", "ArrowDown", false, false, 0x28, 0x7d),
        arrow("ArrowLeft", "ArrowLeft", true, false, 0x25, 0x7b),
        arrow("ArrowRight", "ArrowRight", true, false, 0x27, 0x7c),
        arrow("ArrowUp", "ArrowUp", true, false, 0x26, 0x7e),
        arrow("ArrowDown", "ArrowDown", true, false, 0x28, 0x7d),
        arrow("ArrowLeft", "ArrowLeft", false, true, 0x25, 0x7b),
        arrow("ArrowRight", "ArrowRight", false, true, 0x27, 0x7c),
        arrow("ArrowLeft", "ArrowLeft", true, true, 0x25, 0x7b),
        arrow("ArrowRight", "ArrowRight", true, true, 0x27, 0x7c),
        [
          editedDown(
            "ArrowUp",
            "ArrowUp",
            1,
            0x26,
            0x7e,
            ["moveBackward", "moveToBeginningOfParagraph"],
            null,
          ),
        ],
        [
          editedDown(
            "ArrowDown",
            "ArrowDown",
            1,
            0x28,
            0x7d,
            ["moveForward", "moveToEndOfParagraph"],
            null,
          ),
        ],
        [
          editedDown(
            "PageDown",
            "PageDown",
            1,
            0x22,
            0x79,
            ["MovePageDown"],
            null,
          ),
        ],
        [editedDown("PageUp", "PageUp", 1, 0x21, 0x74, ["MovePageUp"], null)],
        [editedDown("v", "KeyV", 2, 0x56, 0x09, ["MovePageDown"], "v")],
        [
          editedDown(
            "v",
            "KeyV",
            10,
            0x56,
            0x09,
            ["MovePageDownAndModifySelection"],
            "v",
          ),
        ],
        [
          editedDown(
            "PageDown",
            "PageDown",
            8,
            0x22,
            0x79,
            ["MovePageDownAndModifySelection"],
            null,
          ),
        ],
        [
          editedDown(
            "PageUp",
            "PageUp",
            8,
            0x21,
            0x74,
            ["MovePageUpAndModifySelection"],
            null,
          ),
        ],
      ]);
    });
  });

  it("on macOS Command or Ctrl types nothing and Option types", async () => {
    await withImportedPlatform("darwin", (events) => {
      expect(
        events(keyInput("keyDown", "a", "KeyA", false, false, true, 0, false)),
      ).toEqual([
        {
          ...cdpKey(
            "rawKeyDown",
            "a",
            "KeyA",
            4,
            false,
            false,
            0,
            0x41,
            null,
            "a",
          ),
          commands: ["selectAll"],
        },
      ]);
      expect(
        events(keyInput("keyDown", "a", "KeyA", false, true, false, 0, false)),
      ).toEqual([
        cdpKey("rawKeyDown", "a", "KeyA", 1, false, false, 0, 0x41, null, "a"),
        cdpKey("char", "a", "KeyA", 1, false, false, 0, 0x41, null, "a"),
      ]);
      expect(
        events(keyInput("keyDown", "a", "KeyA", true, false, false, 0, false)),
      ).toEqual([
        {
          ...cdpKey(
            "rawKeyDown",
            "a",
            "KeyA",
            2,
            false,
            false,
            0,
            0x41,
            null,
            "a",
          ),
          commands: ["moveToBeginningOfParagraph"],
        },
      ]);
    });
  });
});
