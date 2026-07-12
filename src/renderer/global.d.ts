import type { AnyHarnessApi } from "../main/preload";

declare global {
  interface Window {
    anyHarness: AnyHarnessApi;
  }
}
