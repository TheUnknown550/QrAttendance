import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, getErrorMessage, unwrapResponse } from "./api";
import { printCards, type PrintJob, type PrintSettings } from "./card-print";

const POLL_INTERVAL_MS = 2000;

export type PrintStationState = {
  online: boolean;
  lastPollAt: number | null;
  printedCount: number;
  printingName: string | null;
  lastError: string;
};

/**
 * Runs a repeating timer. A dedicated worker keeps ticking while the window is in the background
 * (browsers heavily throttle normal timers in hidden tabs); falls back to setInterval if workers
 * are blocked.
 */
function createTicker(callback: () => void, intervalMs: number) {
  let fallbackId: number | null = null;
  let worker: Worker | null = null;

  const startFallback = () => {
    worker?.terminate();
    worker = null;
    if (fallbackId == null) fallbackId = window.setInterval(callback, intervalMs);
  };

  try {
    const blob = new Blob([`setInterval(function(){postMessage(0)}, ${intervalMs});`], { type: "text/javascript" });
    const url = URL.createObjectURL(blob);
    worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = () => callback();
    worker.onerror = () => startFallback();
  } catch {
    startFallback();
  }

  return () => {
    worker?.terminate();
    if (fallbackId != null) window.clearInterval(fallbackId);
  };
}

/**
 * Turns this browser window into a print station: it repeatedly claims print jobs sent from
 * phones/scanners and prints them on this computer's default printer.
 */
export function usePrintStation({ enabled, eventSeriesId }: { enabled: boolean; eventSeriesId?: string }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<PrintStationState>({
    online: false,
    lastPollAt: null,
    printedCount: 0,
    printingName: null,
    lastError: "",
  });

  useEffect(() => {
    if (!enabled) {
      return;
    }

    let cancelled = false;
    let busy = false;

    const getSettings = (seriesId: string) =>
      queryClient.fetchQuery({
        queryKey: ["print-settings", seriesId],
        queryFn: async () => unwrapResponse<PrintSettings>(await api.get(`/event-series/${seriesId}/print-settings`)),
        staleTime: 30_000,
      });

    const tick = async () => {
      if (busy || cancelled) return;
      busy = true;

      try {
        const jobs = unwrapResponse<PrintJob[]>(
          await api.post("/print-jobs/claim", eventSeriesId ? { eventSeriesId } : {}),
        );
        if (cancelled) return;
        setState((current) => ({ ...current, online: true, lastPollAt: Date.now(), lastError: "" }));

        for (const job of jobs) {
          if (cancelled) break;
          const name = `${job.cardData.firstName} ${job.cardData.surname}`.trim();
          setState((current) => ({ ...current, printingName: name }));

          try {
            const settings = await getSettings(job.eventSeriesId);
            await printCards(settings, [job.cardData]);
            await api.post(`/print-jobs/${job.id}/complete`, { success: true });
            setState((current) => ({ ...current, printedCount: current.printedCount + 1 }));
          } catch (error) {
            const message = getErrorMessage(error);
            setState((current) => ({ ...current, lastError: message }));
            await api.post(`/print-jobs/${job.id}/complete`, { success: false, error: message.slice(0, 500) }).catch(() => undefined);
          }
        }

        if (jobs.length > 0) {
          void queryClient.invalidateQueries({ queryKey: ["print-jobs"] });
        }
      } catch (error) {
        if (!cancelled) {
          setState((current) => ({ ...current, online: false, lastError: getErrorMessage(error) }));
        }
      } finally {
        busy = false;
        if (!cancelled) setState((current) => (current.printingName ? { ...current, printingName: null } : current));
      }
    };

    void tick();
    const stop = createTicker(() => void tick(), POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      stop();
    };
  }, [enabled, eventSeriesId, queryClient]);

  return enabled ? state : { ...state, online: false };
}
