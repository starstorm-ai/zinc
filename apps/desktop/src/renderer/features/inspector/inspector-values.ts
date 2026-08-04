/** Commits a bounded integer from Fluent UI's numeric or display-value channels. */
export function committedIntegerValue(
  value: number | null | undefined,
  displayValue: string | undefined,
  bounds: { min: number; max: number }
): number | undefined {
  const candidate = typeof value === "number"
    ? value
    : parseInteger(displayValue);
  if (
    candidate === undefined ||
    !Number.isInteger(candidate) ||
    candidate < bounds.min ||
    candidate > bounds.max
  ) {
    return undefined;
  }
  return candidate;
}

function parseInteger(value: string | undefined): number | undefined {
  const normalized = value?.trim();
  if (!normalized || !/^\d+$/.test(normalized)) return undefined;
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}
