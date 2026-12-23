/**
 * Admin sign-in through Amazon Cognito (#552): authorization code flow with
 * PKCE. Cognito shows the login page and asks for the second factor. The
 * gallery keeps the tokens in this browser, so the admin stays signed in until
 * he signs out or the refresh token ends (30 days).
 */
export interface CognitoConfig {
  /** Host of the login pages, without `https://`. */
  domain: string;
  clientId: string;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface Tokens extends CognitoConfig {
  access: string;
  refresh: string;
  /** Unix seconds. */
  expiresAt: number;
}

interface Pending extends CognitoConfig {
  state: string;
  verifier: string;
}

const TOKENS_KEY = 'trailcamhub.gallery.admin';
const PENDING_KEY = 'trailcamhub.gallery.adminPending';
/** Renew this long before the access token ends. */
const RENEW_BEFORE_S = 60;

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

export class AdminAuth {
  private renewing?: Promise<string | undefined>;

  constructor(
    /** Survives closing the browser: the tokens. */
    private readonly storage: StorageLike,
    /** This tab only: the sign-in under way. */
    private readonly tabStorage: StorageLike,
    /** The address of the page as registered with Cognito, without query and fragment. */
    private readonly page: string,
    private readonly fetchFn: typeof fetch = (...args) => fetch(...args),
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  signedIn(): boolean {
    return this.read() !== undefined;
  }

  /** The address of the login page; remembers what is needed to finish there. */
  async startUrl(config: CognitoConfig): Promise<string> {
    const pending: Pending = {
      domain: config.domain,
      clientId: config.clientId,
      state: random(),
      verifier: random(),
    };
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(pending.verifier),
    );
    this.tabStorage.setItem(PENDING_KEY, JSON.stringify(pending));
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: config.clientId,
      redirect_uri: this.page,
      scope: 'openid',
      state: pending.state,
      code_challenge: base64url(new Uint8Array(digest)),
      code_challenge_method: 'S256',
    });
    return `https://${config.domain}/oauth2/authorize?${query}`;
  }

  /**
   * Finishes a sign-in with the query the login page came back with. False if
   * the query is not an answer to a sign-in started in this tab; throws if the
   * sign-in failed.
   */
  async finish(query: URLSearchParams): Promise<boolean> {
    const state = query.get('state');
    if (!state || !(query.has('code') || query.has('error'))) return false;
    const pending = parse<Pending>(this.tabStorage.getItem(PENDING_KEY));
    this.tabStorage.removeItem(PENDING_KEY);
    // Another state: someone else's answer must not sign this browser in.
    if (!pending || pending.state !== state) return false;
    const code = query.get('code');
    if (!code) throw new Error(query.get('error') ?? 'sign-in failed');
    const response = await this.token(pending, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.page,
      code_verifier: pending.verifier,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await this.save(pending, response);
    return true;
  }

  /**
   * A valid access token, renewed if needed; undefined when the sign-in has
   * ended. Throws when Cognito cannot be reached: the sign-in is kept then.
   */
  async accessToken(): Promise<string | undefined> {
    // Read every time: another tab may have renewed the tokens.
    const tokens = this.read();
    if (!tokens) return undefined;
    if (tokens.expiresAt - RENEW_BEFORE_S > this.now()) return tokens.access;
    this.renewing ??= this.renew(tokens).finally(() => (this.renewing = undefined));
    return this.renewing;
  }

  private async renew(tokens: Tokens): Promise<string | undefined> {
    const response = await this.token(tokens, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh,
    });
    if (response.status === 400 || response.status === 401) {
      // Ended, or replaced by another tab in the meantime.
      const current = this.read();
      if (current && current.refresh !== tokens.refresh) return current.access;
      this.forget();
      return undefined;
    }
    if (!response.ok) throw new Error(`Anmeldedienst: HTTP ${response.status}`);
    return this.save(tokens, response);
  }

  /** Drops the tokens in this browser only. */
  forget(): void {
    this.storage.removeItem(TOKENS_KEY);
  }

  /** Signs out here and at Cognito; returns the address that ends the login there. */
  async signOutUrl(): Promise<string | undefined> {
    const tokens = this.read();
    if (!tokens) return undefined;
    this.forget();
    try {
      await this.fetchFn(`https://${tokens.domain}/oauth2/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: tokens.refresh, client_id: tokens.clientId }),
      });
    } catch {
      // The page below still ends the login at Cognito.
    }
    const query = new URLSearchParams({ client_id: tokens.clientId, logout_uri: this.page });
    return `https://${tokens.domain}/logout?${query}`;
  }

  private token(config: CognitoConfig, fields: Record<string, string>): Promise<Response> {
    return this.fetchFn(`https://${config.domain}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: config.clientId, ...fields }),
    });
  }

  private async save(config: CognitoConfig & { refresh?: string }, response: Response) {
    const answer = (await response.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
    };
    const tokens: Tokens = {
      domain: config.domain,
      clientId: config.clientId,
      access: answer.access_token,
      refresh: answer.refresh_token ?? config.refresh ?? '',
      expiresAt: this.now() + answer.expires_in,
    };
    this.storage.setItem(TOKENS_KEY, JSON.stringify(tokens));
    return tokens.access;
  }

  private read(): Tokens | undefined {
    try {
      const tokens = parse<Tokens>(this.storage.getItem(TOKENS_KEY));
      return tokens?.access && tokens.refresh ? tokens : undefined;
    } catch {
      return undefined; // Blocked storage.
    }
  }
}

function parse<T>(raw: string | null): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}
