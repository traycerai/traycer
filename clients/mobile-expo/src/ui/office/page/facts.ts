import {
  EMPTY_COMM_GRAPH_SNAPSHOT,
  mergeCommGraphEvents,
  type CommGraphSnapshot,
} from "@/lib/comm-graph/comm-graph-events";
import { linkTo, value } from "../../tools/page/host";
import type { Command, OfficeFacts, PageEvent, PageOptions } from "./protocol";

export const options = window.appPage.options as PageOptions;

export const { post, onCommand } = linkTo<Command, PageEvent>();

export const facts = value<OfficeFacts>({
  agents: [],
  looks: {},
  activity: {},
  flags: [],
  hostNames: {},
});

export const log = value<CommGraphSnapshot>(EMPTY_COMM_GRAPH_SNAPSHOT);

onCommand((command) => {
  if (command.type === "facts") facts.set(command.facts);
  else if (command.type === "log")
    log.set({
      ...command.log,
      events: command.fresh
        ? command.log.events
        : mergeCommGraphEvents([log.get().events, command.log.events]),
    });
});
