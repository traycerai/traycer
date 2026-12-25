/** Keys of a hardware keyboard that a text field does not report. */
import { requireOptionalNativeModule, type NativeModule } from "expo";

declare class HardwareKeys extends NativeModule<{
  onCommandReturn: () => void;
}> {}

/** Absent on Android, and in a build made before the module was added. */
const keys = requireOptionalNativeModule<HardwareKeys>("HardwareKeys");

/** Calls back on Command-Return until the returned function is called. */
export function onCommandReturn(listener: () => void): () => void {
  const subscription = keys?.addListener("onCommandReturn", listener);
  return () => subscription?.remove();
}
