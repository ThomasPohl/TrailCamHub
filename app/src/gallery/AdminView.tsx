import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { ApiError } from '../api/http';
import type {
  Camera,
  HubSchedule,
  PowerSetting,
  ScheduleConfig,
  ScheduleOrigin,
  ScheduleStretch,
} from '../api/types';
import {
  batteryForecast,
  batteryLevel,
  quietHours,
  reportsLevels,
  type QuietHours,
} from './forecast';
import type { CognitoConfig } from './adminAuth';
import { ClaudeAccess } from './ClaudeAccess';
import type { HubTab } from './place';
import { ScheduleEditor } from './SettingsPage';
import { nearestSample, sparkPoints } from './sparkline';
import { monthlyUsage } from './usage';
import { isNewer } from './release';
import {
  chargingText,
  clockTime,
  errorText,
  faultText,
  forecastText,
  levelText,
  memoryText,
  nextContactText,
  skipReasonText,
  temperatureText,
  uplinkText,
  usageLines,
} from './text';
import type {
  AdminHub,
  AdminUser,
  AuditEntry,
  GalleryApi,
  HubHistory,
  HubUsage,
  Sample,
} from './types';

/**
 * The admin view (#264): every hub with its state, cameras and users, the
 * schedule and a camera read on request. For the maintainer, in the same
 * app as the gallery. Ordinary users are created here too; admin accounts stay
 * with `npm run add-user`.
 */

/** The hub's own report of an update (#149). */
const UPDATE_RESULT = {
  installed: 'installiert',
  rolledBack: 'zurückgerollt',
  failed: 'fehlgeschlagen',
  skipped: 'übersprungen',
} as const;

type FirmwareChangeView = NonNullable<AdminHub['firmwareChanges']>[number];

const ORIGIN: Record<ScheduleOrigin, string> = {
  'built-in': 'Standard',
  local: 'am Hub eingestellt',
  remote: 'aus der App',
  gnss: 'per GNSS ermittelt',
};

/** Local minute of the day as "07:48". */
function minuteText(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

/** Location and today's sun times of a hub's schedule (#436). */
export function locationText(schedule: HubSchedule): string {
  const sun =
    schedule.sunriseMin !== undefined && schedule.sunsetMin !== undefined
      ? `, heute Sonne ${minuteText(schedule.sunriseMin)}–${minuteText(schedule.sunsetMin)} Uhr`
      : '';
  if (schedule.location === undefined) {
    return `nicht gesetzt, Sonnenzeiten für die Mitte Deutschlands${sun}`;
  }
  const origin = schedule.locationOrigin ? ` (${ORIGIN[schedule.locationOrigin]})` : '';
  return `${schedule.location.replace(',', ', ')}${origin}${sun}`;
}

const STRETCH: Record<ScheduleStretch, string> = {
  hubBatteryCritical: 'Hub-Akku kritisch',
  hubBatteryLow: 'Hub-Akku schwach',
  cameraBatteryLow: 'Kamera-Akku schwach',
};

const AUDIT_TEXT: Record<AuditEntry['action'], string> = {
  elevate: 'Admin angemeldet',
  elevateFailed: 'Falscher Code',
  elevateLocked: 'Falscher Code, Konto vorübergehend gesperrt',
  serviceEnabled: 'Zugang eingeschaltet',
  serviceEnded: 'Zugang beendet',
  serviceConnected: 'Verbindung hergestellt',
  serviceRead: 'Claude hat Daten gelesen',
  createUser: 'Nutzer angelegt',
  setUserHubs: 'Hubs geändert',
  rotateUser: 'Neuer Link erstellt',
  revokeUser: 'Gesperrt',
  deleteUser: 'Nutzer gelöscht',
  shareCreated: 'Link zum Teilen erstellt',
  shareRevoked: 'Link zum Teilen zurückgezogen',
};

/** What went wrong with a code, in words for the admin (#259). */
function codeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'Der Code stimmt nicht. Bitte den aktuellen Code eingeben.';
    if (error.status === 429) {
      return 'Zu viele falsche Codes. Bitte in 15 Minuten noch einmal versuchen.';
    }
    if (error.status === 403) {
      return 'Für dieses Konto ist kein zweiter Faktor eingerichtet (am Rechner: add-user --rotate-totp).';
    }
  }
  return errorText(error);
}

const needsCode = (error: unknown) =>
  error instanceof ApiError && (error.status === 401 || error.status === 403);

function minutes(seconds: number): string {
  if (seconds <= 0) return 'nur nach dem Lesen der Kamera';
  return seconds % 3600 === 0 ? `alle ${seconds / 3600} h` : `alle ${Math.round(seconds / 60)} min`;
}

function sdText(c: Camera): string {
  if (c.sdCard === 'missing') return c.sdError ? `keine Karte (${c.sdError})` : 'keine Karte';
  if (c.sdCard === 'unknown') return '–';
  const free = `${(c.sdFreeMB / 1024).toFixed(1)} GB frei`;
  return c.sdTotalMB ? `${free} von ${(c.sdTotalMB / 1024).toFixed(1)} GB` : free;
}

/**
 * The admin's second factor: the 6-digit code of the authenticator app (#259).
 * The field has the focus on arrival and the code is sent as soon as the sixth
 * digit is in, so there is no button to hunt for.
 */
