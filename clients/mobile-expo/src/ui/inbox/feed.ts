import type { ComputerClient } from "../../client";
import {
  notificationFeed,
  type NotificationFeed,
} from "../../live/directory/notifications";
import { sampleFeed } from "./sample";

export function feedOf(computer: ComputerClient): NotificationFeed {
  return computer.remote ? notificationFeed(computer) : sampleFeed(computer);
}
