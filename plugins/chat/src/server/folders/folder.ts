import { LOCAL_USER, v, type AuthContext, type Infer } from "@tokamaq/sdk";

/** A thread's folder: one the person chose, or ("No folder") an empty one of its own. */
export const folder = v.union(
  v.object({ kind: v.literal("chosen"), path: v.string() }),
  v.object({ kind: v.literal("own"), path: v.optional(v.string()) }),
);
export type Folder = Infer<typeof folder>;

export const isFullPath = (path: string) => /^(?:\/|~(?:\/|$)|[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/.test(path);

/** A stored path belongs to the device that recorded it. Older local threads stay local. */
export function ownsFolder(
  thread: { createdBy?: string; folder?: Folder; folderDevice?: string }, auth: AuthContext,
) {
  if ((thread.createdBy ?? LOCAL_USER) !== auth.user.id) return false;
  if (thread.folder?.path === undefined) return true;
  return thread.folderDevice === undefined ? auth.user.id === LOCAL_USER : thread.folderDevice === auth.device.id;
}
