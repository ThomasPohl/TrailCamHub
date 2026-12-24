import { STATE_FILTERS, type StateFilter } from './grouping';

export const SETTINGS_TABS = ['cameras', 'schedule', 'battery', 'hints'] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

export const HUB_TABS = [
  'overview',
  'schedule',
  'battery',
  'hints',
  'users',
  'firmware',
  'tech',
  'log',
] as const;
export type HubTab = (typeof HUB_TABS)[number];

/**
 * Where the user is in the gallery. It stands in the fragment of the address,
 * so a reload comes back to it; the browser never sends it to a server.
 * What is left out is the default: the recordings of all cameras, from the top.
 */
export interface Place {
  view: 'gallery' | 'manage' | 'settings' | 'admin';
  /** The chosen camera; undefined for all. */
  cam?: string;
  /** A camera taken in but not read yet, opened in its tab. */
  waiting?: string;
  filter: StateFilter;
  hideEmpty: boolean;
  /** The recording shown large (`recordingKey`), with its video if asked for. */
  show?: string;
  video: boolean;
  /**
   * The camera time of the topmost recording on the screen. A time still finds
   * the right spot when that recording is deleted or new ones have arrived.
   */
  at?: number;
  settingsTab: SettingsTab;
  /** The hub page open in the admin view, and its tab. */
  hub?: string;
  hubTab: HubTab;
}

const oneOf = <T extends string>(all: readonly T[], value: string | null, fallback: T): T =>
  all.find((x) => x === value) ?? fallback;

export function parsePlace(hash: string): Place {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  const text = (key: string) => p.get(key) || undefined;
  const at = p.get('at');
  return {
    view: oneOf(['gallery', 'manage', 'settings', 'admin'], p.get('view'), 'gallery'),
    cam: text('cam'),
    waiting: text('waiting'),
    filter: oneOf(
      STATE_FILTERS.map((f) => f.id),
      p.get('filter'),
      'all',
    ),
    hideEmpty: p.get('empty') === 'hide',
    show: text('show'),
    video: p.get('video') === '1',
    at: at && /^\d{1,12}$/.test(at) ? Number(at) : undefined,
    settingsTab: oneOf(SETTINGS_TABS, p.get('tab'), 'cameras'),
    hub: text('hub'),
    hubTab: oneOf(HUB_TABS, p.get('tab'), 'overview'),
  };
}

/** The fragment without "#"; empty for the start of the gallery. */
export function formatPlace(place: Place): string {
  const p = new URLSearchParams();
  if (place.view !== 'gallery') p.set('view', place.view);
  // Kept in every view: "Zur Galerie" leads back to it.
  if (place.cam) p.set('cam', place.cam);
  if (place.filter !== 'all') p.set('filter', place.filter);
  if (place.hideEmpty) p.set('empty', 'hide');
  if (place.view === 'gallery') {
    if (place.waiting) p.set('waiting', place.waiting);
    if (place.at !== undefined) p.set('at', String(place.at));
    if (place.show) {
      p.set('show', place.show);
      if (place.video) p.set('video', '1');
    }
  }
  if (place.view === 'settings' && place.settingsTab !== 'cameras') p.set('tab', place.settingsTab);
  if (place.view === 'admin' && place.hub) {
    p.set('hub', place.hub);
    if (place.hubTab !== 'overview') p.set('tab', place.hubTab);
  }
  return p.toString();
}
