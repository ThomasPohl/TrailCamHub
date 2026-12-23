import { useCallback, useEffect, useState } from 'react';
import { clockTime, errorText } from './text';
import type { AdminHub, GalleryApi, ServiceAccess } from './types';

/**
 * Read-only access for Claude (#552): switch it on for some hubs, see what to
 * enter in Claude and which connections use it, and end it. The hubs can be
 * changed later in the list of users.
 */
export function ClaudeAccess({
  api,
  hubs,
  now,
  busy,
  act,
}: {
  api: GalleryApi;
  hubs: AdminHub[];
  now: number;
  busy: boolean;
  act(run: () => Promise<void>, success: string): Promise<void>;
}) {
  const [access, setAccess] = useState<ServiceAccess>();
  const [error, setError] = useState<string>();
  const [ending, setEnding] = useState(false);
  const [copied, setCopied] = useState<string>();
  const [chosen, setChosen] = useState<string[]>(() =>
    hubs.length === 1 ? hubs.map((h) => h.hubId) : [],
  );

  const load = useCallback(
    () =>
      api.serviceAccess().then(
        (next) => {
          setAccess(next);
          setError(undefined);
        },
        (e: unknown) => setError(errorText(e)),
      ),
    [api],
  );
  useEffect(() => void load(), [load]);

  // Without Cognito, or with an older backend, there is no such access.
  if (!access?.available && !error) return null;

  const change = async (run: () => Promise<void>, success: string) => {
    await act(run, success);
    await load();
  };
  const copy = (label: string, value: string) =>
    void navigator.clipboard?.writeText(value).then(
      () => setCopied(label),
      () => setCopied(undefined),
    );

  return (
    <section className="g-audit" aria-label="Zugang für Claude">
      <h2>Zugang für Claude</h2>
      {error && (
        <p className="g-error" role="alert">
          Der Zugang konnte nicht geladen werden: {error}
        </p>
      )}
      {access?.available && !access.enabled && (
        <form
          className="g-newuser"
          aria-label="Zugang einschalten"
          onSubmit={(event) => {
            event.preventDefault();
            void change(
              () => api.enableService(chosen),
              'Der Zugang für Claude ist eingeschaltet.',
            );
          }}
        >
          <p className="g-hint">
            Claude kann dann Zustand, Akkus, Datenvolumen, Störungen und das Protokoll lesen, aber
            nichts ändern. Bilder, Standort und Mailadressen bekommt Claude nicht.
          </p>
          <fieldset>
            <legend>Claude sieht diese Hubs</legend>
            {hubs.map((hub) => (
              <label key={hub.hubId}>
                <input
                  type="checkbox"
                  checked={chosen.includes(hub.hubId)}
                  onChange={(event) =>
                    setChosen(
                      event.target.checked
                        ? [...chosen, hub.hubId]
                        : chosen.filter((id) => id !== hub.hubId),
                    )
                  }
                />{' '}
                {hub.name}
              </label>
            ))}
          </fieldset>
          <button type="submit" className="g-btn" disabled={busy || chosen.length === 0}>
            Zugang einschalten
          </button>
        </form>
      )}
      {access?.available && access.enabled && (
        <>
          {access.connections.length === 0 ? (
            <p className="g-hint">Eingeschaltet, aber noch nicht mit Claude verbunden.</p>
          ) : (
            <ul className="g-audit-list" aria-label="Verbindungen">
              {access.connections.map((c) => (
                <li key={c.since}>
                  Verbunden seit {clockTime(c.since, now)} · zuletzt benutzt{' '}
                  {clockTime(c.lastUsed, now)}
                </li>
              ))}
            </ul>
          )}
          <details open={access.connections.length === 0}>
            <summary>In Claude eintragen</summary>
            <p className="g-hint">
              In Claude einen eigenen Connector hinzufügen und diese beiden Werte eintragen. Das
              Feld für das Client-Secret bleibt leer. Danach mit dem Admin-Login anmelden.
            </p>
            {[
              { label: 'Adresse', value: access.url },
              { label: 'OAuth-Client-ID', value: access.clientId ?? '' },
            ].map(({ label, value }) => (
              <div key={label} className="g-copyrow">
                <label>
                  {label}
                  <input
                    type="text"
                    readOnly
                    value={value}
                    onFocus={(event) => event.target.select()}
                  />
                </label>
                <button
                  type="button"
                  className="g-btn g-btn--small g-btn--quiet"
                  aria-label={`${label} kopieren`}
                  onClick={() => copy(label, value)}
                >
                  {copied === label ? 'Kopiert' : 'Kopieren'}
                </button>
              </div>
            ))}
          </details>
          {ending ? (
            <div className="g-confirm" role="alertdialog" aria-label="Zugang beenden">
              <p>
                Zugang für Claude beenden? Claude kann dann sofort nichts mehr lesen und muss später
                neu verbunden werden.
              </p>
              <button
                type="button"
                className="g-btn g-btn--danger"
                disabled={busy}
                onClick={() => {
                  setEnding(false);
                  void change(() => api.endService(), 'Der Zugang für Claude ist beendet.');
                }}
              >
                Zugang beenden
              </button>
              <button type="button" className="g-btn g-btn--quiet" onClick={() => setEnding(false)}>
                Abbrechen
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="g-btn g-btn--small g-btn--quiet g-btn--danger-text"
              disabled={busy}
              onClick={() => setEnding(true)}
            >
              Beenden …
            </button>
          )}
        </>
      )}
    </section>
  );
}
