export function createId(prefix: string) {
  const suffix = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${suffix}`;
}

export function nowIso() {
  return new Date().toISOString();
}
