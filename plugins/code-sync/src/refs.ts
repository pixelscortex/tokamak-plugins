import { refKey } from "./pack";

export { refKey };

export function setAsideRefs(threadId: string) {
  return `refs/tokamak/threads/${refKey(threadId)}/set-aside/`;
}
