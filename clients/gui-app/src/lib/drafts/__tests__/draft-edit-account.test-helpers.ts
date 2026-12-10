import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  type BrowserWindow,
  type DraftSurface,
  openBrowserWindow,
} from "./draft-edit-account.fixture";

export const HASH_A = accountBucketHash(ACCOUNT_A);
export const HASH_B = accountBucketHash(ACCOUNT_B);

export async function leaveUnsentByA(surface: DraftSurface): Promise<string> {
  const author = await openBrowserWindow(ACCOUNT_A);
  surface.type(author, "unsent by a");
  const { draftId } = surface.row(author);
  author.close();
  return draftId;
}

export async function mounted(
  surface: DraftSurface,
  account: string,
): Promise<BrowserWindow> {
  const window = await openBrowserWindow(account);
  surface.mount(window);
  await window.connect();
  return window;
}
