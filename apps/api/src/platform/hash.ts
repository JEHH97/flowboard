import { createHash } from "node:crypto";

/** SHA-256 hex digest, for token/invitation hashes at rest. */
export const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
