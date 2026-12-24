import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  // The gallery keeps its place in the address.
  window.history.replaceState(null, '', window.location.pathname);
});
