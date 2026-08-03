export type Instant = string;

export interface Clock {
  now(): Instant;
}
