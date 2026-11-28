import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, readdir, rename, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { authCaller, isFailure } from "../../node_modules/@tokamak/sdk/src/index.ts";
import { agentHarness, build, workspace } from "../fake-agent/harness.mjs";

const h = await agentHarness({ binary: process.argv[2], name: "code-sync" });
const { ai, chat } = h.api;
const agentId = "fake-agent";
const { api: sync } = await import("../../plugins/code-sync/src/server/_generated/api.ts");
// Each Runner gives its plugins its own data folder; read it from the first copy.
let dataA;
let dataB;
const dataOf = (path) => path.slice(0, path.indexOf("/code-sync/copies/"));
let scenarios = 0;

try {
  for (const id of ["code", "code-sync"]) {
    const source = join(workspace, "plugins", id);
    build(source);
    await cp(join(source, "dist"), join(h.plugins, id), { recursive: true });
  }
  const address = await h.serve("shared", { shared: true });
  const owner = await h.connect(address, { token: h.ownerToken, local: true });
  const ari = await h.signInMember(address, "Ari");
  const member = await h.connect(address, { token: ari.key, local: true });

  const project = await fixture("project");
  const { args, copy } = await getTheCode(owner, member, project);
  await secondDevice(address, member, args, copy);
  await nothingExtraWritten(copy.path, project);
  await turnInTheCopy(owner, member, args, project.folder, copy.path);
  await failures(owner, member, project, args);
  await adopt(owner, member, project);
  await hookNeverBlocks(owner, member);
  console.log(`code sync: ${scenarios} cases passed`);
} finally {
  await h.close();
}

function pass(label) {
  scenarios += 1;
  console.log(`code sync: ${label}`);
}

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

async function commit(folder, contents) {
  await writeFile(join(folder, "project.txt"), contents);
  git(folder, "add", "project.txt");
  git(folder, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Set project contents");
  return git(folder, "rev-parse", "HEAD").trim();
}

async function fixture(name) {
  const remote = join(h.scratch, name + ".git");
  const folder = join(h.scratch, name + "-owner");
  git(h.scratch, "init", "--bare", "--initial-branch=main", remote);
  git(h.scratch, "clone", "--quiet", remote, folder);
  const sha = await commit(folder, "At the thread's base\n");
  git(folder, "push", "--quiet", "-u", "origin", "main");
  // The copy needs branches from the clone, but no extra refs.
  git(folder, "tag", "v1");
  git(folder, "push", "--quiet", "origin", "tag", "v1");
  return { remote, folder, sha };
}

async function start(owner, path) {
  return owner.mutation(chat.threads.start, { text: "Work on the project", folder: { kind: "chosen", path } });
}

function failed(value, kind) {
  assert.ok(isFailure(value), `expected ${kind}, got ${JSON.stringify(value)}`);
  assert.equal(value.kind, kind, `expected ${kind}: ${JSON.stringify(value)}`);
  assert.ok(value.data.message, `${kind} should have a message for the window`);
  return value.data;
}

function copyParent(args, data = dataA) {
  return join(data, "code-sync", "copies", args.threadId.split(":").at(-1));
}

async function getTheCode(owner, member, project) {
  const { threadId } = await start(owner, project.folder);
  const args = { threadId };
  failed(await member.action(sync.base.record, args), "NotCreator");
  failed(await member.mutation(sync.bases.record, { ...args, state: { kind: "noGit" } }), "NotCreator");
  failed(await member.action(sync.copies.get, args), "NoBase");
  const availability = h.watch(member, ai.turns.canRun, args);
  await availability.until("member cannot run without a copy", (value) => value === false);
  const base = { kind: "remote", remote: project.remote, commit: project.sha, branch: "main" };
  assert.deepEqual(await owner.action(sync.base.record, args), base, "record the creator's actual folder through Chat");
  assert.deepEqual(await member.query(sync.bases.get, args), base, "thread members can read the base");
  assert.deepEqual(
    await owner.mutation(sync.bases.record, { ...args, state: { ...base, commit: "a".repeat(40) } }),
    base, "an existing remote base wins",
  );
  failed(await member.mutation(sync.copies.record, { ...args, path: "relative", adopted: false }), "NotAFolder");
  const copy = await member.action(sync.copies.get, args);
  assert.ok(copy.path.includes("/code-sync/copies/"), `copy is in the device's data folder: ${copy.path}`);
  dataA = dataOf(copy.path);
  assert.ok(dataA.startsWith(h.scratch + "/window-"), `the data folder is the member's Runner's: ${dataA}`);
  assert.deepEqual(copy, { path: join(copyParent(args), "project"), version: 0, adopted: false }, "clone belongs to this device");
  assert.equal(git(copy.path, "rev-parse", "HEAD").trim(), project.sha, "copy starts at the base commit");
  assert.deepEqual(await readFile(join(copy.path, "project.txt")), await readFile(join(project.folder, "project.txt")), "copy bytes match the base");
  assert.deepEqual(await member.query(sync.copies.mine, args), copy, "copy is registered to this caller");
  assert.deepEqual(await member.query(chat.folders.callerFolder, args), { kind: "member", path: copy.path }, "Chat finds the registered copy");
  await availability.until("registering a copy enables the turn", (value) => value === true);
  pass("member gets the code; Chat supplies the copy and ai enables turns");
  return { args, copy };
}

async function secondDevice(address, member, args, first) {
  const signedIn = await fetch(new URL("/auth/sign-in", address.replace(/^ws:/, "http:")), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      method: "basic-auth",
      fields: { usernameOrEmail: "Ari", password: "member's own password" },
      deviceName: "Second device",
    }),
  });
  assert.equal(signedIn.status, 200, "Ari can sign in on a second device");
  const { key } = await signedIn.json();
  const second = await h.connect(address, { token: key, local: true });
  const [identityA, identityB] = await Promise.all([member.query(authCaller, {}), second.query(authCaller, {})]);
  assert.equal(identityA.user.id, identityB.user.id, "both devices are signed in as Ari");
  assert.notEqual(identityA.device.id, identityB.device.id, "each device has its own identity");
  assert.equal(await second.query(sync.copies.mine, args), null, "the second device cannot use the first device's row");
  const copy = await second.action(sync.copies.get, args);
  dataB = dataOf(copy.path);
  assert.notEqual(dataB, dataA, "the second device has its own data folder");
  assert.deepEqual(copy, { ...first, path: join(copyParent(args, dataB), "project") }, "second device gets an independent copy");
  assert.deepEqual(await second.query(sync.copies.mine, args), copy, "second device has its own row");
  assert.deepEqual(await member.query(sync.copies.mine, args), first, "first device's row is unchanged");
  assert.deepEqual(await member.action(sync.copies.get, args), first, "getting the code again returns the existing copy");
  await rename(copy.path, join(dataB, "moved-copy"));
  assert.deepEqual(await second.action(sync.copies.get, args), copy, "a missing copy is cloned again");
  assert.equal(git(copy.path, "rev-parse", "HEAD"), git(first.path, "rev-parse", "HEAD"), "recreated copy is at the original base");
  pass("second device has its own row; repeat and missing-folder recovery work");
}

