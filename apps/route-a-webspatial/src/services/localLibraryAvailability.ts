// src/services/localLibraryAvailability.ts
// Centralizes the secure-context requirement for browser local-library access.
// Route A (PICO OS 6 / Android Chromium): supports both Desktop File System Access API
// (showDirectoryPicker) and Origin Private File System (navigator.storage.getDirectory) fallback.

export interface LocalLibraryAvailability {
  supported: boolean;
  reason: 'insecure-http' | 'file-system-api-unavailable' | null;
}

export const getLocalLibraryAvailability = (): LocalLibraryAvailability => {
  if (typeof window === 'undefined') return { supported: false, reason: 'file-system-api-unavailable' };
  if (window.electron) return { supported: true, reason: null };
  const currentLocation = window.location;
  if (!currentLocation) return { supported: false, reason: 'file-system-api-unavailable' };
  const isLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(currentLocation.hostname);
  if (!(currentLocation.protocol === 'https:' || isLocalhost) || !window.isSecureContext) {
    return { supported: false, reason: 'insecure-http' };
  }
  const hasDirectoryPicker = 'showDirectoryPicker' in window;
  const hasOpfs = typeof navigator.storage?.getDirectory === 'function';
  if (!hasDirectoryPicker && !hasOpfs) {
    return { supported: false, reason: 'file-system-api-unavailable' };
  }
  return { supported: true, reason: null };
};
