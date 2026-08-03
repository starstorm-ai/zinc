import { randomUUID } from "node:crypto";
import type { Clock, IdGenerator } from "@any-harness/core";

export class SystemClock implements Clock {
  now(): string {
    return new Date().toISOString();
  }
}

export class RandomIdGenerator implements IdGenerator {
  next(prefix: string): string {
    return `${prefix}_${randomUUID()}`;
  }
}

const defaultIds = new RandomIdGenerator();
const defaultClock = new SystemClock();

export function createId(prefix: string): string {
  return defaultIds.next(prefix);
}

export function nowIso(): string {
  return defaultClock.now();
}
