import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Scanner } from "@yudiel/react-qr-scanner";
import {
  Camera,
  CircleCheckBig,
  Copy,
  Maximize2,
  OctagonAlert,
  Printer,
  ScanLine,
  Search,
  Share2,
  Sheet,
  Smartphone,
  UserSearch,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { BrandBadge } from "../components/brand/brand-badge";
import { PrintCardDialog } from "../components/printing/print-card-dialog";
import { PhotoCaptureOverlay } from "../components/scanner/photo-capture-overlay";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { LanguageToggle } from "../components/ui/language-toggle";
import { Select } from "../components/ui/select";
import { ThemeToggle } from "../components/ui/theme-toggle";
import { api, getErrorMessage, unwrapResponse } from "../lib/api";
import { useAuth } from "../lib/auth";
import {
  DEVICE_MODE_KEYS,
  printCards,
  readDevicePrintMode,
  writeDevicePrintMode,
  type CardData,
  type DevicePrintMode,
  type PrintSettings,
} from "../lib/card-print";
import { usePrintStation } from "../lib/print-station";
import { formatDate, resolveMediaUrl } from "../lib/utils";
import type {
  EventSeries,
  EventSeriesSettings,
  EventSessionDetail,
  PublicScannerSession,
  ScanResult,
  ScannerShareLink,
} from "../types/api";

type ScannedAttendee = NonNullable<ScanResult["attendee"]>;

type CheckInPayload = {
  qrToken: string;
  eventSessionId: string;
};

const DEFAULT_SETTINGS: EventSeriesSettings = {
  requireCheckInApproval: true,
  showOrganizationName: true,
  showAttendeeType: true,
  showPhone: true,
  showEmail: true,
  showAttendeeNumber: true,
  requireCheckInPhoto: false,
};

function useStatusLabel() {
  const { t } = useTranslation();

  return (status: ScanResult["status"]) => {
    switch (status) {
      case "found":
        return t("scanner.status.found");
      case "success":
        return t("scanner.status.success");
      case "already_checked_in":
        return t("scanner.status.alreadyCheckedIn");
      case "invalid_qr":
        return t("scanner.status.invalidQr");
      case "wrong_event_session":
        return t("scanner.status.wrongEventSession");
      default:
        return status;
    }
  };
}

function AttendeeScanMeta({
  attendee,
  settings,
}: {
  attendee: NonNullable<ScanResult["attendee"]>;
  settings: EventSeriesSettings;
}) {
  const { t } = useTranslation();
  const orgAndType = [
    settings.showOrganizationName ? attendee.organizationName : null,
    settings.showAttendeeType ? attendee.attendeeType : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      {settings.showEmail ? (
        <p className="mt-1 break-words text-sm text-slate-500">{attendee.email ?? t("scanner.noEmail")}</p>
      ) : null}
      {orgAndType ? <p className="mt-1 break-words text-xs text-slate-500">{orgAndType}</p> : null}
      {settings.showPhone && attendee.phone ? (
        <p className="mt-1 break-words text-xs text-slate-500">{attendee.phone}</p>
      ) : null}
      {settings.showAttendeeNumber && attendee.attendeeNumber != null ? (
        <p className="mt-1 break-words text-xs text-slate-500">{t("scanner.ticketNumber", { number: attendee.attendeeNumber })}</p>
      ) : null}
    </>
  );
}

function ExpandableAttendeePhoto({
  src,
  alt,
  className,
  onExpand,
}: {
  src: string;
  alt: string;
  className: string;
  onExpand: (image: { src: string; alt: string }) => void;
}) {
  return (
    <div className="relative">
      <img alt={alt} className={className} src={src} />
      <button
        aria-label={alt}
        className="absolute bottom-2 right-2 flex size-8 items-center justify-center rounded-full bg-black/60 text-white transition hover:bg-black/80"
        onClick={() => onExpand({ src, alt })}
        type="button"
      >
        <Maximize2 className="size-4" />
      </button>
    </div>
  );
}

function ImageLightbox({ image, onClose }: { image: { src: string; alt: string }; onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-6"
      onClick={onClose}
    >
      <button
        aria-label="Close"
        className="absolute right-4 top-4 flex size-9 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20"
        onClick={onClose}
        type="button"
      >
        <X className="size-5" />
      </button>
      <img
        alt={image.alt}
        className="max-h-full max-w-full rounded-xl object-contain"
        onClick={(event) => event.stopPropagation()}
        src={image.src}
      />
    </div>
  );
}

export function ScannerPage() {
  const { token } = useParams();
  const [searchParams] = useSearchParams();
  const preselectedSessionId = searchParams.get("session");
  const { t } = useTranslation();
  const getStatusLabel = useStatusLabel();
  const { auth } = useAuth();
  const queryClient = useQueryClient();
  const isPublicScanner = Boolean(token);
  const [selectedSessionId, setSelectedSessionId] = useState("");
  const [lastResult, setLastResult] = useState<ScanResult | null>(null);
  const [pendingQrToken, setPendingQrToken] = useState("");
  const [scannerError, setScannerError] = useState("");
  const [manualToken, setManualToken] = useState("");
  const [shareFeedback, setShareFeedback] = useState("");
  const recentTokenRef = useRef("");
  const resumeTimeoutRef = useRef<number | null>(null);
  const shareFeedbackTimeoutRef = useRef<number | null>(null);
  const recentTokenTimeoutRef = useRef<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [isCapturingPhoto, setIsCapturingPhoto] = useState(false);
  const [expandedImage, setExpandedImage] = useState<{ src: string; alt: string } | null>(null);
  const [manualSearch, setManualSearch] = useState("");
  const [manualPhotoCaptureAttendeeId, setManualPhotoCaptureAttendeeId] = useState<string | null>(null);
  const deviceModeKey = isPublicScanner ? DEVICE_MODE_KEYS.phone : DEVICE_MODE_KEYS.app;
  // Phones send cards to the print station by default; the signed-in scanner (e.g. the PC opened by the launcher) prints itself.
  const [deviceMode, setDeviceMode] = useState<DevicePrintMode>(() =>
    readDevicePrintMode(deviceModeKey, isPublicScanner ? "station" : "local"),
  );
  const [printJob, setPrintJob] = useState<{ data: CardData; reprint: boolean; attendeeId: string } | null>(null);
  const [printNotice, setPrintNotice] = useState("");
  const printNoticeTimeoutRef = useRef<number | null>(null);

  const seriesQuery = useQuery({
    queryKey: ["event-series", auth?.activeOrganizationId],
    queryFn: async () => unwrapResponse<EventSeries[]>(await api.get("/event-series")),
    enabled: !isPublicScanner,
  });

  const publicSessionQuery = useQuery({
    queryKey: ["public-scanner-session", token],
    queryFn: async () =>
      unwrapResponse<PublicScannerSession>(await api.get(`/public/scan/${token}`)),
    enabled: isPublicScanner && Boolean(token),
  });

  const sessionOptions = useMemo(
    () =>
      (seriesQuery.data ?? []).flatMap((series) =>
        series.sessions.map((session) => ({
          id: session.id,
          label: `${series.name} - ${session.title}`,
          seriesId: series.id,
          seriesName: series.name,
          title: session.title,
          sessionDate: session.sessionDate,
        })),
      ),
    [seriesQuery.data],
  );

  const selectedSession = sessionOptions.find((session) => session.id === selectedSessionId);
  const publicSession = publicSessionQuery.data?.session;
  const currentSessionId = isPublicScanner ? publicSession?.id ?? "" : selectedSessionId;
  const currentSeriesId = isPublicScanner ? publicSession?.eventSeries.id : selectedSession?.seriesId;
  const currentSeriesName = isPublicScanner ? publicSession?.eventSeries.name : selectedSession?.seriesName;
  const currentSessionTitle = isPublicScanner ? publicSession?.title : selectedSession?.title;
  const currentSeriesSettings: EventSeriesSettings =
    (isPublicScanner ? publicSession?.eventSeries : seriesQuery.data?.find((series) => series.id === currentSeriesId)) ??
    DEFAULT_SETTINGS;

  const manualCheckInSessionQuery = useQuery({
    queryKey: ["event-session", auth?.activeOrganizationId, currentSeriesId, currentSessionId],
    queryFn: async () =>
      unwrapResponse<EventSessionDetail>(await api.get(`/event-series/${currentSeriesId}/sessions/${currentSessionId}`)),
    enabled: !isPublicScanner && Boolean(currentSeriesId) && Boolean(currentSessionId),
  });

  const printSettingsQuery = useQuery({
    queryKey: ["print-settings", isPublicScanner ? `public:${token}` : currentSeriesId],
    queryFn: async () =>
      unwrapResponse<PrintSettings>(
        await api.get(isPublicScanner ? `/public/scan/${token}/print-settings` : `/event-series/${currentSeriesId}/print-settings`),
      ),
    enabled: isPublicScanner ? Boolean(token) : Boolean(currentSeriesId),
  });
  const printSettings = printSettingsQuery.data;
  const printingAvailable = Boolean(printSettings && printSettings.mode !== "off");

  // A signed-in scanner that prints locally also acts as the print station for phones scanning this event.
  const station = usePrintStation({
    enabled: !isPublicScanner && deviceMode === "local" && printingAvailable && Boolean(currentSeriesId),
    eventSeriesId: currentSeriesId,
  });

  function changeDeviceMode(mode: DevicePrintMode) {
    setDeviceMode(mode);
    writeDevicePrintMode(deviceModeKey, mode);
  }

  async function sendToStation(attendeeId: string, qrToken: string) {
    if (isPublicScanner) {
      unwrapResponse(await api.post(`/public/scan/${token}/print-jobs`, { qrToken }));
    } else {
      unwrapResponse(
        await api.post("/print-jobs", {
          attendeeId,
          eventSeriesId: currentSeriesId,
          eventSessionId: currentSessionId || undefined,
        }),
      );
    }
  }

  function pushPrintNotice(message: string) {
    setPrintNotice(message);
    if (printNoticeTimeoutRef.current) window.clearTimeout(printNoticeTimeoutRef.current);
    printNoticeTimeoutRef.current = window.setTimeout(() => setPrintNotice(""), 3000);
  }

  function buildCardData(attendee: ScannedAttendee, qrToken: string): CardData {
    return {
      ...attendee,
      qrToken,
      eventName: currentSeriesName ?? null,
      sessionTitle: currentSessionTitle ?? null,
    };
  }

  /**
   * After a check-in, prints the attendee's card (auto mode) or opens the "Print ID card?" prompt.
   * Returns true when a prompt is now open, so callers keep the scanner paused until it closes.
   */
  function offerPrint(status: ScanResult["status"], attendee: ScannedAttendee | undefined, qrToken: string) {
    if (deviceMode === "off" || !printSettings || printSettings.mode === "off" || !attendee || !qrToken) {
      return false;
    }

    const data = buildCardData(attendee, qrToken);

    if (status === "success") {
      if (printSettings.mode === "auto") {
        const name = `${attendee.firstName} ${attendee.surname}`;
        const work = deviceMode === "station" ? sendToStation(attendee.id, qrToken) : printCards(printSettings, [data]);
        work.then(
          () =>
            pushPrintNotice(
              deviceMode === "station"
                ? t("printing.scanner.sentToStation", { name })
                : t("printing.scanner.sentToPrinter", { name }),
            ),
          (error) => pushPrintNotice(getErrorMessage(error)),
        );
        return false;
      }
      setPrintJob({ data, reprint: false, attendeeId: attendee.id });
      return true;
    }

    if (status === "already_checked_in" && printSettings.offerReprintOnDuplicate) {
      setPrintJob({ data, reprint: true, attendeeId: attendee.id });
      return true;
    }

    return false;
  }

  function closePrintJob() {
    setPrintJob(null);
    if (lastResult?.status !== "found" && !isCapturingPhoto) {
      setPaused(false);
    }
  }

  const manualAttendedById = useMemo(
    () => new Map((manualCheckInSessionQuery.data?.attendance ?? []).map((record) => [record.attendeeId, record])),
    [manualCheckInSessionQuery.data?.attendance],
  );

  const manualCheckInRows = useMemo(() => {
    const normalizedSearch = manualSearch.trim().toLowerCase();
    const attendees = manualCheckInSessionQuery.data?.allAttendees ?? [];

    return attendees
      .filter((attendee) => {
        if (!normalizedSearch) {
          return true;
        }

        return [
          attendee.firstName,
          attendee.surname,
          attendee.organizationName ?? "",
          attendee.attendeeType ?? "",
          attendee.email ?? "",
          attendee.phone ?? "",
        ].some((value) => value.toLowerCase().includes(normalizedSearch));
      })
      .map((attendee) => ({
        attendee,
        attendanceRecord: manualAttendedById.get(attendee.id) ?? null,
      }))
      .sort((left, right) => {
        const byFirstName = left.attendee.firstName.localeCompare(right.attendee.firstName);
        if (byFirstName !== 0) {
          return byFirstName;
        }
        return left.attendee.surname.localeCompare(right.attendee.surname);
      });
  }, [manualAttendedById, manualSearch, manualCheckInSessionQuery.data?.allAttendees]);

  function invalidateManualCheckInQueries() {
    queryClient.invalidateQueries({ queryKey: ["event-series", auth?.activeOrganizationId] });
    queryClient.invalidateQueries({
      queryKey: ["event-session", auth?.activeOrganizationId, currentSeriesId, currentSessionId],
    });
  }

  const manualMarkAttendedMutation = useMutation({
    mutationFn: async (attendeeId: string) =>
      unwrapResponse(
        await api.post(`/event-series/${currentSeriesId}/sessions/${currentSessionId}/attendance`, {
          attendeeId,
        }),
      ),
    onSuccess: (_result, attendeeId) => {
      invalidateManualCheckInQueries();
      offerManualPrint(attendeeId);
    },
  });

  const manualMarkAttendedWithPhotoMutation = useMutation({
    mutationFn: async ({ attendeeId, photo }: { attendeeId: string; photo: Blob }) => {
      const formData = new FormData();
      formData.append("attendeeId", attendeeId);
      formData.append("photo", photo, "check-in.jpg");
      return unwrapResponse(
        await api.post(`/event-series/${currentSeriesId}/sessions/${currentSessionId}/attendance`, formData),
      );
    },
    onSuccess: (_result, variables) => {
      setManualPhotoCaptureAttendeeId(null);
      invalidateManualCheckInQueries();
      offerManualPrint(variables.attendeeId);
    },
  });

  function offerManualPrint(attendeeId: string, reprint = false) {
    const attendee = manualCheckInSessionQuery.data?.allAttendees.find((item) => item.id === attendeeId);
    if (!attendee) return;
    if (reprint) {
      // Explicit reprint from the attendee list always opens the prompt.
      if (!printSettings || printSettings.mode === "off") return;
      if (deviceMode === "off") return;
      setPrintJob({ data: buildCardData(attendee, attendee.qrToken), reprint: true, attendeeId: attendee.id });
      setPaused(true);
      return;
    }
    if (offerPrint("success", attendee, attendee.qrToken)) {
      setPaused(true);
    }
  }

  function handleManualMarkAttended(attendeeId: string) {
    if (currentSeriesSettings.requireCheckInPhoto) {
      manualMarkAttendedWithPhotoMutation.reset();
      setManualPhotoCaptureAttendeeId(attendeeId);
      return;
    }

    manualMarkAttendedMutation.mutate(attendeeId);
  }

  useEffect(() => {
    if (isPublicScanner || selectedSessionId || sessionOptions.length === 0) {
      return;
    }

    const preselected = preselectedSessionId
      ? sessionOptions.find((session) => session.id === preselectedSessionId)
      : undefined;

    setSelectedSessionId(preselected?.id ?? sessionOptions[0].id);
  }, [isPublicScanner, preselectedSessionId, selectedSessionId, sessionOptions]);

  useEffect(() => {
    return () => {
      if (resumeTimeoutRef.current) {
        window.clearTimeout(resumeTimeoutRef.current);
      }

      if (shareFeedbackTimeoutRef.current) {
        window.clearTimeout(shareFeedbackTimeoutRef.current);
      }
      if (recentTokenTimeoutRef.current) {
        window.clearTimeout(recentTokenTimeoutRef.current);
      }
      if (printNoticeTimeoutRef.current) {
        window.clearTimeout(printNoticeTimeoutRef.current);
      }
    };
  }, []);

  const shareLinkQuery = useQuery({
    queryKey: ["scanner-share-link", auth?.activeOrganizationId, selectedSessionId],
    queryFn: async () =>
      unwrapResponse<ScannerShareLink>(
        await api.get(`/scan/sessions/${selectedSessionId}/share-link`),
      ),
    enabled: !isPublicScanner && Boolean(selectedSessionId),
  });

  const shareUrl = shareLinkQuery.data
    ? new URL(shareLinkQuery.data.path, window.location.origin).toString()
    : "";

  const lookupMutation = useMutation({
    mutationFn: async (payload: CheckInPayload | { qrToken: string }) =>
      isPublicScanner
        ? unwrapResponse<ScanResult>(await api.post(`/public/scan/${token}/lookup`, payload))
        : unwrapResponse<ScanResult>(await api.post("/scan/lookup", payload)),
    onSuccess: (result, variables) => {
      setLastResult(result);
      setPaused(true);

      if (result.status === "found") {
        // Wait for the user to press "Check in" before recording attendance.
        return;
      }

      if (resumeTimeoutRef.current) {
        window.clearTimeout(resumeTimeoutRef.current);
      }
      if (offerPrint(result.status, result.attendee, variables.qrToken)) {
        return;
      }
      resumeTimeoutRef.current = window.setTimeout(() => setPaused(false), 2200);
    },
  });

  const checkInMutation = useMutation({
    mutationFn: async (payload: CheckInPayload | { qrToken: string }) =>
      isPublicScanner
        ? unwrapResponse<ScanResult>(await api.post(`/public/scan/${token}/check-in`, payload))
        : unwrapResponse<ScanResult>(await api.post("/scan/check-in", payload)),
    onSuccess: (result, variables) => {
      setLastResult(result);
      setPaused(true);
      if (resumeTimeoutRef.current) {
        window.clearTimeout(resumeTimeoutRef.current);
      }
      if (offerPrint(result.status, result.attendee, variables.qrToken)) {
        return;
      }
      resumeTimeoutRef.current = window.setTimeout(() => setPaused(false), 2200);
    },
  });

  const checkInWithPhotoMutation = useMutation({
    mutationFn: async ({ qrToken, photo }: { qrToken: string; photo: Blob }) => {
      const formData = new FormData();
      formData.append("qrToken", qrToken);
      formData.append("photo", photo, "check-in.jpg");
      return unwrapResponse<ScanResult>(await api.post(`/public/scan/${token}/check-in-with-photo`, formData));
    },
    onSuccess: (result, variables) => {
      setIsCapturingPhoto(false);
      setLastResult(result);
      setPaused(true);
      if (resumeTimeoutRef.current) {
        window.clearTimeout(resumeTimeoutRef.current);
      }
      if (offerPrint(result.status, result.attendee, variables.qrToken)) {
        return;
      }
      resumeTimeoutRef.current = window.setTimeout(() => setPaused(false), 2200);
    },
  });

  function submitToken(qrToken: string) {
    if (!currentSessionId || lookupMutation.isPending || checkInMutation.isPending || !qrToken) {
      return;
    }

    if (recentTokenRef.current === qrToken) {
      return;
    }

    recentTokenRef.current = qrToken;
    setScannerError("");
    setPendingQrToken(qrToken);

    const payload = isPublicScanner ? { qrToken } : { qrToken, eventSessionId: currentSessionId };
    // Approval-required events review the attendee first; otherwise check in immediately on scan.
    const mutation = currentSeriesSettings.requireCheckInApproval ? lookupMutation : checkInMutation;

    mutation.mutate(payload, {
      onSettled: () => {
        if (recentTokenTimeoutRef.current) window.clearTimeout(recentTokenTimeoutRef.current);
        recentTokenTimeoutRef.current = window.setTimeout(() => {
          recentTokenRef.current = "";
        }, 1800);
      },
    });
  }

  function confirmCheckIn() {
    if (!currentSessionId || !pendingQrToken || checkInMutation.isPending) {
      return;
    }

    if (isPublicScanner && currentSeriesSettings.requireCheckInPhoto) {
      checkInWithPhotoMutation.reset();
      setIsCapturingPhoto(true);
      return;
    }

    checkInMutation.mutate(
      isPublicScanner ? { qrToken: pendingQrToken } : { qrToken: pendingQrToken, eventSessionId: currentSessionId },
    );
  }

  function submitCheckInWithPhoto(photo: Blob) {
    if (!pendingQrToken || checkInWithPhotoMutation.isPending) {
      return;
    }

    checkInWithPhotoMutation.mutate({ qrToken: pendingQrToken, photo });
  }

  function dismissReview() {
    if (resumeTimeoutRef.current) {
      window.clearTimeout(resumeTimeoutRef.current);
    }
    setLastResult(null);
    setPendingQrToken("");
    setPaused(false);
    setIsCapturingPhoto(false);
    recentTokenRef.current = "";
  }

  function pushShareFeedback(message: string) {
    setShareFeedback(message);
    if (shareFeedbackTimeoutRef.current) {
      window.clearTimeout(shareFeedbackTimeoutRef.current);
    }
    shareFeedbackTimeoutRef.current = window.setTimeout(() => setShareFeedback(""), 2200);
  }

  async function copyShareUrl() {
    if (!shareUrl) {
      return;
    }

    await navigator.clipboard.writeText(shareUrl);
    pushShareFeedback(t("scanner.linkCopied"));
  }

  async function shareScannerUrl() {
    if (!shareUrl) {
      return;
    }

    if (navigator.share) {
      await navigator.share({
        title: t("scanner.shareTitle", { session: currentSessionTitle ?? t("scanner.session") }),
        text: t("scanner.shareText", { series: currentSeriesName ?? t("scanner.eventSession") }),
        url: shareUrl,
      });
      pushShareFeedback(t("scanner.shareReady"));
      return;
    }

    await copyShareUrl();
  }

  if (isPublicScanner && publicSessionQuery.isLoading) {
    return (
      <div className="mx-auto max-w-4xl">
        <Card>
          <p className="text-sm text-slate-500">{t("scanner.loadingScanner")}</p>
        </Card>
      </div>
    );
  }

  if (isPublicScanner && publicSessionQuery.isError) {
    return (
      <div className="mx-auto max-w-4xl">
        <Card>
          <p className="text-lg font-semibold text-slate-900">{t("scanner.linkUnavailable")}</p>
          <p className="mt-2 text-sm text-slate-500">{getErrorMessage(publicSessionQuery.error)}</p>
        </Card>
      </div>
    );
  }

  if (isPublicScanner) {
    return (
      <div className="fixed inset-0 z-50 bg-black">
        <div className="fixed right-3 top-3 z-50 flex items-center gap-2 lg:right-6 lg:top-6">
          {printingAvailable ? (
            <label
              className={
                deviceMode === "off"
                  ? "flex h-9 items-center gap-1.5 rounded-full bg-white/15 pl-3 pr-1 text-xs font-semibold text-white/80"
                  : "flex h-9 items-center gap-1.5 rounded-full bg-amber-500 pl-3 pr-1 text-xs font-semibold text-white"
              }
              title={t("printing.scanner.deviceMode")}
            >
              <Printer className="size-4 shrink-0" />
              <select
                aria-label={t("printing.scanner.deviceMode")}
                className="h-full cursor-pointer appearance-none bg-transparent pr-2 text-xs font-semibold outline-none"
                onChange={(event) => changeDeviceMode(event.target.value as DevicePrintMode)}
                value={deviceMode}
              >
                <option className="text-slate-900" value="station">{t("printing.scanner.shortStation")}</option>
                <option className="text-slate-900" value="local">{t("printing.scanner.shortLocal")}</option>
                <option className="text-slate-900" value="off">{t("printing.scanner.shortOff")}</option>
              </select>
            </label>
          ) : null}
          <LanguageToggle />
          <ThemeToggle />
        </div>
        {currentSessionId ? (
          <Scanner
            allowMultiple={false}
            classNames={{
              container: "h-full w-full",
              video: "h-full w-full object-cover",
            }}
            constraints={{ facingMode: "environment" }}
            onError={(error) => setScannerError(error.message)}
            onScan={(detectedCodes) => {
              const code = detectedCodes[0]?.rawValue;
              if (code) submitToken(code);
            }}
            paused={paused}
            sound={false}
          />
        ) : (
          <div className="flex h-full items-center justify-center">
            <div className="text-center text-white/60">
              <Camera className="mx-auto size-12" />
              <p className="mt-3 text-sm">{t("scanner.scannerUnavailable")}</p>
            </div>
          </div>
        )}

        {/* Top session info bar */}
        <div className="pointer-events-none absolute inset-x-0 top-0 bg-gradient-to-b from-black/70 to-transparent px-5 pb-10 pt-6">
          <p className="text-xs uppercase tracking-[0.2em] text-white/60">{t("scanner.activeSession")}</p>
          <p className="mt-1 text-sm font-semibold text-white">
            {currentSessionTitle && currentSeriesName
              ? `${currentSeriesName} — ${currentSessionTitle}`
              : t("scanner.noSessionSelected")}
          </p>
        </div>

        {/* Scan frame */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="size-64 rounded-2xl border-2 border-white/70 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" />
        </div>

        {/* Result bottom sheet */}
        {lastResult ? (
          <div className="absolute inset-x-0 bottom-0 rounded-t-3xl bg-white px-6 pb-10 pt-5 shadow-2xl">
            <button
              className="absolute right-4 top-4 flex size-8 items-center justify-center rounded-full bg-slate-100 text-slate-500 hover:bg-slate-200"
              onClick={dismissReview}
              type="button"
            >
              ✕
            </button>
            <div className="mb-4 flex items-center gap-3">
              <div
                className={
                  lastResult.status === "success"
                    ? "rounded-lg bg-emerald-50 p-2 text-emerald-700"
                    : "rounded-lg bg-amber-50 p-2 text-amber-700"
                }
              >
                {lastResult.status === "success" ? (
                  <CircleCheckBig className="size-5" />
                ) : (
                  <OctagonAlert className="size-5" />
                )}
              </div>
              <p className="text-base font-semibold capitalize text-slate-900">
                {getStatusLabel(lastResult.status)}
              </p>
            </div>

            {lastResult.attendee ? (
              lastResult.attendee.profileImageUrl ? (
                <div className="flex flex-col gap-3">
                  <ExpandableAttendeePhoto
                    alt={`${lastResult.attendee.firstName} ${lastResult.attendee.surname}`}
                    className="h-52 w-full rounded-xl object-cover object-center ring-1 ring-slate-200"
                    onExpand={setExpandedImage}
                    src={resolveMediaUrl(lastResult.attendee.profileImageUrl)!}
                  />
                  <div className="min-w-0">
                    <p className="break-words text-xl font-semibold text-slate-900">{lastResult.attendee.firstName} {lastResult.attendee.surname}</p>
                    <AttendeeScanMeta attendee={lastResult.attendee} settings={currentSeriesSettings} />
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-4">
                  <div className="flex size-16 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-2xl font-semibold text-slate-600">
                    {lastResult.attendee.firstName.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <p className="break-words text-xl font-semibold text-slate-900">{lastResult.attendee.firstName} {lastResult.attendee.surname}</p>
                    <AttendeeScanMeta attendee={lastResult.attendee} settings={currentSeriesSettings} />
                  </div>
                </div>
              )
            ) : null}

            {lastResult.status === "found" ? (
              <div className="mt-5 flex gap-3">
                <Button className="flex-1" onClick={dismissReview} type="button" variant="secondary">
                  {t("common.cancel")}
                </Button>
                <Button
                  className="flex-1"
                  disabled={checkInMutation.isPending}
                  icon={<CircleCheckBig className="size-4" />}
                  onClick={confirmCheckIn}
                  type="button"
                >
                  {checkInMutation.isPending ? t("scanner.checkingIn") : t("scanner.checkIn")}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {scannerError ? (
          <div className="absolute inset-x-4 bottom-4 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {scannerError}
          </div>
        ) : null}

        {isCapturingPhoto ? (
          <PhotoCaptureOverlay
            isSubmitting={checkInWithPhotoMutation.isPending}
            onCancel={() => setIsCapturingPhoto(false)}
            onConfirm={submitCheckInWithPhoto}
            submitError={checkInWithPhotoMutation.isError ? getErrorMessage(checkInWithPhotoMutation.error) : ""}
          />
        ) : null}

        {printNotice ? (
          <div className="absolute inset-x-4 top-20 z-[60] rounded-xl bg-slate-900/90 px-4 py-3 text-center text-sm text-white">
            {printNotice}
          </div>
        ) : null}

        {printJob && printSettings ? (
          <PrintCardDialog
            data={printJob.data}
            onClose={closePrintJob}
            onSend={async () => {
              await sendToStation(printJob.attendeeId, printJob.data.qrToken);
              pushPrintNotice(t("printing.scanner.sentToStation", { name: `${printJob.data.firstName} ${printJob.data.surname}` }));
            }}
            reprint={printJob.reprint}
            settings={printSettings}
            target={deviceMode === "station" ? "station" : "local"}
          />
        ) : null}

        {expandedImage ? <ImageLightbox image={expandedImage} onClose={() => setExpandedImage(null)} /> : null}
      </div>
    );
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[1.05fr_0.95fr]">
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="max-w-2xl">
            <p className="text-sm font-semibold text-slate-900">{t("scanner.eyebrow")}</p>
            <h1 className="mt-2 break-words font-display text-4xl font-semibold text-slate-900">
              {t("scanner.liveCheckIn")}
            </h1>
          </div>
          <Badge>{t("scanner.availableSessions", { count: sessionOptions.length })}</Badge>
        </div>

        <div className="mt-6 grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <label className="block">
            <span className="mb-2 block text-sm font-medium text-slate-600">{t("scanner.targetSession")}</span>
            <Select onChange={(event) => setSelectedSessionId(event.target.value)} value={selectedSessionId}>
              <option value="">{t("scanner.selectSession")}</option>
              {sessionOptions.map((session) => (
                <option key={session.id} value={session.id}>
                  {session.label}
                </option>
              ))}
            </Select>
          </label>

          <label className="block">
            <span className="mb-2 block text-sm font-medium text-slate-600">{t("scanner.manualToken")}</span>
            <div className="flex flex-col gap-3 sm:flex-row">
              <Input onChange={(event) => setManualToken(event.target.value)} value={manualToken} />
              <Button className="shrink-0 sm:w-auto" onClick={() => submitToken(manualToken)} type="button" variant="secondary">
                {t("scanner.submit")}
              </Button>
            </div>
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[8px] bg-[var(--color-surface-soft)] px-4 py-3">
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">{t("scanner.currentTarget")}</p>
            <p className="mt-1 break-words text-sm font-semibold text-slate-900">
              {currentSessionTitle && currentSeriesName
                ? `${currentSeriesName} - ${currentSessionTitle}`
                : t("scanner.noSessionSelected")}
            </p>
            {selectedSession?.sessionDate ? (
              <p className="mt-1 text-xs text-slate-500">{formatDate(selectedSession.sessionDate)}</p>
            ) : null}
          </div>
          {currentSeriesId ? (
            <Link to={`/app/reports/event-series/${currentSeriesId}`}>
              <Button icon={<Sheet className="size-4" />} variant="ghost">
                {t("scanner.openReport")}
              </Button>
            </Link>
          ) : null}
        </div>

        {selectedSessionId ? (
          <div className="mt-4 rounded-[8px] bg-[var(--color-surface-soft)] px-4 py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900">{t("scanner.phoneScanner")}</p>
                <p className="mt-1 break-all text-xs text-slate-500">{shareUrl || t("scanner.preparingLink")}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={!shareUrl || shareLinkQuery.isLoading}
                  icon={<Copy className="size-4" />}
                  onClick={() => void copyShareUrl()}
                  type="button"
                  variant="secondary"
                >
                  {t("scanner.copyUrl")}
                </Button>
                <Button
                  disabled={!shareUrl || shareLinkQuery.isLoading}
                  icon={<Share2 className="size-4" />}
                  onClick={() => void shareScannerUrl()}
                  type="button"
                >
                  {t("scanner.share")}
                </Button>
              </div>
            </div>
            {shareFeedback ? <p className="mt-3 text-xs font-medium text-emerald-700">{shareFeedback}</p> : null}
          </div>
        ) : null}

        {currentSeriesId ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[8px] bg-[var(--color-surface-soft)] px-4 py-3">
            <div className="min-w-0 flex-1">
              <label className="block max-w-sm">
                <span className="mb-1.5 block text-sm font-semibold text-slate-900">{t("printing.scanner.deviceMode")}</span>
                <Select
                  disabled={!printingAvailable}
                  onChange={(event) => changeDeviceMode(event.target.value as DevicePrintMode)}
                  value={deviceMode}
                >
                  <option value="local">{t("printing.scanner.modeLocal")}</option>
                  <option value="station">{t("printing.scanner.modeStation")}</option>
                  <option value="off">{t("printing.scanner.modeDeviceOff")}</option>
                </Select>
              </label>
              <p className="mt-1.5 text-xs text-slate-500">
                {!printSettings
                  ? t("common.loading")
                  : printSettings.mode === "off"
                    ? t("printing.scanner.modeOff")
                    : deviceMode === "local"
                      ? station.online
                        ? t("printing.scanner.localStationOnline", { count: station.printedCount })
                        : t("printing.scanner.localHint")
                      : deviceMode === "station"
                        ? t("printing.scanner.stationHint")
                        : t("printing.scanner.offHint")}
              </p>
            </div>
            <Link to={`/app/printer?series=${currentSeriesId}`}>
              <Button icon={<Printer className="size-4" />} type="button" variant="ghost">
                {t("printing.scanner.settings")}
              </Button>
            </Link>
          </div>
        ) : null}

        {printNotice ? (
          <p className="mt-4 rounded-[8px] bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700">{printNotice}</p>
        ) : null}

        <div className="mt-6 overflow-hidden rounded-[10px] bg-[var(--color-surface-soft)] p-3">
          <div className="aspect-video overflow-hidden rounded-[8px] bg-slate-900">
            {currentSessionId ? (
              <Scanner
                allowMultiple={false}
                classNames={{
                  container: "h-full w-full",
                  video: "h-full w-full object-cover",
                }}
                constraints={{ facingMode: "environment" }}
                onError={(error) => setScannerError(error.message)}
                onScan={(detectedCodes) => {
                  const code = detectedCodes[0]?.rawValue;
                  if (code) submitToken(code);
                }}
                paused={paused}
                sound={false}
              />
            ) : (
              <div className="flex h-full items-center justify-center">
                <div className="text-center text-slate-400">
                  <Camera className="mx-auto size-10" />
                  <p className="mt-4 text-sm">{t("scanner.chooseSessionFirst")}</p>
                </div>
              </div>
            )}
          </div>
        </div>

        {scannerError ? (
          <p className="mt-4 rounded-[8px] bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {scannerError}
          </p>
        ) : null}

        <div className="mt-6 rounded-[8px] bg-[var(--color-surface-soft)] px-4 py-4">
          <BrandBadge compact />
        </div>
      </Card>

      <div className="space-y-6">
        <Card>
          <p className="text-sm font-semibold text-slate-900">{t("scanner.latestScan")}</p>
          <h2 className="mt-2 text-2xl font-semibold text-slate-900">{t("scanner.result")}</h2>

          {lastResult ? (
            <div className="mt-6 rounded-[8px] bg-[var(--color-surface-soft)] p-5">
              <div className="flex items-start gap-4">
                <div
                  className={
                    lastResult.status === "success"
                      ? "rounded-[8px] bg-emerald-50 p-3 text-emerald-700"
                      : "rounded-[8px] bg-amber-50 p-3 text-amber-700"
                  }
                >
                  {lastResult.status === "success" ? (
                    <CircleCheckBig className="size-6" />
                  ) : (
                    <OctagonAlert className="size-6" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-lg font-semibold capitalize text-slate-900">
                    {getStatusLabel(lastResult.status)}
                  </p>
                  <p className="mt-2 text-sm leading-6 text-slate-500">
                    {lastResult.checkedInAt ? formatDate(lastResult.checkedInAt) : t("scanner.noTimestamp")}
                  </p>
                </div>
              </div>

              {lastResult.attendee ? (
                <div className="mt-6 flex flex-col gap-3 rounded-[8px] bg-white p-4">
                  {lastResult.attendee.profileImageUrl ? (
                    <ExpandableAttendeePhoto
                      alt={`${lastResult.attendee.firstName} ${lastResult.attendee.surname}`}
                      className="h-56 w-full rounded-[8px] object-cover object-center ring-1 ring-[var(--color-border)]"
                      onExpand={setExpandedImage}
                      src={resolveMediaUrl(lastResult.attendee.profileImageUrl)!}
                    />
                  ) : (
                    <div className="flex size-12 items-center justify-center rounded-[8px] bg-slate-100 text-lg font-semibold text-slate-600">
                      {lastResult.attendee.firstName.charAt(0).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="break-words font-semibold text-slate-900">{lastResult.attendee.firstName} {lastResult.attendee.surname}</p>
                    <AttendeeScanMeta attendee={lastResult.attendee} settings={currentSeriesSettings} />
                  </div>
                </div>
              ) : null}

              {lastResult.status === "found" ? (
                <div className="mt-5 flex gap-3">
                  <Button className="flex-1" onClick={dismissReview} type="button" variant="secondary">
                    {t("common.cancel")}
                  </Button>
                  <Button
                    className="flex-1"
                    disabled={checkInMutation.isPending}
                    icon={<CircleCheckBig className="size-4" />}
                    onClick={confirmCheckIn}
                    type="button"
                  >
                    {checkInMutation.isPending ? t("scanner.checkingIn") : t("scanner.checkIn")}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="mt-6 rounded-[8px] bg-[var(--color-surface-soft)] p-5 text-sm text-slate-500">
              {t("scanner.scanAQrCode")}
            </div>
          )}

          {lookupMutation.isError || checkInMutation.isError ? (
            <p className="mt-4 rounded-[8px] bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {getErrorMessage(lookupMutation.error ?? checkInMutation.error)}
            </p>
          ) : null}
        </Card>

        <Card>
          <div className="flex items-center gap-3">
            <div className="rounded-[8px] bg-amber-50 p-3 text-amber-700">
              <UserSearch className="size-5" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900">{t("scanner.manualCheckIn.title")}</p>
              <p className="text-sm text-slate-500">{t("scanner.manualCheckIn.subtitle")}</p>
            </div>
          </div>

          {!currentSessionId ? (
            <p className="mt-4 rounded-[8px] bg-[var(--color-surface-soft)] px-4 py-3 text-sm text-slate-500">
              {t("scanner.chooseSessionFirst")}
            </p>
          ) : (
            <>
              <div className="relative mt-4">
                <Search className="pointer-events-none absolute left-4 top-3.5 size-4 text-slate-400" />
                <Input
                  className="pl-11"
                  onChange={(event) => setManualSearch(event.target.value)}
                  placeholder={t("scanner.manualCheckIn.searchPlaceholder")}
                  value={manualSearch}
                />
              </div>

              {(manualMarkAttendedMutation.isError || manualMarkAttendedWithPhotoMutation.isError) ? (
                <p className="mt-4 rounded-[8px] bg-rose-50 px-4 py-3 text-sm text-rose-700">
                  {getErrorMessage(manualMarkAttendedMutation.error ?? manualMarkAttendedWithPhotoMutation.error)}
                </p>
              ) : null}

              <div className="mt-4 max-h-96 space-y-2 overflow-y-auto">
                {manualCheckInRows.map(({ attendee, attendanceRecord }) => (
                  <div
                    className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] bg-[var(--color-surface-soft)] p-3"
                    key={attendee.id}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <img
                        alt={`${attendee.firstName} ${attendee.surname}`}
                        className="size-10 rounded-[8px] object-cover ring-1 ring-[var(--color-border)]"
                        src={resolveMediaUrl(attendee.profileImageUrl) ?? "https://placehold.co/120x120/f7f5f0/334155?text=QR"}
                      />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-slate-900">
                          {attendee.firstName} {attendee.surname}
                        </p>
                        <p className="truncate text-xs text-slate-500">{attendee.phone ?? t("scanner.noEmail")}</p>
                      </div>
                    </div>

                    {attendanceRecord ? (
                      <div className="flex items-center gap-2">
                        {printingAvailable && deviceMode !== "off" ? (
                          <button
                            aria-label={t("printing.scanner.reprint")}
                            className="rounded-[8px] p-2 text-slate-500 transition hover:bg-white hover:text-amber-700"
                            onClick={() => offerManualPrint(attendee.id, true)}
                            title={t("printing.scanner.reprint")}
                            type="button"
                          >
                            <Printer className="size-4" />
                          </button>
                        ) : null}
                        <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-700">
                          {t("session.attended")}
                        </span>
                      </div>
                    ) : (
                      <Button
                        disabled={manualMarkAttendedMutation.isPending || manualMarkAttendedWithPhotoMutation.isPending}
                        icon={<CircleCheckBig className="size-4" />}
                        onClick={() => handleManualMarkAttended(attendee.id)}
                        type="button"
                        variant="secondary"
                      >
                        {t("session.markAttended")}
                      </Button>
                    )}
                  </div>
                ))}

                {manualCheckInRows.length === 0 ? (
                  <p className="p-3 text-sm text-slate-500">{t("session.noAttendeesMatch")}</p>
                ) : null}
              </div>
            </>
          )}
        </Card>

        <Card>
          <p className="text-sm font-semibold text-slate-900">{t("scanner.flow")}</p>
          <div className="mt-5 space-y-3">
            {[
              { title: t("scanner.flowSteps.pickSession"), icon: ScanLine },
              { title: t("scanner.flowSteps.shareToPhone"), icon: Smartphone },
              { title: t("scanner.flowSteps.scanOrPaste"), icon: Camera },
            ].map((item) => (
              <div key={item.title} className="flex gap-3 rounded-[8px] bg-[var(--color-surface-soft)] p-4">
                <div className="rounded-[6px] bg-amber-50 p-2 text-amber-700">
                  <item.icon className="size-4" />
                </div>
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold text-slate-900">{item.title}</p>
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      {manualPhotoCaptureAttendeeId ? (
        <PhotoCaptureOverlay
          isSubmitting={manualMarkAttendedWithPhotoMutation.isPending}
          onCancel={() => setManualPhotoCaptureAttendeeId(null)}
          onConfirm={(photo) =>
            manualMarkAttendedWithPhotoMutation.mutate({ attendeeId: manualPhotoCaptureAttendeeId, photo })
          }
          submitError={
            manualMarkAttendedWithPhotoMutation.isError
              ? getErrorMessage(manualMarkAttendedWithPhotoMutation.error)
              : ""
          }
        />
      ) : null}


      {printJob && printSettings ? (
        <PrintCardDialog
            data={printJob.data}
            onClose={closePrintJob}
            onSend={async () => {
              await sendToStation(printJob.attendeeId, printJob.data.qrToken);
              pushPrintNotice(t("printing.scanner.sentToStation", { name: `${printJob.data.firstName} ${printJob.data.surname}` }));
            }}
            reprint={printJob.reprint}
            settings={printSettings}
            target={deviceMode === "station" ? "station" : "local"}
          />
      ) : null}

      {expandedImage ? <ImageLightbox image={expandedImage} onClose={() => setExpandedImage(null)} /> : null}
    </div>
  );
}
