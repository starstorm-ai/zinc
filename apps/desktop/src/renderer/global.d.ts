import type { AnyHarnessApi } from "../preload/preload";

declare global {
  interface Window {
    anyHarness: AnyHarnessApi;
  }
}
