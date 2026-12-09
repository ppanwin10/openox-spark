import type { FileRecord } from "../../profile/file-record";
import type { ProfileFileBackend, FileObservation } from "../../profile/file-store";
import { native } from "./bridge";
import { FileError } from "@earendil-works/pi-durable/env";
import type { FileMutation } from "../../profile/file-store";

const chunkSize = 128 * 1024;
export const fileRequest = <T>(op: string, params: object = {}) => native<T>("files", { op, ...params });
export async function readFile(record: FileRecord, op = "filesOpen") {
  const token = await fileRequest<string>(op, record);
  try {
    const bytes = new Uint8Array(record.size);
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const length = Math.min(chunkSize, bytes.length - offset);
      const chunk = await fileRequest<number[]>("read", { token, offset, length });
      if (chunk.length !== length || chunk.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) throw new Error("Invalid native file read");
      bytes.set(chunk, offset);
    }
    await fileRequest("verify", { token, sha256: record.sha256 });
    return bytes;
  } finally { await fileRequest("release", { token }); }
}
export async function stageFile(bytes: Uint8Array, path?: string) {
  const token = await fileRequest<string>(path ? "begin" : "filesStage", { path, size: bytes.length });
  try {
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      await fileRequest("write", { token, offset, bytes: Array.from(bytes.subarray(offset, offset + chunkSize)) });
    }
    return await fileRequest<FileRecord>("publish", { token });
  } finally { await fileRequest("release", { token }); }
}
export function nativeFiles(): ProfileFileBackend {
  const operations = (op: string, values: FileMutation[]) => {
    if (values.some(value => value.op === "trashChecked")) throw new FileError("not_supported", "Native checked batch trash is unavailable; pending intent was retained without sequential fallback");
    return fileRequest<void | { conflict: boolean }>(op, { operations: values });
  };
  return {
    identifier: () => native<string>("uuid", {}),
    inventory: () => fileRequest<string[]>("inventory"),
    verify: record => fileRequest<void>("filesVerify", record),
    sweep: () => fileRequest<void>("filesSweep"),
    stage: bytes => stageFile(bytes),
    duplicate: record => fileRequest<FileRecord>("filesDuplicate", { path: record.path, size: record.size, sha256: record.sha256 }),
    apply: values => operations("filesApply", values),
    snapshot: (files, prefix) => fileRequest<{ files: FileObservation[]; directories: string[] }>("filesInventory", { prefix, files: files.map(({ path, sha256, binary, stamp }) => ({ path, sha256, binary, stamp })) }),
    validate: async values => { await operations("filesValidate", values); },
    read: record => readFile(record),
    readRange: (record, offset, length) => fileRequest<string>("filesReadRange", { ...record, offset, length }),
    close: () => fileRequest<void>("close"),
  };
}
