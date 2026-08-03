import type { IdGenerator } from "@any-harness/core";

export class DeterministicIdGenerator implements IdGenerator {
  private sequence = 0;

  constructor(private readonly seed = "test") {}

  next(prefix: string): string {
    this.sequence += 1;
    return `${prefix}_${this.seed}_${String(this.sequence).padStart(4, "0")}`;
  }

  reset(): void {
    this.sequence = 0;
  }
}
