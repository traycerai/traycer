/** What `src/native` keeps for an account, forgotten when it leaves. */
import { Networking } from "react-native";
import { onAccountLeft } from "../ui/auth/account-scope";
import { deletePassedFiles } from "./files";

onAccountLeft(() => {
  // The phone keeps the servers' cookies between requests and between launches.
  Networking.clearCookies(() => undefined);
  deletePassedFiles();
});