function CodeForm({ api, onDone }: { api: GalleryApi; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  const send = async (value: string) => {
    if (busy || value.length !== 6) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.elevate(value);
      onDone();
    } catch (e) {
      setError(codeError(e));
      setCode('');
      // Ready for the next try without a click.
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send(code);
  };

  const change = (raw: string) => {
    const digits = raw.replace(/\D/g, '').slice(0, 6);
    setCode(digits);
    if (digits.length === 6) void send(digits);
  };

  return (
    <form className="g-code" onSubmit={submit} aria-busy={busy}>
      <div className="g-code-head">
        <h3>Verwaltung entsperren</h3>
        <p className="g-hint">
          Die Verwaltung ist mit einem Code aus der Authenticator-App geschützt.
        </p>
      </div>
      <label htmlFor="admin-code">Code aus der Authenticator-App</label>
      <input
        ref={input}
        id="admin-code"
        className="g-code-input"
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="one-time-code"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        maxLength={6}
        placeholder="••••••"
        readOnly={busy}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'admin-code-error' : undefined}
        value={code}
        onChange={(event) => change(event.target.value)}
      />
      <button type="submit" className="g-btn" disabled={busy || code.length !== 6}>
        {busy ? 'Prüfe …' : 'Anmelden'}
      </button>
      {error && (
        <p className="g-error" id="admin-code-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** The way in: Cognito if the backend has it (#552), else the TOTP code (#259). */
function Unlock({ api, onDone }: { api: GalleryApi; onDone: () => void }) {
  const [login, setLogin] = useState<CognitoConfig | 'code'>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let live = true;
    api.adminLogin().then(
      (config) => live && setLogin(config ?? 'code'),
      (e: unknown) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [api]);

  if (error) {
    return (
      <p className="g-error" role="alert">
        Die Anmeldung ist gerade nicht möglich: {error}
      </p>
    );
  }
  if (login === undefined) return <p className="g-hint">Lade …</p>;
  if (login === 'code') return <CodeForm api={api} onDone={onDone} />;
  return (
    <div className="g-code">
      <div className="g-code-head">
        <h3>Als Admin anmelden</h3>
        <p className="g-hint">
          Mit E-Mail-Adresse, Passwort und dem Code aus der Authenticator-App. Auf diesem Gerät
          bleiben Sie danach bis zu 30 Tage angemeldet.
        </p>
      </div>
      <button
        type="button"
        className="g-btn"
        onClick={() =>
          void api.startAdminLogin(login).catch((e: unknown) => setError(errorText(e)))
        }
      >
        Zur Anmeldung
      </button>
    </div>
  );
}

/** Longest user name the backend takes. */
const MAX_USER_NAME = 40;

/** Creates an ordinary user for one or more hubs. A single hub is preselected. */
function NewUserForm({
  hubs,
  busy,
  onCreate,
  onCancel,
}: {
  hubs: AdminHub[];
  busy: boolean;
  onCreate(name: string, hubIds: string[]): void;
  onCancel(): void;
}) {
  const [name, setName] = useState('');
  const [hubIds, setHubIds] = useState<string[]>(() =>
    hubs.length === 1 ? hubs.map((h) => h.hubId) : [],
  );
  const ready = name.trim() !== '' && hubIds.length > 0;

  return (
    <form
      className="g-newuser"
      aria-label="Nutzer anlegen"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !busy) onCreate(name.trim(), hubIds);
      }}
    >
      <label>
        Name{' '}
        <input
          type="text"
          autoFocus
          autoComplete="off"
          maxLength={MAX_USER_NAME}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <fieldset>
        <legend>Sieht diese Hubs</legend>
        {hubs.map((hub) => (
          <label key={hub.hubId}>
            <input
              type="checkbox"
              checked={hubIds.includes(hub.hubId)}
              onChange={(event) =>
                setHubIds(
                  event.target.checked
                    ? [...hubIds, hub.hubId]
                    : hubIds.filter((id) => id !== hub.hubId),
                )
              }
            />{' '}
            {hub.name}
          </label>
        ))}
      </fieldset>
      <p className="g-hint">
        Der Nutzer bekommt keinen Zugang zur Verwaltung. Admins werden nur am Rechner angelegt
        (add-user --admin).
      </p>
      <button type="submit" className="g-btn" disabled={busy || !ready}>
        Anlegen
      </button>
      <button type="button" className="g-btn g-btn--quiet" onClick={onCancel}>
        Abbrechen
      </button>
    </form>
  );
}

/** The set-up link of a user, to open once on the user's device. */
const setupLink = (token: string) =>
  `${window.location.origin}${window.location.pathname}#token=${token}`;

type Confirm = {
  userId: number;
  name: string;
  action: 'rotate' | 'revoke' | 'delete';
  /** The user is an admin: his login goes as well. */
  admin?: boolean;
};

const CONFIRM_BUTTON: Record<Confirm['action'], string> = {
  rotate: 'Neuen Link erstellen',
  revoke: 'Sperren',
  delete: 'Endgültig löschen',
};

function confirmText({ name, action, admin }: Confirm): string {
  if (action === 'rotate') {
    return `Neuen Link für „${name}“ erstellen? Der alte Link funktioniert dann nicht mehr.`;
  }
  if (action === 'revoke') {
    return `„${name}“ sperren? Der Link funktioniert dann nicht mehr, bis ein neuer erstellt wird.`;
  }
  return (
    `„${name}“ endgültig löschen? Der Zugang und alle geteilten Links funktionieren dann nicht mehr. ` +
    (admin
      ? 'Auch die Anmeldung als Admin wird gelöscht, ebenso eine damit hergestellte Verbindung mit Claude. '
      : '') +
    'Aufnahmen und Hubs bleiben.'
  );
}

/** "New link" and "Lock" for one ordinary user. */
function UserActions({
  userId,
  name,
  busy,
  onConfirm,
}: {
  userId: number;
  name: string;
  busy: boolean;
  onConfirm(confirm: Confirm): void;
}) {
  return (
    <span className="g-user-actions">
      <button
        type="button"
        className="g-btn g-btn--small g-btn--quiet"
        disabled={busy}
        onClick={() => onConfirm({ userId, name, action: 'rotate' })}
      >
        Neuer Link
      </button>
      <button
        type="button"
        className="g-btn g-btn--small g-btn--quiet g-btn--danger-text"
        disabled={busy}
        onClick={() => onConfirm({ userId, name, action: 'revoke' })}
      >
        Sperren
      </button>
    </span>
  );
}

/** Every user with a checkbox per hub (#552); a click takes effect at once. */
function UserList({
  users,
  ownId,
  hubs,
  busy,
  onHubs,
  onConfirm,
}: {
  users: AdminUser[];
  /** The user who is signed in. */
  ownId?: number;
  hubs: AdminHub[];
  busy: boolean;
  onHubs(user: AdminUser, hubIds: string[]): void;
  onConfirm(confirm: Confirm): void;
}) {
  return (
    <ul className="g-users g-users--hubs" aria-label="Alle Nutzer">
      {users.map((user) => (
        <li key={user.userId}>
          <strong>
            {user.name}
            {user.role === 'admin' && ' (Admin)'}
            {user.locked && (user.role === 'service' ? ' (ausgeschaltet)' : ' (gesperrt)')}
          </strong>
          {user.userId === ownId && <span className="g-pill g-pill--ok">Das sind Sie</span>}
          {user.role === 'admin' ? (
            <span className="g-hint">sieht in der Verwaltung alle Hubs · Nummer {user.userId}</span>
          ) : (
            <>
              <span className="g-user-hubs" role="group" aria-label={`Hubs für ${user.name}`}>
                {hubs.map((hub) => (
                  <label key={hub.hubId}>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={user.hubIds.includes(hub.hubId)}
                      onChange={(event) =>
                        onHubs(
                          user,
                          event.target.checked
                            ? [...user.hubIds, hub.hubId]
                            : user.hubIds.filter((id) => id !== hub.hubId),
                        )
                      }
                    />{' '}
                    {hub.name}
                  </label>
                ))}
              </span>
              {user.role === 'user' && (
                <UserActions
                  userId={user.userId}
                  name={user.name}
                  busy={busy}
                  onConfirm={onConfirm}
                />
              )}
            </>
          )}
          {/* Never for oneself; without the own id (not loaded) for nobody. */}
          {user.role !== 'service' && ownId !== undefined && user.userId !== ownId && (
            <button
              type="button"
              className="g-btn g-btn--small g-btn--quiet g-btn--danger-text"
              aria-label={`${user.name} löschen`}
              disabled={busy}
              onClick={() =>
                onConfirm({
                  userId: user.userId,
                  name: user.name,
                  action: 'delete',
                  admin: user.role === 'admin',
                })
              }
            >
              Löschen
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function AdminView({
  api,
  now,
  initialHub,
  initialTab = 'overview',
  onPlace,
}: {
  api: GalleryApi;
  now: () => number;
  /** The hub page to start with, and its tab (after a reload). */
  initialHub?: string;
  initialTab?: HubTab;
  /** The user opened a hub page or a tab of it, or went back to the overview. */
  onPlace?(hub: string | undefined, tab: HubTab): void;
}) {
  const [elevated, setElevated] = useState(() => api.elevated());
  const [confirm, setConfirm] = useState<Confirm>();
  const [newLink, setNewLink] = useState<{ name: string; link: string; created: boolean }>();
  const newLinkBox = useRef<HTMLDivElement>(null);
  const confirmBox = useRef<HTMLDivElement>(null);
  const [addingUser, setAddingUser] = useState(false);
  const [audit, setAudit] = useState<AuditEntry[]>();
  const [hubs, setHubs] = useState<AdminHub[]>();
  const [users, setUsers] = useState<AdminUser[]>();
  /** Who is signed in, to mark him in the list of users. */
  const [ownId, setOwnId] = useState<number>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [latest, setLatest] = useState<string>();
  /** The hub page shown instead of the overview (#431). */
  const [openHub, setOpenHub] = useState<string | undefined>(initialHub);
  const [hubTab, setHubTab] = useState<HubTab>(initialTab);
  const goTo = (hub: string | undefined, tab: HubTab) => {
    setOpenHub(hub);
    setHubTab(tab);
    onPlace?.(hub, tab);
  };

  useEffect(() => {
    api.latestFirmware().then(setLatest, () => setLatest(undefined));
  }, [api]);

  // The link is shown only once and stands at the top, the form further down.
  useEffect(() => {
    if (newLink) newLinkBox.current?.scrollIntoView?.({ block: 'center' });
  }, [newLink]);

  // The question stands at the top as well, the list of users further down.
  useEffect(() => {
    if (confirm) confirmBox.current?.scrollIntoView?.({ block: 'center' });
  }, [confirm]);

  const load = useCallback(async () => {
    if (!api.elevated()) {
      // The session ended: ask for a code again (#259).
      setElevated(false);
      return;
    }
    try {
      const [nextHubs, nextUsers, me] = await Promise.all([
        api.adminHubs(),
        // Without the list (older backend) the rest of the view still works.
        api.adminUsers().catch(() => undefined),
        api.me().catch(() => undefined),
      ]);
      setHubs(nextHubs);
      setUsers(nextUsers);
      setOwnId(me?.userId);
      setError(undefined);
    } catch (e) {
      if (needsCode(e)) setElevated(false);
      else setError(errorText(e));
    }
  }, [api]);

  useEffect(() => {
    if (elevated) void load();
  }, [elevated, load]);

  const act = async (run: () => Promise<void>, success: string) => {
    setBusy(true);
    try {
      await run();
      setNotice(success);
      await load();
    } catch (e) {
      if (needsCode(e)) setElevated(false);
      else setNotice(`Das hat nicht geklappt: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const runConfirmed = async () => {
    const c = confirm;
    if (!c) return;
    setConfirm(undefined);
    if (c.action === 'rotate') {
      await act(async () => {
        const result = await api.rotateUser(c.userId);
        setNewLink({ name: result.name, link: setupLink(result.token), created: false });
      }, `Neuer Link für „${c.name}“ erstellt.`);
    } else if (c.action === 'revoke') {
      await act(() => api.revokeUser(c.userId), `„${c.name}“ ist gesperrt.`);
    } else {
      await act(async () => {
        try {
          await api.deleteUser(c.userId);
        } catch (e) {
          // The user may be locked by now: show the list as it is.
          if (!needsCode(e)) await load();
          if (e instanceof ApiError && e.status === 502) {
            throw new Error(
              `Die Anmeldung bei Cognito ließ sich nicht löschen. „${c.name}“ ist gesperrt; bitte später noch einmal löschen.`,
              { cause: e },
            );
          }
          throw e;
        }
      }, `„${c.name}“ ist gelöscht.`);
    }
  };

  const createUser = (name: string, hubIds: string[]) =>
    act(async () => {
      const result = await api.createUser(name, hubIds);
      setNewLink({ name: result.name, link: setupLink(result.token), created: true });
      setAddingUser(false);
    }, `„${name}“ ist angelegt.`);

  const showAudit = async () => {
    try {
      setAudit(await api.adminAudit());
    } catch (e) {
      if (needsCode(e)) setElevated(false);
      else setNotice(`Das Protokoll konnte nicht geladen werden: ${errorText(e)}`);
    }
  };

  if (!elevated) {
    return (
      <section className="g-admin" aria-label="Verwaltung">
        <Unlock api={api} onDone={() => setElevated(true)} />
      </section>
    );
  }

  const t = now();
  const userName = (id?: number) =>
    users?.find((u) => u.userId === id)?.name ??
    hubs?.flatMap((h) => h.users).find((u) => u.userId === id)?.name ??
    `User ${id}`;
  const open = hubs?.find((h) => h.hubId === openHub);

  return (
    <section className="g-admin" aria-label="Verwaltung">
      {notice && (
        <p className="g-notice" role="status">
          {notice}
          <button type="button" className="g-link" onClick={() => setNotice(undefined)}>
            Ausblenden
          </button>
        </p>
      )}
      {confirm && (
        <div ref={confirmBox} className="g-confirm" role="alertdialog" aria-label="Bestätigen">
          <p>{confirmText(confirm)}</p>
          <button
            type="button"
            className="g-btn g-btn--danger"
            disabled={busy}
            onClick={() => void runConfirmed()}
          >
            {CONFIRM_BUTTON[confirm.action]}
          </button>
          <button
            type="button"
            className="g-btn g-btn--quiet"
            onClick={() => setConfirm(undefined)}
          >
            Abbrechen
          </button>
        </div>
      )}
      {newLink && (
        <div ref={newLinkBox} className="g-newlink" role="group" aria-label="Neuer Link">
          <p>
            Neuer Einrichtungslink für „{newLink.name}“. Er wird nur jetzt angezeigt; bitte privat
            weitergeben, zum Beispiel per Signal.
            {!newLink.created && ' Der alte Link funktioniert nicht mehr.'}
          </p>
          <input
            type="text"
            readOnly
            aria-label="Neuer Einrichtungslink"
            value={newLink.link}
            onFocus={(event) => event.target.select()}
          />
          <button
            type="button"
            className="g-btn g-btn--small"
            onClick={() =>
              void navigator.clipboard?.writeText(newLink.link).then(
                () => setNotice('Link kopiert.'),
                () => setNotice('Kopieren ging nicht; bitte den Link von Hand markieren.'),
              )
            }
          >
            Link kopieren
          </button>
          <button
            type="button"
            className="g-btn g-btn--small g-btn--quiet"
            onClick={() => setNewLink(undefined)}
          >
            Link ausblenden
          </button>
        </div>
      )}
      {error && (
        <div className="g-error" role="alert">
          <p>Die Hubs konnten nicht geladen werden: {error}</p>
          <button type="button" className="g-btn" onClick={() => void load()}>
            Nochmal versuchen
          </button>
        </div>
      )}
      {hubs === undefined && !error && <p className="g-hint">Hubs werden geladen …</p>}
      {hubs && hubs.length === 0 && <p className="g-hint">Noch kein Hub angemeldet.</p>}
      {open ? (
        <HubPage
          key={open.hubId}
          api={api}
          hub={open}
          now={t}
          latest={latest}
          busy={busy}
          tab={hubTab}
          onTab={(tab) => goTo(open.hubId, tab)}
          onBack={() => goTo(undefined, 'overview')}
          onReload={() => void load()}
          act={act}
          onConfirm={setConfirm}
        />
      ) : (
        hubs &&
        hubs.length > 0 && (
          <>
            <Attention hubs={hubs} now={t} onOpen={(hubId) => goTo(hubId, 'hints')} />
            <h2>Hubs ({hubs.length})</h2>
            <div className="g-hubcards">
              {hubs.map((hub) => (
                <HubCard
                  key={hub.hubId}
                  api={api}
                  hub={hub}
                  now={t}
                  latest={latest}
                  onOpen={() => goTo(hub.hubId, 'overview')}
                />
              ))}
            </div>
            <section className="g-audit" aria-label="Nutzer">
              <h2>Nutzer</h2>
              {users && (
                <UserList
                  users={users}
                  ownId={ownId}
                  hubs={hubs}
                  busy={busy}
                  onHubs={(user, hubIds) =>
                    void act(
                      () => api.setUserHubs(user.userId, hubIds),
                      `Hubs für „${user.name}“ geändert.`,
                    )
                  }
                  onConfirm={setConfirm}
                />
              )}
              {addingUser ? (
                <NewUserForm
                  hubs={hubs}
                  busy={busy}
                  onCreate={(name, hubIds) => void createUser(name, hubIds)}
                  onCancel={() => setAddingUser(false)}
                />
              ) : (
                <button
                  type="button"
                  className="g-btn g-btn--small g-btn--quiet"
                  onClick={() => setAddingUser(true)}
                >
                  Nutzer anlegen
                </button>
              )}
            </section>
            <ClaudeAccess api={api} hubs={hubs} now={t} busy={busy} act={act} />
            <section className="g-audit" aria-label="Protokoll">
              <h2>Protokoll</h2>
              {audit === undefined ? (
                <button
                  type="button"
                  className="g-btn g-btn--small g-btn--quiet"
                  onClick={() => void showAudit()}
                >
                  Protokoll anzeigen
                </button>
              ) : audit.length === 0 ? (
                <p className="g-hint">Noch nichts protokolliert.</p>
              ) : (
                <ul className="g-audit-list">
                  {audit.map((entry, i) => (
                    <li key={i}>
                      {clockTime(entry.at, t)} · {AUDIT_TEXT[entry.action]}
                      {entry.target !== undefined &&
                        ` (${entry.targetName ?? userName(entry.target)})`}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {api.canSignOut() && (
              <button
                type="button"
                className="g-btn g-btn--small g-btn--quiet g-signout"
                onClick={() => void api.signOut()}
              >
                Als Admin abmelden
              </button>
            )}
          </>
        )
      )}
    </section>
  );
}

const TABS: Array<{ id: HubTab; label: string }> = [
  { id: 'overview', label: 'Übersicht' },
  { id: 'schedule', label: 'Zeitplan' },
  { id: 'battery', label: 'Akku & Daten' },
  { id: 'hints', label: 'Hinweise' },
  { id: 'users', label: 'Nutzer' },
  { id: 'firmware', label: 'Firmware' },
  { id: 'tech', label: 'Technik' },
  { id: 'log', label: 'Protokoll' },
];

/** Hub-level faults that mean the hub is not heard from. */
const silent = (hub: AdminHub) =>
  hub.lastSeen === 0 || hub.faults.some((f) => f.kind === 'hubSilent' || f.kind === 'hubNeverSeen');

/** "OK", "2 Hinweise", "1 Störung", "Keine Meldung" (#431). */
function hubPill(hub: AdminHub): { text: string; tone: 'ok' | 'warn' | 'error' } {
  if (silent(hub)) return { text: 'Keine Meldung', tone: 'error' };
  const errors = hub.faults.filter((f) => f.level === 'error').length;
  if (errors > 0)
    return { text: errors === 1 ? '1 Störung' : `${errors} Störungen`, tone: 'error' };
  const n = hub.faults.length;
  if (n > 0) return { text: n === 1 ? '1 Hinweis' : `${n} Hinweise`, tone: 'warn' };
  return { text: 'OK', tone: 'ok' };
}

/**
 * "Braucht Aufmerksamkeit" (#431): the faults of every hub, errors first,
 * each with the hub it belongs to and a way there.
 */
function Attention({
  hubs,
  now,
  onOpen,
}: {
  hubs: AdminHub[];
  now: number;
  onOpen(hubId: string): void;
}) {
  const items = hubs
    .flatMap((hub) => hub.faults.map((fault) => ({ hub, fault })))
    .sort((a, b) => Number(b.fault.level === 'error') - Number(a.fault.level === 'error'));
  if (items.length === 0) {
    return <p className="g-notice g-notice--ok">Alles in Ordnung.</p>;
  }
  return (
    <section className="g-attention" aria-label="Braucht Aufmerksamkeit">
      <h2>Braucht Aufmerksamkeit ({items.length})</h2>
      <ul>
        {items.map(({ hub, fault }, i) => (
          <li key={i} className={`g-fault g-fault--${fault.level}`}>
            <span>
              {fault.level === 'error' ? 'Störung: ' : 'Hinweis: '}
              {faultText(fault, hub.cameras.find((c) => c.camId === fault.camId)?.name, now)}
            </span>
            <button
              type="button"
              className="g-btn g-btn--small g-btn--quiet"
              aria-label={`${hub.name} öffnen`}
              onClick={() => onOpen(hub.hubId)}
            >
              {hub.name} ›
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function meterClass(percent: number): string {
  if (percent < 20) return 'g-meter g-meter--low';
  return percent < 40 ? 'g-meter g-meter--mid' : 'g-meter';
}

function signalText(hub: AdminHub): string {
  if (hub.uplink === 'modem') {
    return hub.modemSignalDbm !== undefined ? `${hub.modemSignalDbm} dBm` : 'Mobilfunk';
  }
  if (hub.uplink === 'ethernet') return 'LAN';
  if (hub.uplink === 'wifi') return 'WLAN';
  return '–';
}

/** One hub on the overview (#431); the whole card opens the hub page. */
function HubCard({
  api,
  hub,
  now,
  latest,
  onOpen,
}: {
  api: GalleryApi;
  hub: AdminHub;
  now: number;
  latest?: string;
  onOpen(): void;
}) {
  const pill = hubPill(hub);
  const next = hub.schedule?.nextCheckinAt;
  // The battery of the last 30 days (#431); a card without it looks the same.
  const [spark, setSpark] = useState<string>();
  useEffect(() => {
    let live = true;
    api
      .adminHistory(hub.hubId)
      .then((history) => live && setSpark(sparkPoints(history.hub, now)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // `now` moves every minute; the line is loaded once per card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, hub.hubId]);
  return (
    <button
      type="button"
      className="g-hubcard"
      aria-label={`Hub ${hub.name}: ${pill.text}`}
      onClick={onOpen}
    >
      <span className="g-hubcard__head">
        <span className={`g-dot g-dot--${pill.tone}`} aria-hidden="true" />
        <strong>{hub.name}</strong>
        {hub.name !== hub.hubId && <small>{hub.hubId}</small>}
        <span className={`g-pill g-pill--${pill.tone}`}>{pill.text}</span>
      </span>
      <span className="g-hubcard__tiles">
        <span className="g-tile">
          <small>Akku</small>
          {hub.batPercent !== undefined ? `${hub.batPercent} %` : '–'}
        </span>
        <span className="g-tile">
          <small>Signal</small>
          {signalText(hub)}
        </span>
        <span className="g-tile">
          <small>{next !== undefined && next > now ? 'Nächster Kontakt' : 'Kontakt'}</small>
          {next !== undefined && next > now
            ? clockTime(next, now)
            : hub.lastSeen > 0
              ? clockTime(hub.lastSeen, now)
              : 'noch nie'}
        </span>
        <span className="g-tile">
          <small>Firmware</small>
          {hub.firmware ?? '–'}
          {isNewer(latest, hub.firmware) && <span title={`Update ${latest}`}> ↑</span>}
        </span>
      </span>
      {spark && (
        <span className="g-hubcard__spark" title="Akku des Hubs, letzte 30 Tage">
          <svg viewBox="0 0 120 28" preserveAspectRatio="none" aria-hidden="true">
            <polyline points={spark} />
          </svg>
        </span>
      )}
      {hub.cameras.length > 0 && (
        <span className="g-hubcard__cams">
          {hub.cameras.map((c) => (
            <span key={c.camId} className="g-hubcard__cam">
              <span>{c.name}</span>
              <span className={meterClass(c.batPercent)}>
                <span className="g-meter__bar" style={{ width: `${c.batPercent}%` }} />
                <span className="g-meter__text">{c.batPercent} %</span>
              </span>
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

/**
 * One hub for the admin (#431): the facts in tabs, the technical ones on
 * their own so the overview stays readable.
 */
function HubPage({
  api,
  hub,
  now: t,
  latest,
  busy,
  tab,
  onTab,
  onBack,
  onReload,
  act,
  onConfirm: setConfirm,
}: {
  api: GalleryApi;
  hub: AdminHub;
  now: number;
  latest?: string;
  busy: boolean;
  tab: HubTab;
  onTab(tab: HubTab): void;
  onBack(): void;
  /** Load the hubs again (after the schedule editor saved). */
  onReload(): void;
  act(run: () => Promise<void>, success: string): Promise<void>;
  onConfirm(confirm: Confirm): void;
}) {
  const pill = hubPill(hub);
  return (
    <article className="g-hub" aria-label={`Hub ${hub.name}`}>
      <nav className="g-breadcrumb" aria-label="Pfad">
        <button type="button" className="g-link" onClick={onBack}>
          Verwaltung
        </button>{' '}
        › Hub
      </nav>
      <h2>
        <span className={`g-dot g-dot--${pill.tone}`} aria-hidden="true" /> Hub „{hub.name}“
        {hub.name !== hub.hubId && <small> ({hub.hubId})</small>}{' '}
        <span className={`g-pill g-pill--${pill.tone}`}>{pill.text}</span>
      </h2>
      <div className="g-tabs" role="tablist" aria-label={`Hub ${hub.name}`}>
        {TABS.map((x) => (
          <button
            key={x.id}
            type="button"
            role="tab"
            aria-selected={tab === x.id}
            className={tab === x.id ? 'g-tab g-tab--active' : 'g-tab'}
            onClick={() => onTab(x.id)}
          >
            {x.label}
            {x.id === 'hints' && hub.faults.length > 0 && ` (${hub.faults.length})`}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={TABS.find((x) => x.id === tab)?.label}>
        {tab === 'overview' && (
          <>
            <dl className="g-facts">
              <dt>Letzter Kontakt</dt>
              <dd>{hub.lastSeen > 0 ? clockTime(hub.lastSeen, t) : 'noch nie'}</dd>
              {hub.schedule?.nextCheckinAt !== undefined && (
                <>
                  <dt>Nächster Kontakt</dt>
                  <dd>{nextContactText(hub.schedule.nextCheckinAt, t)}</dd>
                </>
              )}
              <dt>Akku</dt>
              <dd>
                {hub.batPercent !== undefined
                  ? `${hub.batPercent} %${chargingText(hub.charging, hub.chargeRate)}`
                  : '–'}
              </dd>
              {hub.batTemperature !== undefined && (
                <>
                  <dt>Akku-Temperatur</dt>
                  <dd>{temperatureText(hub.batTemperature)}</dd>
                </>
              )}
              {hub.uplink && (
                <>
                  <dt>Verbindung</dt>
                  <dd>{uplinkText(hub.uplink, hub.modemSignalDbm, hub.modemOperator)}</dd>
                </>
              )}
              {hub.schedule && (
                <>
                  <dt>Kamera lesen</dt>
                  <dd>
                    {hub.schedule.cameraPlan} ({ORIGIN[hub.schedule.cameraPlanOrigin]})
                  </dd>
                  <dt>Kontakt</dt>
                  <dd>
                    {`${minutes(hub.schedule.checkinIntervalS)} (${ORIGIN[hub.schedule.checkinOrigin]})`}
                    {hub.schedule.sleeps && ', schläft dazwischen'}
                  </dd>
                  {hub.schedule.stretch && (
                    <>
                      <dt>Gestreckt</dt>
                      <dd>{STRETCH[hub.schedule.stretch]}</dd>
                    </>
                  )}
                  {hub.schedule.quiet !== undefined && (
                    <>
                      <dt>Nachtruhe</dt>
                      <dd>
                        {hub.schedule.quiet === 'off'
                          ? 'aus'
                          : `${hub.schedule.quiet.replace('-', '–')} Uhr`}
                        {hub.schedule.quietOrigin && ` (${ORIGIN[hub.schedule.quietOrigin]})`}
                      </dd>
                    </>
                  )}
                  {(hub.schedule.location !== undefined || hub.schedule.locationMissing) && (
                    <>
                      <dt>Standort</dt>
                      <dd>{locationText(hub.schedule)}</dd>
                    </>
                  )}
                  {hub.schedule.energyPermille !== undefined &&
                    hub.schedule.energyPermille < 1000 && (
                      <>
                        <dt>Mehr Kontakte</dt>
                        <dd>{`Akku gut geladen (Faktor ${(hub.schedule.energyPermille / 1000).toFixed(2).replace('.', ',')}, morgens ${hub.schedule.energyMorning ?? '?'} %)`}</dd>
                      </>
                    )}
                </>
              )}
            </dl>
            <table className="g-table">
              <caption>Kameras</caption>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Modell</th>
                  <th scope="col">Akku</th>
                  <th scope="col">SD-Karte</th>
                  <th scope="col">Temp.</th>
                  <th scope="col">Zuletzt gelesen</th>
                  <th scope="col">
                    <span className="g-visually-hidden">Aktion</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {hub.cameras.length === 0 && (
                  <tr>
                    <td colSpan={7}>Noch keine Kamera gemeldet.</td>
                  </tr>
                )}
                {hub.cameras.map((c) => (
                  <tr key={c.camId}>
                    <th scope="row">
                      {c.name}
                      {c.name !== c.camId && <small> {c.camId}</small>}
                      {c.hidden && <small> (ausgeblendet)</small>}
                    </th>
                    <td>
                      {c.model} · {c.firmware}
                    </td>
                    <td>
                      {c.batPercent} %{c.isCharging ? ' (lädt)' : ''}
                    </td>
                    <td>{sdText(c)}</td>
                    <td>{c.temperature !== undefined ? `${c.temperature} °C` : '–'}</td>
                    <td>{c.lastSeen > 0 ? clockTime(c.lastSeen, t) : 'noch nie'}</td>
                    <td>
                      {c.readRequested ? (
                        'Lesen angefordert'
                      ) : (
                        <button
                          type="button"
                          className="g-btn g-btn--plain"
                          disabled={busy}
                          onClick={() =>
                            void act(
                              () => api.readCamera(c.camId),
                              `Kamera „${c.name}“ wird beim nächsten Kontakt gelesen.`,
                            )
                          }
                        >
                          Jetzt lesen
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {tab === 'schedule' && (
          <>
            <ScheduleEditor
              api={api}
              hubId={hub.hubId}
              config={hub.scheduleConfig}
              schedule={hub.schedule}
              cameraCount={hub.cameras.length}
              nextContact={hub.schedule?.nextCheckinAt}
              now={t}
              onSaved={onReload}
            />
            <PowerForm
              key={`${hub.hubId}:${hub.scheduleConfig.powerSetting ?? ''}`}
              hub={hub}
              disabled={busy}
              onSave={(powerSetting) => {
                const config: ScheduleConfig = { ...hub.scheduleConfig };
                if (powerSetting === '') delete config.powerSetting;
                else config.powerSetting = powerSetting;
                return act(
                  () => api.setSchedule(hub.hubId, config),
                  'Der Hub übernimmt die Stromversorgung beim nächsten Kontakt.',
                );
              }}
            />
          </>
        )}
        {tab === 'battery' && (
          <>
            <HistoryPanel
              api={api}
              hubId={hub.hubId}
              now={t}
              quiet={quietHours(hub.schedule?.quiet, hub.schedule?.utcOffsetMin)}
            />
            <UsagePanel api={api} hubId={hub.hubId} now={t} />
          </>
        )}
        {tab === 'hints' &&
          (hub.faults.length === 0 ? (
            <p className="g-notice g-notice--ok">Keine Störungen.</p>
          ) : (
            <ul className="g-faults" aria-label={`Störungen ${hub.name}`}>
              {hub.faults.map((f, i) => (
                <li key={i} className={`g-fault g-fault--${f.level}`}>
                  {f.level === 'error' ? 'Störung: ' : 'Hinweis: '}
                  {faultText(f, hub.cameras.find((c) => c.camId === f.camId)?.name, t)}
                </li>
              ))}
            </ul>
          ))}
        {tab === 'users' && (
          <dl className="g-facts">
            <dt>Nutzer</dt>
            <dd>
              {hub.users.length === 0 ? (
                'keine'
              ) : (
                <ul className="g-users" aria-label={`Nutzer ${hub.name}`}>
                  {hub.users.map((u) => (
                    <li key={u.userId}>
                      {u.name
                        ? `${u.name}${u.role === 'admin' ? ' (Admin)' : ''}`
                        : `User ${u.userId}`}
                      {u.role === 'user' && u.name && (
                        <UserActions
                          userId={u.userId}
                          name={u.name}
                          busy={busy}
                          onConfirm={setConfirm}
                        />
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </dd>
          </dl>
        )}
        {tab === 'firmware' && (
          <dl className="g-facts">
            <dt>Firmware</dt>
            <dd>
              {hub.firmware ?? '–'}
              {isNewer(latest, hub.firmware) && (
                <span className="g-update-available">
                  {' '}
                  · Update verfügbar: {latest} (installiert der Hub selbst beim nächsten Abruf)
                </span>
              )}
            </dd>
            {hub.firmwareChanges && hub.firmwareChanges.length > 0 && (
              <>
                <dt>Firmware-Wechsel</dt>
                <dd>
                  <FirmwareHistory hubName={hub.name} changes={hub.firmwareChanges} now={t} />
                </dd>
              </>
            )}
          </dl>
        )}
        {tab === 'log' && <HubLog api={api} hub={hub} now={t} />}
        {tab === 'tech' && (
          <dl className="g-facts">
            <dt>Hub-ID</dt>
            <dd>{hub.hubId}</dd>
            {hub.uplink && (
              <>
                <dt>Verbindung</dt>
                <dd>{uplinkText(hub.uplink, hub.modemSignalDbm, hub.modemOperator)}</dd>
              </>
            )}
            {hub.memory && (
              <>
                <dt>Speicher</dt>
                <dd>{memoryText(hub.memory)}</dd>
              </>
            )}
            {hub.powerMode && (
              <>
                <dt>Stromversorgung</dt>
                <dd>{hub.powerMode === 'mains' ? 'Netz' : 'Akku'} (beim letzten Kontakt)</dd>
              </>
            )}
            <dt>Kameras</dt>
            <dd>
              {hub.cameras.length === 0
                ? 'keine'
                : hub.cameras.map((c) => `${c.name}: ${c.camId}`).join(', ')}
            </dd>
          </dl>
        )}
      </div>
    </article>
  );
}

/**
 * The log of one hub (#431): what the admin did to its users (new link,
 * locked, shared) and its firmware events, newest first. Admin logins are
 * not about a hub; they stay in the log on the overview.
 */
function HubLog({ api, hub, now }: { api: GalleryApi; hub: AdminHub; now: number }) {
  const [audit, setAudit] = useState<AuditEntry[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api
      .adminAudit()
      .then((entries) => live && setAudit(entries))
      .catch((e: unknown) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [api]);
  if (error) return <p className="g-error">Das Protokoll konnte nicht geladen werden: {error}</p>;
  if (!audit) return <p className="g-hint">Lade …</p>;
  const name = (id: number) => hub.users.find((u) => u.userId === id)?.name ?? `User ${id}`;
  const lines = [
    ...audit
      .filter((e) => e.target !== undefined && hub.users.some((u) => u.userId === e.target))
      .map((e) => ({
        at: e.at,
        text: `${clockTime(e.at, now)} · ${AUDIT_TEXT[e.action]} (${name(e.target ?? 0)})`,
      })),
    ...(hub.firmwareChanges ?? []).map((c) => ({
      at: c.at,
      text: `Firmware ${changeText(c, now)}`,
    })),
  ].sort((a, b) => b.at - a.at);
  if (lines.length === 0) return <p className="g-hint">Noch nichts protokolliert.</p>;
  return (
    <ul className="g-audit-list" aria-label={`Protokoll ${hub.name}`}>
      {lines.map((line, i) => (
        <li key={i}>{line.text}</li>
      ))}
    </ul>
  );
}

/** One firmware event as a line: "v1.2.0 → v1.3.0 (15.11. 05:12), installiert" (#149). */
function changeText(change: FirmwareChangeView, now: number): string {
  const result = change.result ? `, ${UPDATE_RESULT[change.result]}` : '';
  const reason = change.reason
    ? `: ${change.result === 'skipped' ? skipReasonText(change.reason) : change.reason}`
    : '';
  return `${change.from} → ${change.to} (${clockTime(change.at, now)})${result}${reason}`;
}

/** The latest firmware event; the last five (#149) on tap. */
function FirmwareHistory({
  hubName,
  changes,
  now,
}: {
  hubName: string;
  changes: FirmwareChangeView[];
  now: number;
}) {
  const [open, setOpen] = useState(false);
  const [latest] = changes;
  if (!latest) return null;
  return (
    <>
      <span>{changeText(latest, now)}</span>
      {changes.length > 1 && (
        <>
          {' '}
          <button
            type="button"
            className="g-btn g-btn--small g-btn--quiet"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? 'Verlauf ausblenden' : `Verlauf (${changes.length})`}
          </button>
          {open && (
            <ul className="g-plain-list" aria-label={`Firmware-Verlauf ${hubName}`}>
              {changes.map((c) => (
                <li key={`${c.at}-${c.to}-${c.result ?? ''}`}>{changeText(c, now)}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}

/** Battery history of the last 30 days, loaded on request (#76). */
function HistoryPanel({
  api,
  hubId,
  now,
  quiet,
}: {
  api: GalleryApi;
  hubId: string;
  now: number;
  /** The hub's quiet hours (#474): the forecast lets it sleep there. */
  quiet?: QuietHours;
}) {
  const [history, setHistory] = useState<HubHistory>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState(false);

  const toggle = async () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    try {
      setHistory(await api.adminHistory(hubId));
      setError(undefined);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className="g-history">
      <button
        type="button"
        className="g-btn g-btn--plain"
        aria-expanded={open}
        onClick={() => void toggle()}
      >
        {open ? 'Akku-Verlauf ausblenden' : 'Akku-Verlauf (30 Tage)'}
      </button>
      {open && error && <p className="g-error">Verlauf nicht geladen: {error}</p>}
      {open && history && (
        <div className="g-history__charts">
          <BatteryChart label="Hub" samples={history.hub} now={now} quiet={quiet} />
          {history.cameras.map((c) => (
            <BatteryChart
              key={c.camId}
              label={`Kamera „${c.name}“`}
              samples={c.samples}
              now={now}
              camera
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** Data volume of the month with a forecast and the optional plan size (#415). */
function UsagePanel({ api, hubId, now }: { api: GalleryApi; hubId: string; now: number }) {
  const [usage, setUsage] = useState<HubUsage>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState(false);
  const [budget, setBudget] = useState('');

  const load = async () => {
    try {
      const loaded = await api.adminUsage(hubId);
      setUsage(loaded);
      setBudget(loaded.budgetMB !== undefined ? String(loaded.budgetMB) : '');
      setError(undefined);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const toggle = async () => {
    setOpen(!open);
    if (!open) await load();
  };
  const save = async (value: number | undefined) => {
    try {
      await api.setDataBudget(hubId, value);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const parsed = Number(budget);
  const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= 1_000_000;

  return (
    <div className="g-history">
      <button
        type="button"
        className="g-btn g-btn--plain"
        aria-expanded={open}
        onClick={() => void toggle()}
      >
        {open ? 'Datenmenge ausblenden' : 'Datenmenge (Monat)'}
      </button>
      {open && error && <p className="g-error">Datenmenge nicht geladen: {error}</p>}
      {open && usage && (
        <div className="g-usage">
          {usageLines(monthlyUsage(usage.days, now, usage.budgetMB), now).map((line) => (
            <p key={line} className="g-chart__forecast">
              {line}
            </p>
          ))}
          <label>
            Kontingent pro Monat (MB, leer = keins){' '}
            <input
              type="number"
              min={1}
              max={1000000}
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
            />
          </label>{' '}
          <button
            type="button"
            className="g-btn"
            disabled={!valid}
            onClick={() => void save(parsed)}
          >
            Speichern
          </button>{' '}
          {usage.budgetMB !== undefined && (
            <button
              type="button"
              className="g-btn g-btn--plain"
              onClick={() => void save(undefined)}
            >
              Entfernen
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const CHART_W = 320;
const CHART_H = 64;
/** Room around the plot, so lines and the marker are not cut off at the edge. */
const CHART_PAD = 4;
const CHART_BOX_W = CHART_W + 2 * CHART_PAD;
/** The strip with the hub's cell temperature, below the level. */
const TEMPERATURE_H = 36;
const TEMPERATURE_GAP = 10;

/**
 * A small line of the battery level, 0-100 %, over the samples' time span.
 * For a hub that measures it, the cell temperature follows in a strip below.
 * Pointing at it shows the time and value of the nearest sample.
 */
export function BatteryChart({
  label,
  samples,
  now,
  camera = false,
  quiet,
}: {
  label: string;
  samples: Sample[];
  now: number;
  /** Quiet hours of the hub (#474); the forecast steps through them. */
  quiet?: QuietHours;
  /** A camera: if it reports steps only (the TC100), the state is shown, not a rate (#472). */
  camera?: boolean;
}) {
  const [hoverAt, setHoverAt] = useState<number>();
  const points = samples.filter((s) => s.batPercent !== undefined);
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) {
    return (
      <figure className="g-chart">
        <figcaption>{label}: noch keine Werte</figcaption>
      </figure>
    );
  }
  const span = Math.max(1, last.at - first.at);
  // Values taken while charging say little about the level (#421): the line
  // skips them and a tick marks where they were.
  const x = (at: number) => ((at - first.at) / span) * CHART_W;
  const y = (percent: number) => CHART_H - (percent / 100) * CHART_H;
  const charging = (s: Sample) => s.charging ?? (s.batPercent ?? 0) >= 100;
  const lines: string[] = [];
  let current: string[] = [];
  for (const s of points) {
    if (charging(s)) {
      if (current.length > 0) lines.push(current.join(' '));
      current = [];
    } else {
      current.push(`${x(s.at).toFixed(1)},${y(s.batPercent ?? 0).toFixed(1)}`);
    }
  }
  if (current.length > 0) lines.push(current.join(' '));
  const ticks = points.filter(charging).map((s) => x(s.at));
  const summary = `${label}: Akku ${first.batPercent} % → ${last.batPercent} %`;
  const strip = camera ? undefined : temperatureStrip(points);
  const plotH = CHART_H + (strip ? TEMPERATURE_GAP + TEMPERATURE_H : 0);
  const boxH = plotH + 2 * CHART_PAD;
  const level = camera && reportsLevels(samples) ? batteryLevel(samples) : undefined;
  const forecast = level ? undefined : batteryForecast(samples, quiet);
  const hovered = hoverAt === undefined ? undefined : nearestSample(points, hoverAt);
  const point = (event: ReactPointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0) return;
    const px = ((event.clientX - box.left) / box.width) * CHART_BOX_W - CHART_PAD;
    setHoverAt(first.at + (px / CHART_W) * span);
  };
  const leave = () => setHoverAt(undefined);
  return (
    <figure className="g-chart">
      <figcaption>{summary}</figcaption>
      {level && <p className="g-chart__forecast">{levelText(level, now)}</p>}
      {forecast && <p className="g-chart__forecast">{forecastText(forecast, now)}</p>}
      {strip && <p className="g-chart__forecast">{strip.text}</p>}
      <div className="g-chart__plot">
        <svg
          viewBox={`${-CHART_PAD} ${-CHART_PAD} ${CHART_BOX_W} ${boxH}`}
          width={CHART_BOX_W}
          height={boxH}
          role="img"
          aria-label={strip ? `${summary}, ${strip.text}` : summary}
          onPointerDown={point}
          onPointerMove={point}
          onPointerLeave={leave}
          onPointerCancel={leave}
        >
          <line
            x1={0}
            y1={CHART_H * 0.75}
            x2={CHART_W}
            y2={CHART_H * 0.75}
            className="g-chart__low"
          />
          {ticks.map((tx) => (
            <line key={tx} x1={tx} y1={0} x2={tx} y2={plotH} className="g-chart__charging" />
          ))}
          {lines.map((xy) => (
            <polyline key={xy} points={xy} className="g-chart__line" />
          ))}
          {strip && (
            <>
              <line
                x1={0}
                y1={strip.y(0)}
                x2={CHART_W}
                y2={strip.y(0)}
                className="g-chart__freezing"
              />
              {strip.runs.map((run) => (
                <polyline
                  key={run[0]?.at}
                  points={run
                    .map((s) => `${x(s.at).toFixed(1)},${strip.y(s.temperature).toFixed(1)}`)
                    .join(' ')}
                  className="g-chart__temperature"
                />
              ))}
            </>
          )}
          {hovered && (
            <>
              <line
                x1={x(hovered.at)}
                y1={0}
                x2={x(hovered.at)}
                y2={plotH}
                className="g-chart__cursor"
              />
              <circle
                cx={x(hovered.at)}
                cy={y(hovered.batPercent ?? 0)}
                r={4}
                className="g-chart__marker"
              />
            </>
          )}
        </svg>
        {hovered && (
          <div
            className="g-chart__tooltip"
            role="tooltip"
            style={{
              left: `${((x(hovered.at) + CHART_PAD) / CHART_BOX_W) * 100}%`,
              // Shifted by its own share of the width, it stays within the chart.
              transform: `translateX(${(-x(hovered.at) / CHART_W) * 100}%)`,
            }}
          >
            <strong>{hovered.batPercent} %</strong>
            {chargingText(hovered.charging, hovered.chargeRate)}
            {strip && hovered.temperature !== undefined
              ? ` · ${temperatureText(hovered.temperature)}`
              : ''}{' '}
            · {clockTime(hovered.at, now)}
          </div>
        )}
      </div>
    </figure>
  );
}

/**
 * The cell temperature for the strip of `BatteryChart`: runs of samples that
 * have one, the height of a value, and the range as text. The scale always
 * holds 0-10 °C, where the charging stops. Undefined without any value.
 */
function temperatureStrip(samples: Sample[]) {
  const runs: Array<Array<{ at: number; temperature: number }>> = [];
  let run: Array<{ at: number; temperature: number }> = [];
  for (const { at, temperature } of samples) {
    if (temperature === undefined) {
      run = [];
      continue;
    }
    if (run.length === 0) runs.push(run);
    run.push({ at, temperature });
  }
  const values = runs.flat().map((s) => s.temperature);
  if (values.length === 0) return undefined;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const low = Math.min(0, min);
  const high = Math.max(10, max);
  const range =
    min === max ? temperatureText(min) : `${temperatureText(min)} bis ${temperatureText(max)}`;
  return {
    runs,
    y: (celsius: number) =>
      CHART_H + TEMPERATURE_GAP + ((high - celsius) / (high - low)) * TEMPERATURE_H,
    text: `Akku-Temperatur: ${range} (gestrichelt: 0 °C)`,
  };
}

/**
 * The power supply (#197, #431): the admin's alone, so it is not in the
 * schedule editor the user shares.
 */
function PowerForm({
  hub,
  disabled,
  onSave,
}: {
  hub: AdminHub;
  disabled: boolean;
  onSave(power: PowerSetting | ''): Promise<void>;
}) {
  const [power, setPower] = useState<PowerSetting | ''>(hub.scheduleConfig.powerSetting ?? '');
  const powerId = `g-power-${hub.hubId}`;
  return (
    <form
      className="g-editor"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave(power);
      }}
    >
      <fieldset>
        <legend>Stromversorgung (nur Admin)</legend>
        <label htmlFor={powerId}>Stromversorgung</label>
        <select
          id={powerId}
          value={power}
          onChange={(event) => setPower(event.target.value as PowerSetting | '')}
        >
          <option value="">Der Hub behält seine Einstellung</option>
          <option value="auto">Automatisch (Akku erkennen)</option>
          <option value="mains">Netzbetrieb (kein Tiefschlaf)</option>
          <option value="battery">Akkubetrieb (Tiefschlaf)</option>
        </select>
        <p className="g-hint">
          Der Hub speichert die Einstellung, wenn sein Board sie kann, und nutzt sie ab dem nächsten
          Start. Akkubetrieb am Netz-Hub: Er ist dann nur noch zu den Kontaktzeiten erreichbar.
        </p>
        <div className="g-card__actions">
          <button
            type="submit"
            className="g-btn"
            disabled={disabled || power === (hub.scheduleConfig.powerSetting ?? '')}
          >
            Stromversorgung übernehmen
          </button>
        </div>
      </fieldset>
    </form>
  );
}
