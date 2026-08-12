/// <reference types="vite/client" />

import type { ZincApi } from "../shared/contracts/desktop-api.contract";

declare global {
  interface Window {
    zinc: ZincApi;
  }
}
