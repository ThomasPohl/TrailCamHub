import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DemoGalleryApi } from './demo';
import { memoryEmptyStore } from './emptyDetector';
import { GalleryApp, type FolderOps } from './GalleryApp';
import { formatPlace, parsePlace } from './place';

const folder: FolderOps = {
  folderState: async () => ({ kind: 'none' }),
  chooseFolder: async () => ({ kind: 'none' }),
  allowFolder: async () => ({ kind: 'none' }),
  saveToFolder: async () => undefined,
  downloadFile: () => undefined,
};
const NOW = 1_000_000;
const open = (admin = false) =>
  render(
    <GalleryApp
      api={new DemoGalleryApi(() => NOW, 20, admin)}
      folder={folder}
      now={() => NOW}
      pollMs={0}
      empty={{ store: memoryEmptyStore(), loadFrame: async () => undefined }}
    />,
  );
const hash = () => new URLSearchParams(window.location.hash.slice(1));
const setHash = (value: string) => window.history.replaceState(null, '', `#${value}`);

afterEach(() => vi.restoreAllMocks());

describe('place in the address', () => {
  it('is empty for the start of the gallery', () => {
    expect(formatPlace(parsePlace(''))).toBe('');
  });

  it.each([
    'cam=abc&filter=ready&empty=hide&at=1700000000&show=abc%2F12&video=1',
    'waiting=hub-1%2FAA%3ABB',
    'view=manage&cam=abc',
    'view=settings&tab=battery',
    'view=admin&hub=hub-1&tab=firmware',
  ])('reads what it wrote: %s', (value) => {
    expect(formatPlace(parsePlace(`#${value}`))).toBe(value);
  });

  it('ignores values it does not know', () => {
    expect(formatPlace(parsePlace('#view=x&filter=y&at=-3&tab=z&other=1'))).toBe('');
  });
});

describe('reload of the gallery', () => {
  it('comes back to the camera and the large picture', async () => {
    const first = open();
    fireEvent.click(await screen.findByRole('tab', { name: 'Garten' }));
    await screen.findByRole('heading', { name: 'Kamera „Garten“' });
    fireEvent.click((await screen.findAllByRole('button', { name: /^Groß anzeigen/ }))[2]!);
    await waitFor(() => expect(hash().get('show')).toBeTruthy());
    const address = window.location.hash;
    first.unmount();

    open();
    expect(await screen.findByRole('heading', { name: 'Kamera „Garten“' })).toBeInTheDocument();
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(window.location.hash).toBe(address);
  });

  it('comes back to a tab of the settings, which start at the first one otherwise', async () => {
    const first = open();
    fireEvent.click(await screen.findByRole('button', { name: 'Einstellungen' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Hinweise' }));
    expect(hash().get('tab')).toBe('hints');
    first.unmount();

    open();
    expect(await screen.findByRole('tab', { name: 'Hinweise', selected: true })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Zur Galerie' }));
    expect(window.location.hash).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Einstellungen' }));
    expect(screen.getByRole('tab', { name: 'Kameras', selected: true })).toBeVisible();
  });

  it('comes back to a hub page of the admin view', async () => {
    setHash('view=admin');
    const first = open(true);
    const admin = await screen.findByRole('region', { name: 'Verwaltung' });
    fireEvent.click((await within(admin).findAllByRole('button', { name: /^Hub / }))[0]!);
    fireEvent.click(await screen.findByRole('tab', { name: 'Technik' }));
    expect(hash().get('hub')).toBeTruthy();
    first.unmount();

    open(true);
    expect(await screen.findByRole('tab', { name: 'Technik', selected: true })).toBeVisible();
  });

  it('shows the gallery when the user is no admin (any more)', async () => {
    setHash('view=admin&hub=hub-1');
    open(false);
    expect(await screen.findAllByRole('listitem')).not.toHaveLength(0);
    expect(screen.queryByRole('region', { name: 'Verwaltung' })).not.toBeInTheDocument();
    expect(window.location.hash).toBe('');
  });

  it('falls back to all cameras when the camera is gone', async () => {
    setHash('cam=gone');
    open();
    expect(
      await screen.findByRole('tab', { name: 'Alle Kameras', selected: true }),
    ).toBeInTheDocument();
    await waitFor(() => expect(window.location.hash).toBe(''));
  });

  it('scrolls to the recording of the time, or the nearest one', async () => {
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => undefined);
    const first = open();
    await screen.findAllByRole('listitem');
    const times = [...document.querySelectorAll<HTMLElement>('.g-tile')].map((x) =>
      Number(x.dataset.time),
    );
    first.unmount();
    expect(scrollBy).not.toHaveBeenCalled();

    const target = times.find((time) => time < times[4]!)!;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const time = Number((this as HTMLElement).dataset.time);
      return new DOMRect(0, time === target ? 4321 : 0, 0, 0);
    });
    // One second newer than the target: that recording does not exist.
    setHash(`at=${target + 1}`);
    open();
    await screen.findAllByRole('listitem');
    expect(scrollBy).toHaveBeenCalledTimes(1);
    expect(scrollBy).toHaveBeenCalledWith(0, 4321);
  });

  it('leaves a set-up link in the address alone', async () => {
    open();
    await screen.findAllByRole('listitem');
    setHash('token=1.x');
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Garten' }));
    });
    expect(window.location.hash).toBe('#token=1.x');
  });
});
