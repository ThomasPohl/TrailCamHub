import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { DemoGalleryApi } from './demo';
import { GalleryApp } from './GalleryApp';
import { AdminAuth, type CognitoConfig } from './adminAuth';
import { fetchAdminLogin, HttpGalleryApi } from './http';
import { takeToken } from './token';
import type { GalleryApi } from './types';
import './gallery.css';

// Installable app (#263): the service worker only has to exist.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./gallery-sw.js').catch(() => undefined);
}

const root = document.getElementById('root');
if (!root) {
  throw new Error('Missing #root element');
}

/**
 * The real backend when the build has an API URL and the user opened the
 * set-up link once; the demo without an API URL or with `?demo`.
 */
async function chooseApi(): Promise<Start> {
  const baseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
  const params = new URLSearchParams(window.location.search);
  if (!baseUrl || params.has('demo')) {
    // `?demo=admin` shows the admin view as well.
    // `?demo=admin-code` asks for a code first (123456), like the real one.
    const demo = params.get('demo');
    const admin = demo === 'admin' || demo === 'admin-code';
    return { api: new DemoGalleryApi(undefined, undefined, admin, demo === 'admin-code') };
  }
  const auth = adminAuth();
  // Opening a set-up link is meant for that user, not for an admin still signed in here.
  if (new URLSearchParams(window.location.hash.slice(1)).has('token')) auth?.forget();
  const token = takeToken();
  let loginError: string | undefined;
  try {
    // Back from the login page (#552)? The code works once: take it out of the address.
    if (params.has('state')) {
      window.history.replaceState(null, '', window.location.pathname);
      await auth?.finish(params);
    }
  } catch (error) {
    loginError = error instanceof Error ? error.message : String(error);
  }
  const debug = params.has('debug');
  if (!token && !auth?.signedIn()) {
    // Not set up: offer the admin login, if this backend has one.
    const login = await fetchAdminLogin(baseUrl).catch(() => undefined);
    return { login, auth, loginError };
  }
  // `?pairing=off`: every file in its own tile, to see which ones belong together (#347).
  const pairing = params.get('pairing') !== 'off';
  const api = new HttpGalleryApi(
    baseUrl,
    token,
    undefined,
    debug,
    undefined,
    safeSessionStorage(),
    pairing,
  );
  // Without a link there is nothing to go on with: show the start page again.
  if (auth) api.useAdminAuth(auth, () => !token && window.location.reload());
  return { api, loginError };
}

interface Start {
  api?: GalleryApi;
  login?: CognitoConfig;
  auth?: AdminAuth;
  loginError?: string;
}

/** Undefined when the browser blocks storage: then nobody can stay signed in. */
function adminAuth(): AdminAuth | undefined {
  try {
    return new AdminAuth(
      window.localStorage,
      window.sessionStorage,
      window.location.origin + window.location.pathname,
    );
  } catch {
    return undefined;
  }
}

/** `sessionStorage` can throw (blocked storage): then there is none. */
function safeSessionStorage(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

const { api, login, auth, loginError } = await chooseApi();

createRoot(root).render(
  <StrictMode>
    {loginError && (
      <p className="g-error" role="alert">
        Die Admin-Anmeldung hat nicht geklappt: {loginError}
      </p>
    )}
    {api ? (
      <GalleryApp api={api} />
    ) : (
      <div className="gallery">
        <h1>Wildkamera</h1>
        <p className="g-folder">
          Diese Seite ist noch nicht eingerichtet. Bitte den Einrichtungslink öffnen, den Sie
          bekommen haben.
        </p>
        {login && auth && (
          <button
            type="button"
            className="g-btn g-btn--quiet"
            onClick={() => void auth.startUrl(login).then((url) => window.location.assign(url))}
          >
            Als Admin anmelden
          </button>
        )}
        <p className="g-hint">
          Zum Ausprobieren ohne Hub: <a href="?demo">Vorführung öffnen</a>
        </p>
      </div>
    )}
  </StrictMode>,
);
