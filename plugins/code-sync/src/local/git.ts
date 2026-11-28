/// <reference types="node" />
import type { CallerActionContext } from "@tokamak/sdk";

async function lines(stream: AsyncIterable<string>) {
  const output: string[] = [];
  for await (const line of stream) output.push(line);
  return output;
}

/** Run Git in this device's folder without inheriting another Git invocation's environment. */
export async function git(ctx: CallerActionContext, cwd: string, args: string[], signal = ctx.signal) {
  if (signal.aborted) throw new Error("Git cancelled");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name, value]) => !/^GIT_/i.test(name) && value !== undefined),
  );
  const processGit = ctx.proc([
    "git",
    "-c", "core.fsmonitor=false",
    "-c", "core.hooksPath=/dev/null",
    "-c", "core.splitIndex=false",
    "-c", "protocol.ext.allow=never",
    ...args,
  ], { cwd, env: { ...env, LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" } });
  const stop = () => processGit.stop("SIGKILL");
  signal.addEventListener("abort", stop, { once: true });
  try {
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
