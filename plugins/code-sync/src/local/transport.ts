/// <reference types="node" />
import type { CallerActionContext } from "@tokamak/sdk";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

export interface StoredFile {
  id: string;
  sha256: string;
  size: number;
}

type TransferSignal = Pick<AbortSignal, "aborted">;

export interface Transport {
  /** Sends a file from disk and returns its id, SHA-256 in hex and size. */
  uploadFile(path: string, signal: TransferSignal): Promise<StoredFile>;
  /** Downloads and verifies the bytes before making the file available at path. */
  downloadTo(
    file: Pick<StoredFile, "id" | "sha256">, path: string, signal: TransferSignal, afterStart?: () => Promise<void>,
  ): Promise<void>;
}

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

// Local disk stand-in until TKM-356 provides ctx.storage.
export function transport(ctx: CallerActionContext): Transport {
  async function directory() {
    const override = await ctx.env("TOKAMAK_CODE_SYNC_FILES").catch(() => null);
    const data = process.env.TOKAMAK_APP_DATA_DIR;
    if (override && isAbsolute(override)) return override;
    if (data && isAbsolute(data)) return join(data, "code-sync", "files");
    throw new Error("This device has no folder for code bundles.");
  }
  return {
    async uploadFile(path, signal) {
      const folder = await directory();
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const id = randomUUID();
      return { id, ...await copyChecked(path, join(folder, id), signal) };
    },
    async downloadTo({ id, sha256 }, path, signal, afterStart) {
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))
        throw new Error("Invalid code bundle ID.");
      await copyChecked(join(await directory(), id), path, signal, sha256, afterStart);
    },
  };
}
