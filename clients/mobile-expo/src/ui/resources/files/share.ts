import { setStringAsync } from "expo-clipboard";
import { File } from "expo-file-system";
import { shareAsync } from "expo-sharing";
import { toast } from "../../parts";
import { storeFile } from "./assets";

export async function copyText(text: string, done: string) {
  try {
    await setStringAsync(text);
    toast({ message: done, tone: "success" });
  } catch {
    toast({ message: "Couldn’t copy.", tone: "error" });
  }
}

/** Apple's viewer: every page, search, markup and printing. */
export async function quickLook(uri: string, title: string) {
  try {
    await new File(uri).preview({ title });
  } catch {
    toast({ message: "Couldn’t open this file.", tone: "error" });
  }
}

/** The system share sheet, which also saves to Files or Photos. */
export async function shareFile(uri: string) {
  try {
    await shareAsync(uri);
  } catch {
    toast({ message: "Couldn’t share this file.", tone: "error" });
  }
}

export async function shareText(name: string, text: string) {
  try {
    await shareAsync(await storeFile(name, text));
  } catch {
    toast({ message: "Couldn’t share this file.", tone: "error" });
  }
}
