import { spawnSync } from "node:child_process";
import { lstat, mkdir, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { allPlugins, buildPlugins, dependencyOrder, pluginsSource, tokamaqCheckout } from "./plugin-build.ts";

type Metadata = {
  id: string;
  name: string;
  version: string;
  description?: string;
  depends?: string[] | Record<string, string>;
};

// Check every entry before handing the tree to tar.
async function checkTree(path: string): Promise<void> {
  const stat = await lstat(path);
  if (stat.isDirectory()) {
    for (const entry of await readdir(path)) await checkTree(join(path, entry));
  } else if (!stat.isFile() || stat.nlink !== 1) {
    throw new Error(`Cannot archive ${path}: expected a regular file or directory.`);
  }
}

async function release() {
  const [folder, flag, tag, ...extra] = process.argv.slice(2);
  if (!folder || folder.startsWith("-") || flag !== "--release" || !tag || tag.startsWith("-") || extra.length) {
    throw new Error("Usage: proto run bun -- scripts/release.ts <output-folder> --release <tag>");
  }

  const checkout = tokamaqCheckout();
  const head = spawnSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" });
  if (head.status !== 0) throw new Error(`Cannot read the Tokamaq commit at ${checkout}.`);
  const plugins = await allPlugins();
  const ordered = dependencyOrder([...plugins.keys()].sort(), plugins);
  if (!ordered.length) throw new Error(`No plugins found in ${pluginsSource}.`);

  await buildPlugins(ordered);

  const bundles = [];
  for (const plugin of ordered) {
    const dist = join(plugin.folder, "dist");
    await checkTree(dist);
    const { plugin: metadata }: { plugin: Metadata } = await Bun.file(join(dist, "manifest.json")).json();
    const { id, name, version, description, depends } = metadata;
    if (id !== plugin.id) throw new Error(`Unexpected plugin id ${id} in ${dist}/manifest.json.`);
    bundles.push({
      dist, id, name, version, description,
      depends: depends === undefined || Array.isArray(depends) ? depends : Object.keys(depends),
    });
  }

  const output = resolve(folder);
  await mkdir(output, { recursive: true });
  const entries = [];
  for (const { dist, ...metadata } of bundles) {
    const file = `${metadata.id}.tar.gz`;
    const path = join(output, file);
    const tar = spawnSync("tar", ["-czf", path, "-C", dist, "."], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
      stdio: "inherit",
    });
    if (tar.status !== 0) throw new Error(`Could not write ${path}: ${tar.error ?? tar.status}`);
    const archive = Bun.file(path);
    const sha256 = new Bun.CryptoHasher("sha256").update(await archive.arrayBuffer()).digest("hex");
    entries.push({ ...metadata, file, sha256, size: archive.size });
    console.log(path);
  }

  const index = join(output, "plugins.json");
  await Bun.write(index, JSON.stringify({
    formatVersion: 1,
    release: tag,
    tokamaq: { commit: head.stdout.trim() },
    plugins: entries,
  }, null, 2) + "\n");
  console.log(index);
}

try {
  await release();
} catch (error) {
  console.error(`release: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
}
