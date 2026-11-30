import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { TransferSignal, Transport } from "../../plugins/code-sync/src/local/transport";

async function copyChecked(
  from: string, path: string, signal: TransferSignal, expected?: string, afterStart?: () => Promise<void>,
) {
  const temp = path + "." + randomUUID();
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(64 * 1024);
  let size = 0;
  const check = () => {
    if (signal.aborted) throw new Error("Code transfer cancelled.");
  };
  try {
    check();
    const input = await open(from, "r");
    try {
      const output = await open(temp, "wx", 0o600);
      try {
        await afterStart?.();
        while (true) {
          check();
          const { bytesRead } = await input.read(buffer, 0, buffer.length, null);
          if (!bytesRead) break;
          hash.update(buffer.subarray(0, bytesRead));
          for (let offset = 0; offset < bytesRead;) {
            const { bytesWritten } = await output.write(buffer, offset, bytesRead - offset, null);
            if (!bytesWritten) throw new Error("Couldn't write the code bundle.");
            offset += bytesWritten;
          }
          size += bytesRead;
        }
      } finally {
        await output.close();
      }
    } finally {
      await input.close();
    }
    const sha256 = hash.digest("hex");
    if (expected !== undefined && sha256 !== expected)
      throw new Error("The downloaded code bundle did not match its checksum.");
    check();
    await rename(temp, path);
    return { sha256, size };
  } finally {
    await unlink(temp).catch(() => {});
  }
}

/** Disk-only stand-in for tests that do not start a server. */
export function folderTransport(folder: string): Transport {
  return {
    async uploadFile(path, _turn, signal) {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const id = randomUUID();
      return { id, ...await copyChecked(path, join(folder, id), signal) };
    },
    async downloadTo({ fileId, sha256 }, path, signal, afterStart) {
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(fileId))
        throw new Error("Invalid code bundle ID.");
      await copyChecked(join(folder, fileId), path, signal, sha256, afterStart);
    },
  };
}
