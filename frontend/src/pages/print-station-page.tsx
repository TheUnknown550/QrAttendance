import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pause, Play, Printer, RotateCcw, Settings2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Select } from "../components/ui/select";
import { api, getErrorMessage, unwrapResponse } from "../lib/api";
import { useAuth } from "../lib/auth";
import { getSampleCardData, printCards, type PrintJob, type PrintJobStatus, type PrintSettings } from "../lib/card-print";
import { usePrintStation } from "../lib/print-station";
import { cn } from "../lib/utils";
import type { EventSeries } from "../types/api";

const STATUS_STYLES: Record<PrintJobStatus, string> = {
  PENDING: "bg-sky-100 text-sky-800",
  CLAIMED: "bg-amber-100 text-amber-800",
  PRINTED: "bg-emerald-100 text-emerald-800",
  FAILED: "bg-rose-100 text-rose-700",
  EXPIRED: "bg-slate-200 text-slate-700",
};

function formatTime(value: string) {
  return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(value));
}

export function PrintStationPage() {
  const { t } = useTranslation();
  const { auth } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [running, setRunning] = useState(true);
  const [testError, setTestError] = useState("");
  const seriesFilter = searchParams.get("series") ?? "";

  const seriesQuery = useQuery({
    queryKey: ["event-series", auth?.activeOrganizationId],
    queryFn: async () => unwrapResponse<EventSeries[]>(await api.get("/event-series")),
  });
  const seriesById = new Map((seriesQuery.data ?? []).map((series) => [series.id, series]));

  const station = usePrintStation({ enabled: running, eventSeriesId: seriesFilter || undefined });

  const jobsQuery = useQuery({
    queryKey: ["print-jobs", auth?.activeOrganizationId, seriesFilter],
    queryFn: async () =>
      unwrapResponse<PrintJob[]>(
        await api.get("/print-jobs", { params: { limit: 30, ...(seriesFilter ? { eventSeriesId: seriesFilter } : {}) } }),
      ),
    refetchInterval: 4000,
  });

  const retryMutation = useMutation({
    mutationFn: async (id: string) => unwrapResponse(await api.post(`/print-jobs/${id}/retry`)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["print-jobs"] }),
  });

  async function testPrint() {
    setTestError("");
    const seriesId = seriesFilter || seriesQuery.data?.[0]?.id;
    if (!seriesId) return;
    try {
      const settings = await queryClient.fetchQuery({
        queryKey: ["print-settings", seriesId],
        queryFn: async () => unwrapResponse<PrintSettings>(await api.get(`/event-series/${seriesId}/print-settings`)),
        staleTime: 30_000,
      });
      await printCards(settings, [getSampleCardData(seriesById.get(seriesId)?.name)]);
    } catch (error) {
      setTestError(getErrorMessage(error));
    }
  }

  const statusLabel = !running
    ? t("printStation.paused")
    : station.printingName
      ? t("printStation.printing", { name: station.printingName })
      : station.online
        ? t("printStation.ready")
        : t("printStation.connecting");

  return (
    <div className="space-y-6">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="max-w-2xl">
            <p className="text-sm font-semibold text-slate-900">{t("printStation.eyebrow")}</p>
            <h1 className="mt-2 font-display text-4xl font-semibold text-slate-900">{t("printStation.title")}</h1>
            <p className="mt-3 text-sm leading-6 text-slate-500">{t("printStation.description")}</p>
          </div>
          <div className="w-full max-w-xs">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-slate-600">{t("printStation.eventFilter")}</span>
              <Select
                onChange={(event) => setSearchParams(event.target.value ? { series: event.target.value } : {})}
                value={seriesFilter}
              >
                <option value="">{t("printStation.allEvents")}</option>
                {(seriesQuery.data ?? []).map((series) => (
                  <option key={series.id} value={series.id}>
                    {series.name}
                  </option>
                ))}
              </Select>
            </label>
          </div>
        </div>

        <div
          className={cn(
            "mt-6 flex flex-wrap items-center justify-between gap-4 rounded-[10px] px-5 py-4",
            !running ? "bg-slate-100" : station.online ? "bg-emerald-50" : "bg-amber-50",
          )}
        >
          <div className="flex min-w-0 items-center gap-3">
            <span
              className={cn(
                "size-3 shrink-0 rounded-full",
                !running ? "bg-slate-400" : station.online ? "animate-pulse bg-emerald-500" : "bg-amber-500",
              )}
            />
            <div className="min-w-0">
              <p className="truncate text-lg font-semibold text-slate-900">{statusLabel}</p>
              <p className="text-sm text-slate-600">
                {t("printStation.printedCount", { count: station.printedCount })}
                {station.lastPollAt ? ` · ${t("printStation.lastChecked", { time: formatTime(new Date(station.lastPollAt).toISOString()) })}` : ""}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              icon={running ? <Pause className="size-4" /> : <Play className="size-4" />}
              onClick={() => setRunning((value) => !value)}
              type="button"
              variant="secondary"
            >
              {running ? t("printStation.pause") : t("printStation.resume")}
            </Button>
            <Button icon={<Printer className="size-4" />} onClick={() => void testPrint()} type="button" variant="secondary">
              {t("printing.station.testPrint")}
            </Button>
            <Link to={seriesFilter ? `/app/printer?series=${seriesFilter}` : "/app/printer"}>
              <Button icon={<Settings2 className="size-4" />} type="button" variant="ghost">
                {t("printing.scanner.settings")}
              </Button>
            </Link>
          </div>
        </div>

        {station.lastError || testError ? (
          <p className="mt-4 rounded-[8px] bg-rose-50 px-4 py-3 text-sm text-rose-700">{testError || station.lastError}</p>
        ) : null}

        <ul className="mt-5 list-disc space-y-1 pl-5 text-sm leading-6 text-slate-500">
          <li>{t("printStation.tipKeepOpen")}</li>
          <li>{t("printStation.tipKiosk")}</li>
          <li>{t("printStation.tipPhones")}</li>
        </ul>
      </Card>

      <Card>
        <p className="text-lg font-semibold text-slate-900">{t("printStation.recent")}</p>
        <div className="mt-4 space-y-2">
          {(jobsQuery.data ?? []).map((job) => (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] bg-[var(--color-surface-soft)] px-4 py-3"
              key={job.id}
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-slate-900">
                  {job.cardData.firstName} {job.cardData.surname}
                </p>
                <p className="truncate text-xs text-slate-500">
                  {[seriesById.get(job.eventSeriesId)?.name ?? job.cardData.eventName, job.cardData.sessionTitle, t(`printStation.source.${job.source === "phone" ? "phone" : "scanner"}`), formatTime(job.createdAt)]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {job.error && job.status !== "PRINTED" ? <p className="mt-1 text-xs text-rose-600">{job.error}</p> : null}
              </div>
              <div className="flex items-center gap-2">
                <span className={cn("rounded-full px-3 py-1 text-xs font-semibold", STATUS_STYLES[job.status])}>
                  {t(`printStation.status.${job.status}`)}
                </span>
                {job.status === "FAILED" || job.status === "EXPIRED" || job.status === "PRINTED" ? (
                  <Button
                    disabled={retryMutation.isPending}
                    icon={<RotateCcw className="size-4" />}
                    onClick={() => retryMutation.mutate(job.id)}
                    type="button"
                    variant="ghost"
                  >
                    {job.status === "PRINTED" ? t("printStation.printAgain") : t("printStation.retry")}
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
          {jobsQuery.data && jobsQuery.data.length === 0 ? (
            <p className="rounded-[8px] bg-[var(--color-surface-soft)] px-4 py-3 text-sm text-slate-500">{t("printStation.empty")}</p>
          ) : null}
          {jobsQuery.isError ? <p className="text-sm text-rose-600">{getErrorMessage(jobsQuery.error)}</p> : null}
        </div>
      </Card>
    </div>
  );
}
