export const PACK_MAX_BYTES = 1_000_000_000;
export const PACK_FIELD = "versions.fileId";

export function refKey(id: string) {
  const key = id.slice(id.lastIndexOf(":") + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error("Invalid thread or turn ID.");
  return key;
}

export function packPrefix(threadId: string) {
  return `threads/${refKey(threadId)}/`;
}

export function packName(turnId: string) {
  return `turn-${refKey(turnId)}.bundle`;
}

export function packPath({ threadId, turnId }: { threadId: string; turnId: string }) {
  return packPrefix(threadId) + packName(turnId);
}
