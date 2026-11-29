/// <reference types="node" />
import { join } from "node:path";
import type { SetAside, Update } from "./journal";
import { setAsideRefs } from "../refs";
import type { Reason, Side } from "./merge-rule";
import type { RunGit } from "./version-tree";

export async function saveSetAside(
  run: RunGit, { threadId, from, to, startedAt }: Update, scratch: string,
  files: { path: string; reason: Reason; mine: Side }[],
): Promise<SetAside> {
  const env = { GIT_INDEX_FILE: join(scratch, "set-aside-index") };
  await run(["read-tree", from.commit], { env });
  const zero = "0".repeat(from.commit.length);
  await run(["update-index", "-z", "--index-info"], {
    env,
    input: files.map(({ path }) => `0 ${zero}\t${path}\0`).join("") +
      files.flatMap(({ path, mine }) => mine ? [`${mine.mode} ${mine.blob}\t${path}\0`] : []).join(""),
  });
  const [tree] = await run(["write-tree"], { env });
  const paths = files.map(({ path, reason }) => ({ path, reason }));
  const date = `@${Math.floor(startedAt / 1000)} +0000`;
  const [commit] = await run(["commit-tree", tree!, "-p", from.commit, "--no-gpg-sign", "-m",
    "Set aside hand edits\n\n" + paths.map(({ path }) => JSON.stringify(path)).join("\n")], {
    env: {
      GIT_AUTHOR_NAME: "Tokamak", GIT_AUTHOR_EMAIL: "snapshots@tokamak.invalid", GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: "Tokamak", GIT_COMMITTER_EMAIL: "snapshots@tokamak.invalid", GIT_COMMITTER_DATE: date,
    },
  });
  const ref = setAsideRefs(threadId) + to.version;
  await run(["update-ref", "--no-deref", ref, commit!]);
  return { number: to.version, ref, commit: commit!, paths };
}

export async function deleteSetAsideRefs(run: RunGit, threadId: string) {
  const prefix = setAsideRefs(threadId);
  const refs = (await run(["for-each-ref", "--format=%(refname)", prefix])).filter(
    (ref) => ref.startsWith(prefix) && /^[0-9]+$/.test(ref.slice(prefix.length)),
  );
  if (refs.length) await run(["update-ref", "--no-deref", "--stdin"], {
    input: refs.map((ref) => `delete ${ref}\n`).join(""),
  });
}
