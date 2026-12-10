import { afterEach, describe, expect, it, vi } from "vitest";
import { createSessionInputQueue } from "./input-queue";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("session input queue", () => {
  it("keeps a slow earlier command ahead of a fast later one", async () => {
    const queue = createSessionInputQueue();
    const order: string[] = [];
    const slowPress = deferred<void>();
    const press = queue.enqueue("s1", async () => { await slowPress.promise; order.push("press"); return "press"; }, () => "timeout");
    const release = queue.enqueue("s1", async () => { order.push("release"); return "release"; }, () => "timeout");
    await Promise.resolve();
    expect(order).toEqual([]);
    slowPress.resolve();
    expect(await Promise.all([press, release])).toEqual(["press", "release"]);
    expect(order).toEqual(["press", "release"]);
  });

  it("preserves typing order", async () => {
    const queue = createSessionInputQueue();
    const typed: string[] = [];
    await Promise.all([..."hello"].map((letter, index) => queue.enqueue("s1", async () => {
      await new Promise((done) => setTimeout(done, (5 - index) * 2));
      typed.push(letter);
    }, () => undefined)));
    expect(typed.join("")).toBe("hello");
  });

  it("does not serialize independent sessions behind each other", async () => {
    const queue = createSessionInputQueue();
    const blocked = deferred<void>();
    const first = queue.enqueue("s1", async () => { await blocked.promise; return "s1"; }, () => "timeout");
    expect(await queue.enqueue("s2", async () => "s2", () => "timeout")).toBe("s2");
    blocked.resolve();
    expect(await first).toBe("s1");
  });

  it("continues after a failed command", async () => {
    const queue = createSessionInputQueue();
    const failed = queue.enqueue("s1", async () => { throw new Error("private failure"); }, () => "timeout");
    const next = queue.enqueue("s1", async () => "next", () => "timeout");
    await expect(failed).rejects.toThrow();
    expect(await next).toBe("next");
    expect(queue.pending("s1")).toBe(false);
  });

  it("resolves a hung command with its fallback and keeps the queue moving", async () => {
    vi.useFakeTimers();
    const queue = createSessionInputQueue();
    const hung = queue.enqueue("s1", () => new Promise<string>(() => undefined), () => "DEBUGGER_FAILED", 2_000);
    const next = queue.enqueue("s1", async () => "DISPATCHED", () => "DEBUGGER_FAILED", 2_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await hung).toBe("DEBUGGER_FAILED");
    expect(await next).toBe("DISPATCHED");
  });
});
