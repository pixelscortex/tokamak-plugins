/// <reference types="node" />
import type { CallerActionContext } from "@tokamaq/sdk";
import { homedir } from "node:os";
import { isFullLocalPath, join, nativePath } from "./paths";

export function folderPath(path: string) {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? homedir();
  const expanded = path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path;
  return isFullLocalPath(expanded) ? nativePath(expanded) : expanded;
}

async function lines(stream: AsyncIterable<string>) {
  const output: string[] = [];
  for await (const line of stream) output.push(line);
  return output;
}

/** Run Git in this device's folder without inheriting another Git invocation's environment. */
export async function git(
  ctx: CallerActionContext, cwd: string, args: string[], signal = ctx.signal,
  options: { env?: Record<string, string>; input?: string } = {},
) {
  if (signal.aborted) throw new Error("Git cancelled");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name, value]) => !/^GIT_/i.test(name) && value !== undefined),
  );
  const writesRefs = args[0] === "update-ref";
  const finishOnCancel = writesRefs || args[0] === "update-index";
  const processGit = ctx.proc([
    "git",
    "-c", "core.fsmonitor=false",
    "-c", "core.hooksPath=/dev/null",
    "-c", "core.splitIndex=false",
    "-c", "core.quotePath=true",
    ...(writesRefs ? ["-c", "core.filesRefLockTimeout=100", "-c", "core.packedRefsTimeout=1000"] : []),
    "-c", "protocol.ext.allow=never",
    ...args,
  ], {
    cwd, finishOnCancel,
    env: { ...env, LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", ...options.env },
  });
  const stop = () => processGit.stop("SIGKILL");
  if (!finishOnCancel) signal.addEventListener("abort", stop, { once: true });
  try {
    if (options.input !== undefined) processGit.write(options.input);
    processGit.closeInput();
    const [out, err, code] = await Promise.all([
      lines(processGit.stdout), lines(processGit.stderr), processGit.exited,
    ]);
    if (signal.aborted) throw new Error("Git cancelled");
    return { out, err, code };
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export function gitError(result: { err: string[] }, fallback: string) {
  return result.err.at(-1) || fallback;
}

export async function isAncestor(
  ctx: CallerActionContext, root: string, from: string, to: string, signal: CallerActionContext["signal"],
) {
  const result = await git(ctx, root, ["merge-base", "--is-ancestor", from, to], signal);
  if (result.code !== 0 && result.code !== 1) throw new Error("Couldn't compare Git commits.");
  return result.code === 0;
}
