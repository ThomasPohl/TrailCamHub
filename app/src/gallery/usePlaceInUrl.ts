import { useEffect, useLayoutEffect, useRef } from 'react';
import { formatPlace, type Place } from './place';

/** Safari refuses more than 100 address changes in 30 s, so not on every scroll event. */
const SCROLL_WAIT_MS = 300;

const tiles = () => [...document.querySelectorAll<HTMLElement>('.g-tile[data-time]')];
const timeOf = (tile: HTMLElement) => Number(tile.dataset.time);

/** Where the recordings start on the screen: below the sticky page header and day title. */
function topLine(): number {
  const header = document.querySelector('.g-header')?.getBoundingClientRect().bottom ?? 0;
  const day = document.querySelector('.g-day__head');
  if (!day) return header;
  const sticky = parseFloat(getComputedStyle(day).top) || 0;
  return Math.max(header, sticky + day.getBoundingClientRect().height);
}

/** The time of the topmost recording that is at least half visible; undefined in the first row. */
function topTime(): number | undefined {
  const line = topLine();
  const all = tiles();
  const top = all.findIndex((tile) => {
    const box = tile.getBoundingClientRect();
    return (box.top + box.bottom) / 2 > line;
  });
  return top > 0 ? timeOf(all[top]!) : undefined;
}

/** Scrolls to the recording of that time, or the nearest one if it is gone. */
function scrollToTime(time: number): void {
  const off = (tile: HTMLElement) => Math.abs(timeOf(tile) - time);
  let tile: HTMLElement | undefined;
  for (const x of tiles()) {
    // Two of the same second: the kept one was the first of its row (`topTime`).
    if (
      !tile ||
      off(x) < off(tile) ||
      (off(x) === off(tile) && x.getBoundingClientRect().left < tile.getBoundingClientRect().left)
    ) {
      tile = x;
    }
  }
  if (tile) window.scrollBy(0, tile.getBoundingClientRect().top - topLine());
}

function write(place: Place): void {
  const { hash, pathname, search } = window.location;
  // A set-up link opened in this tab: it is taken in by the next reload.
  if (new URLSearchParams(hash.slice(1)).has('token')) return;
  const next = formatPlace(place);
  if (next === hash.slice(1)) return;
  try {
    window.history.replaceState(window.history.state, '', pathname + search + (next && `#${next}`));
    // The browser would restore a pixel position before the recordings are loaded.
    window.history.scrollRestoration = place.at === undefined ? 'auto' : 'manual';
  } catch {
    // Too many changes: the next one writes the place again.
  }
}

/**
 * Keeps the address in step with `place`, including the scroll position in the
 * list, and scrolls back to `startAt` once after a reload. `listed` says that
 * the recordings are on the screen; `listVersion` changes with them.
 */
export function usePlaceInUrl(
  place: Place,
  startAt: number | undefined,
  listed: boolean,
  listVersion: unknown,
): void {
  const pending = useRef(startAt);
  // Without what may change while the recordings still load.
  const list = formatPlace({ ...place, at: undefined, show: undefined });
  const startList = useRef(list);
  const full = formatPlace(place);

  useLayoutEffect(() => {
    // The user went somewhere else before the recordings were there.
    if (list !== startList.current) pending.current = undefined;
    if (!listed || pending.current === undefined) return;
    scrollToTime(pending.current);
    pending.current = undefined;
  }, [list, listed, listVersion]);

  const latest = useRef(() => {});
  useEffect(() => {
    latest.current = () =>
      write({ ...place, at: pending.current ?? (listed ? topTime() : undefined) });
  });

  useEffect(() => latest.current(), [full, listed, listVersion]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      clearTimeout(timer);
      timer = setTimeout(() => latest.current(), SCROLL_WAIT_MS);
    };
    // Scrolled and reloaded at once: do not wait for the timer.
    const onLeave = () => latest.current();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', onLeave);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', onLeave);
    };
  }, []);
}
