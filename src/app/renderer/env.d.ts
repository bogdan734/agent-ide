/// <reference types="vite/client" />
import type { CockpitApi } from '../shared/ipc';

declare global {
  interface Window {
    /** Put there by the preload script. */
    cockpit: CockpitApi;
  }
}