async function nothingExtraWritten(path, project) {
  assert.equal(git(path, "status", "--porcelain", "--ignored"), "", "fresh copy has no changed or ignored files");
  assert.deepEqual((await readdir(path)).sort(), [".git", "project.txt"], "no marker files are added to the worktree");
  const refs = git(path, "for-each-ref", "--format=%(refname)").trim().split("\n");
  assert.ok(refs.every((ref) => /^refs\/(heads|remotes|tokamak)\//.test(ref)), `only clone and Tokamak refs are allowed: ${refs}`);
  assert.equal(git(path, "rev-parse", "HEAD").trim(), project.sha, "HEAD points to the base");
  assert.equal(git(path, "branch", "--show-current"), "", "the copy is detached");
  pass("the clone writes only project files and Git data");
}

async function turnInTheCopy(owner, member, args, ownerFolder, copy) {
  const messageId = await member.mutation(chat.messages.post, { ...args, text: "Edit in my project" });
  const folder = await member.action(chat.folders.resolve, args);
  assert.equal(folder, copy, "Chat resolves the member's copy for a turn");
  const running = member.action(ai.run.turn, { ...args, messageId, folder, agentId, model: "edit" });
  const [turn] = await h.watch(owner, ai.turns.list, args)
    .until("member's turn starts", (rows) => rows[0]?.state === "running");
  assert.equal(turn.messageId, messageId, "the member's message starts the turn");
  await h.waitFor(copy, "agent.txt");
  assert.equal(await readFile(join(copy, "agent.txt"), "utf8"), "written by the agent\n", "agent wrote in the copy");
  await assert.rejects(stat(join(ownerFolder, "agent.txt")), { code: "ENOENT" }, "agent did not write in the owner's folder");
  await h.gate(copy, "go");
  assert.equal((await running).state, "done", "member's turn completes");
  pass("member turns write in the copy");
}

async function failures(owner, member, project, original) {
  failed(await owner.action(sync.copies.get, original), "IsCreator");
  failed(await owner.mutation(sync.copies.record, { ...original, path: project.folder, adopted: true }), "IsCreator");
  const alone = await h.folder("no-remote");
  git(alone, "init", "--quiet");
  await commit(alone, "No remote\n");
  const { threadId } = await start(owner, alone);
  const args = { threadId };
  assert.deepEqual(await owner.action(sync.base.record, args), { kind: "noRemote" }, "record Git without a remote");
  failed(await member.action(sync.copies.get, args), "NoRemote");
  failed(await member.mutation(sync.copies.record, { ...args, path: alone, adopted: false }), "NoBase");
  git(alone, "remote", "add", "origin", project.remote);
  assert.equal((await owner.action(sync.base.record, args)).kind, "remote", "a creator can add a remote later");
  await owner.mutation(chat.threads.remove, args);
  assert.equal(await member.query(sync.bases.get, args), null, "base is unreadable after deleting the thread");

  const gone = await fixture("gone");
  await rename(gone.remote, gone.remote + ".moved");
  const unreachable = await start(owner, gone.folder);
  await owner.action(sync.base.record, { threadId: unreachable.threadId });
  const error = failed(await member.action(sync.copies.get, { threadId: unreachable.threadId }), "RemoteUnreachable");
  assert.equal(error.remote, gone.remote, "remote failure names the remote");
  assert.match(error.message, /fatal:.*does not exist/, "remote failure contains Git's last stderr line");
  assert.deepEqual(await readdir(copyParent(unreachable)), [], "clone failure leaves neither final nor temporary folders");

  const unpushed = await fixture("unpushed");
  const sha = await commit(unpushed.folder, "Work that has not been pushed\n");
  const missing = await start(owner, unpushed.folder);
  await owner.action(sync.base.record, { threadId: missing.threadId });
  const notPushed = failed(await member.action(sync.copies.get, { threadId: missing.threadId }), "BaseNotPushed");
  assert.match(notPushed.message, /creator has to push/, "the creator is told how to make the base available");
  assert.ok(notPushed.message.includes(sha.slice(0, 8)), "the message names the missing commit");
  assert.deepEqual(await readdir(copyParent(missing)), [], "missing base leaves neither final nor temporary folders");
  pass("missing base, no remote, unreachable remote, unpushed commit and creator failures stay distinct");
}

async function adopt(owner, member, project) {
  const target = join(h.scratch, "adopt-me");
  const dirty = join(h.scratch, "dirty-clone");
  const unrelated = await fixture("unrelated");
  for (const path of [target, dirty]) git(h.scratch, "clone", "--quiet", project.remote, path);
  const alias = join(h.scratch, "remote-alias");
  await symlink(project.remote, alias);
  git(target, "remote", "set-url", "origin", alias);
  const nested = join(target, "nested");
  await mkdir(nested);
  await writeFile(join(dirty, "project.txt"), "Keep my changes\n");

  const sha = await commit(project.folder, "New base: the existing clone must fetch it\n");
  git(project.folder, "push", "--quiet");
  assert.notEqual(git(target, "rev-parse", "HEAD").trim(), sha, "the matching clone starts behind the thread base");
  const { threadId } = await start(owner, project.folder);
  const args = { threadId };
  assert.equal((await owner.action(sync.base.record, args)).commit, sha, "this thread uses the newer commit");

  const adoptPath = (path) => member.action(sync.copies.get, { ...args, path });
  failed(await adoptPath("relative"), "NotAFolder");
  failed(await adoptPath(nested), "NotAClone");
  const otherHead = git(unrelated.folder, "rev-parse", "HEAD");
  const otherFiles = await readFile(join(unrelated.folder, "project.txt"));
  failed(await adoptPath(unrelated.folder), "OtherProject");
  assert.equal(git(unrelated.folder, "rev-parse", "HEAD"), otherHead, "refused clone's HEAD is untouched");
  assert.deepEqual(await readFile(join(unrelated.folder, "project.txt")), otherFiles, "refused clone's files are untouched");
  failed(await adoptPath(dirty), "NotClean");
  assert.equal(await readFile(join(dirty, "project.txt"), "utf8"), "Keep my changes\n", "dirty clone keeps its changes");

  const copy = { path: target, adopted: true, version: 0 };
  assert.deepEqual(await adoptPath(target), copy, "a matching remote via a symlink can be adopted");
  assert.deepEqual(await member.query(sync.copies.mine, args), copy, "adoption is recorded on this device");
  assert.equal(git(target, "rev-parse", "HEAD").trim(), sha, "the matching clone fetches and checks out the missing base");
  assert.equal(git(target, "branch", "--show-current"), "", "the adopted copy is detached");
  pass("adoption verifies the project and cleanliness, fetches the base and records the chosen clone");
}

async function hookNeverBlocks(owner, member) {
  const folder = await h.folder("not-git");
  const { threadId, messageId } = await start(owner, folder);
  const args = { threadId };
  assert.equal(await member.query(sync.bases.get, args), null, "no base is written before a creator action or turn");
  // The echo replay waits for this file; it is there from the start so the turn runs through.
  await writeFile(join(folder, "go"), "");
  const turn = await owner.action(ai.run.turn, { ...args, messageId, folder, agentId, model: "echo" });
  const rows = turn.state === "done" ? [] : await owner.query(ai.turns.list, args);
  assert.equal(turn.state, "done", `a non-Git folder does not block the creator's turn: ${JSON.stringify(rows)}`);
  assert.deepEqual(await member.query(sync.bases.get, args), { kind: "noGit" }, "the before hook records a non-Git base");
  failed(await member.action(sync.copies.get, args), "NoGit");
  pass("the creator's before hook records no Git without blocking the turn");
}
