import { refKey } from "./pack";

export { refKey };

export function setAsideRefs(threadId: string) {
  return `refs/tokamaq/threads/${refKey(threadId)}/set-aside/`;
}
