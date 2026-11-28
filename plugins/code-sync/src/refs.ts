export function refKey(id: string) {
  const key = id.slice(id.lastIndexOf(":") + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error("Invalid thread or turn ID.");
  return key;
}

export function setAsideRefs(threadId: string) {
  return `refs/tokamak/threads/${refKey(threadId)}/set-aside/`;
}
