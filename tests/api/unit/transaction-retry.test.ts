import { describe, expect, it, vi } from "vitest";
import { withDeadlockRetry } from "@api/platform/db/transaction";

function pgError(code: string): Error {
  const cause = Object.assign(new Error("deadlock detected"), { code });
  return Object.assign(new Error("Failed query"), { cause });
}

describe("withDeadlockRetry", () => {
  it("retries a deadlocked transaction until it commits", async () => {
    let calls = 0;
    const result = await withDeadlockRetry(async () => {
      calls += 1;
      if (calls < 3) throw pgError("40P01");
      return "committed";
    });
    expect(result).toBe("committed");
    expect(calls).toBe(3);
  });

  it("retries serialization failures too", async () => {
    const run = vi
      .fn()
      .mockRejectedValueOnce(pgError("40001"))
      .mockResolvedValue("ok");
    await expect(withDeadlockRetry(run)).resolves.toBe("ok");
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("gives up after the attempt budget", async () => {
    const run = vi.fn().mockRejectedValue(pgError("40P01"));
    await expect(withDeadlockRetry(run)).rejects.toThrow("Failed query");
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("never retries domain or other errors", async () => {
    const run = vi.fn().mockRejectedValue(new Error("This card is archived"));
    await expect(withDeadlockRetry(run)).rejects.toThrow("archived");
    expect(run).toHaveBeenCalledTimes(1);
  });
});
