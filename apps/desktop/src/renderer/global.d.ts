/// <reference types="vite/client" />

import type { AnyHarnessApi } from "../shared/contracts/desktop-api.contract";

declare global {
  interface Window {
    anyHarness: AnyHarnessApi;
  }
}
