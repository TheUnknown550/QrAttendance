import { useQuery } from "@tanstack/react-query";
import { Printer, Send } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { api, getErrorMessage, unwrapResponse } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { printCards, type PrintSettings } from "../../lib/card-print";
import type { AttendeeDetail, EventSeries } from "../../types/api";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Select } from "../ui/select";
import { CardPreview } from "./card-preview";

/** Print or reprint an attendee's ID card from the attendee page, using an event's card layout. */
export function AttendeePrintDialog({ attendee, onClose }: { attendee: AttendeeDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const { auth } = useAuth();
  const [seriesId, setSeriesId] = useState(attendee.attendance[0]?.eventSession.eventSeries.id ?? "");
  const [isPrinting, setIsPrinting] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  const seriesQuery = useQuery({
    queryKey: ["event-series", auth?.activeOrganizationId],
    queryFn: async () => unwrapResponse<EventSeries[]>(await api.get("/event-series")),
  });

  const effectiveSeriesId = seriesId || seriesQuery.data?.[0]?.id || "";
  const series = seriesQuery.data?.find((item) => item.id === effectiveSeriesId);

  const settingsQuery = useQuery({
    queryKey: ["print-settings", effectiveSeriesId],
    queryFn: async () => unwrapResponse<PrintSettings>(await api.get(`/event-series/${effectiveSeriesId}/print-settings`)),
    enabled: Boolean(effectiveSeriesId),
  });

  const data = {
    ...attendee,
    eventName: series?.name ?? null,
    sessionTitle: attendee.attendance.find((record) => record.eventSession.eventSeries.id === effectiveSeriesId)?.eventSession.title ?? null,
  };

  async function handlePrint() {
    if (!settingsQuery.data) return;
    setIsPrinting(true);
    setError("");
    try {
      await printCards(settingsQuery.data, [data]);
      onClose();
    } catch (printError) {
      setError(getErrorMessage(printError));
    } finally {
      setIsPrinting(false);
    }
  }

  async function handleSend() {
    setIsSending(true);
    setError("");
    setSent(false);
    try {
      unwrapResponse(await api.post("/print-jobs", { attendeeId: attendee.id, eventSeriesId: effectiveSeriesId }));
      setSent(true);
    } catch (sendError) {
      setError(getErrorMessage(sendError));
    } finally {
      setIsSending(false);
    }
  }

  return (
    <Dialog className="max-w-md" onClose={onClose} open title={t("printing.attendee.title")}>
      <label className="block">
        <span className="mb-2 block text-sm font-medium text-slate-600">{t("printing.eventSeries")}</span>
        <Select onChange={(event) => setSeriesId(event.target.value)} value={effectiveSeriesId}>
          {(seriesQuery.data ?? []).map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </Select>
      </label>

      <div className="mt-5 flex min-h-40 justify-center rounded-[8px] bg-[var(--color-surface-soft)] p-4">
        {settingsQuery.data ? (
          <CardPreview data={data} settings={settingsQuery.data} width={200} />
        ) : (
          <p className="self-center text-sm text-slate-500">
            {settingsQuery.isError ? getErrorMessage(settingsQuery.error) : t("common.loading")}
          </p>
        )}
      </div>

      {error ? <p className="mt-4 rounded-[8px] bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p> : null}
      {sent ? (
        <p className="mt-4 rounded-[8px] bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{t("printing.attendee.sent")}</p>
      ) : null}

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <Link className="text-sm font-medium text-amber-700 hover:text-amber-800" to={`/app/printer?series=${effectiveSeriesId}`}>
          {t("printing.attendee.editLayout")}
        </Link>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={!settingsQuery.data || isSending}
            icon={<Send className="size-4" />}
            onClick={() => void handleSend()}
            type="button"
            variant="secondary"
          >
            {isSending ? t("printing.dialog.sending") : t("printing.attendee.sendToStation")}
          </Button>
          <Button
            disabled={!settingsQuery.data || isPrinting}
            icon={<Printer className="size-4" />}
            onClick={() => void handlePrint()}
            type="button"
          >
            {isPrinting ? t("printing.dialog.printing") : t("printing.attendee.printHere")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
