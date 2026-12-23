import type { HubHistory, HubRecord, HubUsage } from './model';
import type { Store } from './store/types';

/** How far back the battery history goes (#76). */
export const HISTORY_VIEW_S = 30 * 24 * 60 * 60;

/** Battery and SD samples of a hub and its cameras (#76). */
export async function historyOf(store: Store, hubId: string, now: number): Promise<HubHistory> {
  const since = now - HISTORY_VIEW_S;
  const history: HubHistory = {
    hub: await store.listSamples({ hubId }, since),
    cameras: [],
  };
  for (const camId of await store.listHubCameraIds(hubId)) {
    const camera = await store.getCamera(camId);
    if (!camera || camera.hubId !== hubId) continue;
    history.cameras.push({
      camId,
      name: camera.name,
      samples: await store.listSamples({ camId }, since),
    });
  }
  return history;
}

/** UTC day of a Unix time, `YYYY-MM-DD`. */
export function utcDay(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

/**
 * The day sums of the previous and the current month, with a day of slack on
 * both sides so that the app can assign days to the month of its own time zone.
 */
export async function usageOf(store: Store, hub: HubRecord, at: number): Promise<HubUsage> {
  const now = new Date(at * 1000);
  const previousMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1) / 1000;
  return {
    budgetMB: hub.dataBudgetMB,
    days: await store.listDataUsage(hub.hubId, utcDay(previousMonth - 24 * 3600)),
  };
}
