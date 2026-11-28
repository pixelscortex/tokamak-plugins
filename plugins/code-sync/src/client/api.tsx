import { attach, useClient } from "@tokamak/sdk/client";
import * as chat from "plugin:chat/client";
import { listenForVersions } from "./lib/catch-up";

function CatchUpListener() {
  listenForVersions(useClient());
  return null;
}

export const CatchUp = attach(chat.find("Header"), CatchUpListener);
