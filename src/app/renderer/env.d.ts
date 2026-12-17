/// <reference types="vite/client" />
import type { CockpitApi } from '../shared/ipc';

declare global {
  interface Window {
    /** Put there by the preload script. */
    cockpit: CockpitApi;
    /** Where a folder dropped onto the page is; also from the preload script. */
    dropped?: { pathOf(file: File): string };
  }
}
