import type { Clock } from "@any-harness/core";

export class FakeClock implements Clock {
  private instant: Date;

  constructor(initial = "2026-01-01T00:00:00.000Z") {
    this.instant = new Date(initial);
  }

  now(): string {
    return this.instant.toISOString();
  }

  set(instant: string | Date): void {
    this.instant = new Date(instant);
  }

  advanceBy(milliseconds: number): void {
    this.instant = new Date(this.instant.getTime() + milliseconds);
  }
}
