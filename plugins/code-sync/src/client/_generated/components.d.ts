// Generated plugin screen search types. Commit this file.
export * from "../api";
import type { ComponentAttributes as A } from "@tokamak/sdk/client";
type Local1 = { readonly client: import("@tokamak/sdk").TokamakClient; readonly threadId: string };
type P1 = Extract<NonNullable<Local1>, object>;
type P2 = Extract<NonNullable<{ readonly threadId: string | undefined }>, object>;
type P3 = Extract<NonNullable<import("plugin:chat/client").MessageProps>, object>;
type P4 = Extract<NonNullable<P3 & { readonly $row: { readonly item: () => import("../lib/thread-versions").SkippedFile; readonly index: () => number } }>, object>;
type P5 = Extract<NonNullable<import("plugin:chat/client").ComposerProps>, object>;
type P6 = Extract<NonNullable<P5 & { readonly $row: { readonly item: () => { number: number; ref: string; paths: ({ path: string; reason: "type" | "overlap" | "deleted" | "binary"; } & {})[]; createdAt: number; }; readonly index: () => number } }>, object>;
type P7 = Extract<NonNullable<import("plugin:chat/client").HeaderProps>, object>;
export declare const find: import("@tokamak/sdk/client").ScreenFind<{
  "Button": [["CopyHint", P1], ["CopyHint", P1], ["SetAsideNotice" | "div", P6]];
  "span": [["NeedsRemote", P2, {"role":"status"}], ["SkippedNotice" | "Collapsible.Root" | "Collapsible.Trigger", P3], ["SkippedNotice" | "Collapsible.Root" | "Collapsible.Panel" | "ul" | "li", P4], ["SetAsideNotice" | "div" | "p", P6], ["SetAsideNotice" | "div", P6, {"role":"alert"}]];
  "Collapsible.Root": P3;
  "Collapsible.Trigger": P3;
  "Collapsible.Panel": P3;
  "ul": [["SkippedNotice" | "Collapsible.Root" | "Collapsible.Panel", P3, {"aria":{"label":"Files not synced"}}]];
  "li": P4;
  "FileName": P4;
  "div": [["SetAsideNotice", P6, {"role":"group","aria":{"label":"Set-aside edit"}}]];
  "p": P6;
  "Chip": P7;
}, {
  "CopyHint": [[never, P1]];
  "NeedsRemote": [[never, P2]];
  "SkippedNotice": [[never, P3]];
  "SetAsideNotice": [[never, P5]];
  "VersionChip": [[never, P7]];
}, A<typeof import("@tokamak/ui"), "Button"|"Collapsible.Root"|"Collapsible.Trigger"|"Collapsible.Panel"|"FileName"|"Chip">>;
