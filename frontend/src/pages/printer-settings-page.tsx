import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Download,
  ImageIcon,
  MonitorSmartphone,
  Plus,
  Printer,
  QrCode,
  RectangleHorizontal,
  RectangleVertical,
  RotateCcw,
  Save,
  Trash2,
  Type,
  UserRound,
  Variable,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";
import { CardPreview } from "../components/printing/card-preview";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Select } from "../components/ui/select";
import { api, getErrorMessage, unwrapResponse } from "../lib/api";
import { useAuth } from "../lib/auth";
import {
  buildLauncherScript,
  CARD_FIELD_KEYS,
  createElementId,
  downloadTextFile,
  getCardSize,
  getSampleCardData,
  imageFileToDataUrl,
  PAPER_PRESETS,
  printCards,
  sanitizePrinterName,
  type CardElement,
  type CardElementType,
  type CardFieldKey,
  type PaperPreset,
  type PrintSettings,
} from "../lib/card-print";
import { cn } from "../lib/utils";
import type { EventSeries } from "../types/api";

const PREVIEW_WIDTH = 300;
const SNAP_MM = 0.5;
const MIN_ELEMENT_MM = 3;

const ELEMENT_ICONS: Record<CardElementType, typeof Type> = {
  field: Variable,
  text: Type,
  qr: QrCode,
  photo: UserRound,
  logo: ImageIcon,
};

function snap(value: number) {
  return Math.round(value / SNAP_MM) * SNAP_MM;
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

function clampRect(rect: Pick<CardElement, "xMm" | "yMm" | "widthMm" | "heightMm">, cardWidth: number, cardHeight: number) {
  const widthMm = Math.min(Math.max(rect.widthMm, MIN_ELEMENT_MM), cardWidth);
  const heightMm = Math.min(Math.max(rect.heightMm, MIN_ELEMENT_MM), cardHeight);
  return {
    widthMm,
    heightMm,
    xMm: Math.min(Math.max(rect.xMm, 0), cardWidth - widthMm),
    yMm: Math.min(Math.max(rect.yMm, 0), cardHeight - heightMm),
  };
}

/** Scales every element proportionally when the card size changes. */
function scaleElements(elements: CardElement[], from: { widthMm: number; heightMm: number }, to: { widthMm: number; heightMm: number }) {
  const sx = to.widthMm / from.widthMm;
  const sy = to.heightMm / from.heightMm;
  const sf = Math.min(sx, sy);
  return elements.map((element) => {
    const isSquare = element.type === "qr";
    const widthMm = round2(element.widthMm * (isSquare ? sf : sx));
    const heightMm = round2(element.heightMm * (isSquare ? sf : sy));
    return {
      ...element,
      xMm: round2(element.xMm * sx + (isSquare ? (element.widthMm * sx - widthMm) / 2 : 0)),
      yMm: round2(element.yMm * sy),
      widthMm,
      heightMm,
      fontSizePt: round2(Math.max(4, element.fontSizePt * sf)),
    };
  });
}

function newElement(type: CardElementType, card: { widthMm: number; heightMm: number }, extra: Partial<CardElement> = {}): CardElement {
  const isImage = type === "qr" || type === "photo" || type === "logo";
  const size = Math.min(card.widthMm, card.heightMm) * 0.4;
  const widthMm = isImage ? size : card.widthMm - 8;
  const heightMm = isImage ? size : 8;
  return {
    id: createElementId(),
    type,
    field: type === "field" ? "fullName" : undefined,
    text: type === "text" ? "Text" : undefined,
    xMm: round2((card.widthMm - widthMm) / 2),
    yMm: round2((card.heightMm - heightMm) / 2),
    widthMm: round2(widthMm),
    heightMm: round2(heightMm),
    fontSizePt: 10,
    bold: false,
    align: "center",
    verticalAlign: "middle",
    color: "#000000",
    shrinkToFit: true,
    uppercase: false,
    ...extra,
  };
}

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1.5 block text-xs font-medium text-slate-600">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-xs text-slate-500">{hint}</span> : null}
    </label>
  );
}

function NumberInput({
  value,
  onChange,
  step = 0.5,
  min,
  max,
  disabled,
}: {
  value: number;
  onChange: (value: number) => void;
  step?: number;
  min?: number;
  max?: number;
  disabled?: boolean;
}) {
  return (
    <Input
      disabled={disabled}
      max={max}
      min={min}
      onChange={(event) => {
        const next = Number(event.target.value);
        if (Number.isFinite(next)) onChange(next);
      }}
      step={step}
      type="number"
      value={Number.isFinite(value) ? round2(value) : 0}
    />
  );
}

function Toggle({
  checked,
  onChange,
  label,
  description,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-[8px] bg-[var(--color-surface-soft)] px-4 py-3">
      <input
        checked={checked}
        className="mt-0.5 size-4 accent-amber-600"
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        type="checkbox"
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-slate-900">{label}</span>
        {description ? <span className="mt-0.5 block text-xs text-slate-500">{description}</span> : null}
      </span>
    </label>
  );
}

type DragState = {
  id: string;
  mode: "move" | "resize";
  startX: number;
  startY: number;
  origin: Pick<CardElement, "xMm" | "yMm" | "widthMm" | "heightMm">;
};

function LayoutCanvas({
  settings,
  sampleEventName,
  selectedId,
  onSelect,
  onMove,
  disabled,
}: {
  settings: PrintSettings;
  sampleEventName?: string;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onMove: (id: string, rect: Pick<CardElement, "xMm" | "yMm" | "widthMm" | "heightMm">) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const card = getCardSize(settings);
  const pxPerMm = PREVIEW_WIDTH / card.widthMm;
  const dragRef = useRef<DragState | null>(null);
  const liveRectRef = useRef<Pick<CardElement, "xMm" | "yMm" | "widthMm" | "heightMm"> | null>(null);
  const [liveRect, setLiveRect] = useState<(Pick<CardElement, "xMm" | "yMm" | "widthMm" | "heightMm"> & { id: string }) | null>(null);
  const sample = useMemo(() => getSampleCardData(sampleEventName), [sampleEventName]);
  // Calibration offsets only shift the physical print, so the editor shows the layout without them.
  const previewSettings = useMemo(() => ({ ...settings, offsetXMm: 0, offsetYMm: 0, copies: 1 }), [settings]);

  function handlePointerMove(event: PointerEvent) {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = (event.clientX - drag.startX) / pxPerMm;
    const dy = (event.clientY - drag.startY) / pxPerMm;
    const next =
      drag.mode === "move"
        ? { ...drag.origin, xMm: snap(drag.origin.xMm + dx), yMm: snap(drag.origin.yMm + dy) }
        : { ...drag.origin, widthMm: snap(drag.origin.widthMm + dx), heightMm: snap(drag.origin.heightMm + dy) };
    const clamped = clampRect(next, card.widthMm, card.heightMm);
    liveRectRef.current = clamped;
    setLiveRect({ ...clamped, id: drag.id });
  }

  function handlePointerUp() {
    const drag = dragRef.current;
    if (drag && liveRectRef.current) {
      onMove(drag.id, liveRectRef.current);
    }
    dragRef.current = null;
    liveRectRef.current = null;
    setLiveRect(null);
    window.removeEventListener("pointermove", handlePointerMove);
    window.removeEventListener("pointerup", handlePointerUp);
  }

  function startDrag(mode: DragState["mode"], element: CardElement, event: React.PointerEvent) {
    event.preventDefault();
    event.stopPropagation();
    onSelect(element.id);
    if (disabled) return;
    dragRef.current = {
      id: element.id,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      origin: { xMm: element.xMm, yMm: element.yMm, widthMm: element.widthMm, heightMm: element.heightMm },
    };
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
  }

  useEffect(
    () => () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  return (
    <div>
      <CardPreview data={sample} settings={previewSettings} width={PREVIEW_WIDTH}>
        <div className="absolute inset-0" onPointerDown={() => onSelect(null)}>
          {settings.elements.map((element) => {
            const rect = liveRect?.id === element.id ? liveRect : element;
            const selected = element.id === selectedId;
            return (
              <div
                className={cn(
                  "absolute touch-none",
                  disabled ? "cursor-pointer" : "cursor-move",
                  selected ? "outline outline-2 outline-amber-500" : "outline outline-1 outline-dashed outline-slate-400/70 hover:outline-amber-400",
                )}
                key={element.id}
                onPointerDown={(event) => startDrag("move", element, event)}
                style={{
                  left: rect.xMm * pxPerMm,
                  top: rect.yMm * pxPerMm,
                  width: rect.widthMm * pxPerMm,
                  height: rect.heightMm * pxPerMm,
                }}
              >
                {selected && !disabled ? (
                  <div
                    className="absolute -bottom-1.5 -right-1.5 size-3 cursor-nwse-resize rounded-full border border-white bg-amber-600"
                    onPointerDown={(event) => startDrag("resize", element, event)}
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      </CardPreview>
      <p className="mt-3 max-w-[300px] text-xs text-slate-500">
        {t("printing.layout.cardSize", { width: round2(card.widthMm), height: round2(card.heightMm) })} ·{" "}
        {t("printing.layout.dragHint")}
      </p>
    </div>
  );
}

export function PrinterSettingsPage() {
  const { t } = useTranslation();
  const { auth, activeMembership } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [draft, setDraft] = useState<PrintSettings | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [localError, setLocalError] = useState("");
  const [addFieldKey, setAddFieldKey] = useState<CardFieldKey>("fullName");
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const replaceLogoInputRef = useRef<HTMLInputElement | null>(null);
  const canEdit = activeMembership?.role === "OWNER" || activeMembership?.role === "ADMIN";

  const seriesQuery = useQuery({
    queryKey: ["event-series", auth?.activeOrganizationId],
    queryFn: async () => unwrapResponse<EventSeries[]>(await api.get("/event-series")),
  });

  const seriesList = seriesQuery.data ?? [];
  const seriesId = searchParams.get("series") ?? seriesList[0]?.id ?? "";
  const currentSeries = seriesList.find((series) => series.id === seriesId);

  const settingsQuery = useQuery({
    queryKey: ["print-settings", seriesId],
    queryFn: async () => unwrapResponse<PrintSettings>(await api.get(`/event-series/${seriesId}/print-settings`)),
    enabled: Boolean(seriesId),
  });

  // Reset the editable draft whenever fresh settings arrive (series switch or after saving).
  const [loadedSettings, setLoadedSettings] = useState<PrintSettings | undefined>(undefined);
  if (settingsQuery.data && settingsQuery.data !== loadedSettings) {
    setLoadedSettings(settingsQuery.data);
    setDraft(settingsQuery.data);
  }

  const isDirty = Boolean(draft && settingsQuery.data && JSON.stringify(draft) !== JSON.stringify(settingsQuery.data));

  const saveMutation = useMutation({
    mutationFn: async (settings: PrintSettings) =>
      unwrapResponse<PrintSettings>(await api.put(`/event-series/${seriesId}/print-settings`, settings)),
    onSuccess: (saved) => {
      queryClient.setQueryData(["print-settings", seriesId], saved);
      setNotice(t("printing.saved"));
      window.setTimeout(() => setNotice(""), 2500);
    },
  });

  if (seriesQuery.isLoading) {
    return <Card>{t("common.loading")}</Card>;
  }

  if (seriesList.length === 0) {
    return (
      <Card>
        <p className="text-sm font-semibold text-slate-900">{t("printing.eyebrow")}</p>
        <p className="mt-2 text-sm text-slate-500">{t("printing.noSeries")}</p>
      </Card>
    );
  }

  const selected = draft?.elements.find((element) => element.id === selectedId) ?? null;
  const card = draft ? getCardSize(draft) : { widthMm: 74, heightMm: 105 };

  function update(patch: Partial<PrintSettings>) {
    setDraft((current) => (current ? { ...current, ...patch } : current));
  }

  function updateElement(id: string, patch: Partial<CardElement>) {
    setDraft((current) =>
      current
        ? { ...current, elements: current.elements.map((element) => (element.id === id ? { ...element, ...patch } : element)) }
        : current,
    );
  }

  function updatePaper(patch: Partial<PrintSettings["paper"]>) {
    setDraft((current) => {
      if (!current) return current;
      const paper = { ...current.paper, ...patch };
      if (patch.preset && patch.preset !== "custom") {
        paper.widthMm = PAPER_PRESETS[patch.preset].widthMm;
        paper.heightMm = PAPER_PRESETS[patch.preset].heightMm;
      }
      const next = { ...current, paper };
      const from = getCardSize(current);
      const to = getCardSize(next);
      if (from.widthMm !== to.widthMm || from.heightMm !== to.heightMm) {
        next.elements = scaleElements(current.elements, from, to);
      }
      return next;
    });
  }

  function addElement(type: CardElementType, extra: Partial<CardElement> = {}) {
    const element = newElement(type, card, extra);
    setDraft((current) => (current ? { ...current, elements: [...current.elements, element] } : current));
    setSelectedId(element.id);
  }

  function removeElement(id: string) {
    setDraft((current) => (current ? { ...current, elements: current.elements.filter((element) => element.id !== id) } : current));
    setSelectedId(null);
  }

  async function handleLogoFile(file: File | undefined, replaceId?: string) {
    if (!file) return;
    setLocalError("");
    try {
      const dataUrl = await imageFileToDataUrl(file);
      if (dataUrl.length > 690_000) {
        setLocalError(t("printing.layout.logoTooLarge"));
        return;
      }
      if (replaceId) {
        updateElement(replaceId, { imageDataUrl: dataUrl });
      } else {
        addElement("logo", { imageDataUrl: dataUrl });
      }
    } catch (error) {
      setLocalError(getErrorMessage(error));
    }
  }

  function elementLabel(element: CardElement) {
    if (element.type === "field" && element.field) return t(`printing.fields.${element.field}`);
    if (element.type === "text") return element.text?.trim() || t("printing.elementTypes.text");
    return t(`printing.elementTypes.${element.type}`);
  }

  function downloadLauncher() {
    if (!draft) return;
    const stationUrl = `${window.location.origin}/app/print-station`;
    downloadTextFile("EventQR-Print-Station.bat", buildLauncherScript(draft.printerName, stationUrl));
  }

  async function testPrint() {
    if (!draft) return;
    setLocalError("");
    try {
      await printCards(draft, [getSampleCardData(currentSeries?.name)]);
    } catch (error) {
      setLocalError(getErrorMessage(error));
    }
  }

  const isText = selected?.type === "field" || selected?.type === "text";

  return (
    <div className="space-y-6">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="max-w-2xl">
            <p className="text-sm font-semibold text-slate-900">{t("printing.eyebrow")}</p>
            <h1 className="mt-2 font-display text-4xl font-semibold text-slate-900">{t("printing.title")}</h1>
            <p className="mt-3 text-sm leading-6 text-slate-500">{t("printing.description")}</p>
          </div>
          <div className="w-full max-w-xs">
            <Field label={t("printing.eventSeries")}>
              <Select
                onChange={(event) => {
                  if (isDirty && !window.confirm(t("printing.discardChanges"))) return;
                  setSearchParams({ series: event.target.value });
                }}
                value={seriesId}
              >
                {seriesList.map((series) => (
                  <option key={series.id} value={series.id}>
                    {series.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </div>

        {!canEdit ? (
          <p className="mt-5 rounded-[8px] bg-amber-50 px-4 py-3 text-sm text-amber-800">{t("printing.readOnly")}</p>
        ) : null}
      </Card>

      {!draft ? (
        <Card>
          {settingsQuery.isError ? getErrorMessage(settingsQuery.error) : t("common.loading")}
        </Card>
      ) : (
        <>
          <div className="sticky top-[72px] z-30 flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-[var(--color-panel)] px-5 py-3 shadow-[var(--shadow-panel)] backdrop-blur">
            <p className="text-sm text-slate-600">
              {notice ? (
                <span className="font-medium text-emerald-700">{notice}</span>
              ) : isDirty ? (
                t("printing.unsaved")
              ) : (
                t("printing.allSaved")
              )}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={!isDirty || saveMutation.isPending}
                icon={<RotateCcw className="size-4" />}
                onClick={() => settingsQuery.data && setDraft(settingsQuery.data)}
                type="button"
                variant="ghost"
              >
                {t("printing.revert")}
              </Button>
              <Button
                disabled={!canEdit || !isDirty || saveMutation.isPending}
                icon={<Save className="size-4" />}
                onClick={() => saveMutation.mutate(draft)}
                type="button"
              >
                {saveMutation.isPending ? t("printing.saving") : t("common.save")}
              </Button>
            </div>
          </div>

          {saveMutation.isError || localError ? (
            <p className="rounded-[8px] bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {localError || getErrorMessage(saveMutation.error)}
            </p>
          ) : null}

          <div className="grid gap-6 xl:grid-cols-2">
            {/* Printer & station */}
            <Card>
              <div className="flex items-center gap-3">
                <div className="rounded-[8px] bg-amber-50 p-2 text-amber-700">
                  <Printer className="size-5" />
                </div>
                <p className="text-lg font-semibold text-slate-900">{t("printing.printer.title")}</p>
              </div>

              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <Field hint={t("printing.printer.nameHint")} label={t("printing.printer.name")}>
                  <Input
                    disabled={!canEdit}
                    list="eventqr-printer-names"
                    onChange={(event) => update({ printerName: sanitizePrinterName(event.target.value) || "" })}
                    value={draft.printerName}
                  />
                  <datalist id="eventqr-printer-names">
                    <option value="TP874 S" />
                  </datalist>
                </Field>
                <Field label={t("printing.printer.mode")}>
                  <Select
                    disabled={!canEdit}
                    onChange={(event) => update({ mode: event.target.value as PrintSettings["mode"] })}
                    value={draft.mode}
                  >
                    <option value="ask">{t("printing.printer.modes.ask")}</option>
                    <option value="auto">{t("printing.printer.modes.auto")}</option>
                    <option value="off">{t("printing.printer.modes.off")}</option>
                  </Select>
                </Field>
                <Field label={t("printing.printer.copies")}>
                  <NumberInput
                    disabled={!canEdit}
                    max={5}
                    min={1}
                    onChange={(value) => update({ copies: Math.min(5, Math.max(1, Math.round(value))) })}
                    step={1}
                    value={draft.copies}
                  />
                </Field>
              </div>

              <div className="mt-4">
                <Toggle
                  checked={draft.offerReprintOnDuplicate}
                  description={t("printing.printer.reprintDescription")}
                  disabled={!canEdit}
                  label={t("printing.printer.reprint")}
                  onChange={(checked) => update({ offerReprintOnDuplicate: checked })}
                />
              </div>

              <div className="mt-6 rounded-[8px] border border-[var(--color-border)] p-4">
                <p className="text-sm font-semibold text-slate-900">{t("printing.station.title")}</p>
                <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-6 text-slate-600">
                  <li>{t("printing.station.step1", { printer: draft.printerName || "TP874 S" })}</li>
                  <li>{t("printing.station.step2")}</li>
                  <li>{t("printing.station.step3")}</li>
                  <li>{t("printing.station.step4")}</li>
                </ol>
                <p className="mt-3 rounded-[8px] bg-[var(--color-surface-soft)] px-3 py-2 text-xs text-slate-500">
                  {t("printing.station.note")}
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button
                    disabled={!draft.printerName}
                    icon={<Download className="size-4" />}
                    onClick={downloadLauncher}
                    type="button"
                  >
                    {t("printing.station.download")}
                  </Button>
                  <Button icon={<Printer className="size-4" />} onClick={() => void testPrint()} type="button" variant="secondary">
                    {t("printing.station.testPrint")}
                  </Button>
                  <Link to="/app/print-station">
                    <Button icon={<MonitorSmartphone className="size-4" />} type="button" variant="secondary">
                      {t("printing.station.open")}
                    </Button>
                  </Link>
                </div>
              </div>
            </Card>

            {/* Paper */}
            <Card>
              <p className="text-lg font-semibold text-slate-900">{t("printing.paper.title")}</p>
              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <Field label={t("printing.paper.size")}>
                  <Select
                    disabled={!canEdit}
                    onChange={(event) => updatePaper({ preset: event.target.value as PaperPreset })}
                    value={draft.paper.preset}
                  >
                    <option value="A7">A7 (74 × 105 mm)</option>
                    <option value="A6">A6 (105 × 148 mm)</option>
                    <option value="CR80">{t("printing.paper.cr80")}</option>
                    <option value="custom">{t("printing.paper.custom")}</option>
                  </Select>
                </Field>
                <Field label={t("printing.paper.orientation")}>
                  <Select
                    disabled={!canEdit}
                    onChange={(event) => updatePaper({ orientation: event.target.value as "portrait" | "landscape" })}
                    value={draft.paper.orientation}
                  >
                    <option value="portrait">{t("printing.paper.portrait")}</option>
                    <option value="landscape">{t("printing.paper.landscape")}</option>
                  </Select>
                </Field>
                {draft.paper.preset === "custom" ? (
                  <>
                    <Field label={t("printing.paper.width")}>
                      <NumberInput
                        disabled={!canEdit}
                        max={300}
                        min={20}
                        onChange={(value) => updatePaper({ widthMm: Math.min(300, Math.max(20, value)) })}
                        value={draft.paper.widthMm}
                      />
                    </Field>
                    <Field label={t("printing.paper.height")}>
                      <NumberInput
                        disabled={!canEdit}
                        max={300}
                        min={20}
                        onChange={(value) => updatePaper({ heightMm: Math.min(300, Math.max(20, value)) })}
                        value={draft.paper.heightMm}
                      />
                    </Field>
                  </>
                ) : null}
                <Field hint={t("printing.paper.offsetHint")} label={t("printing.paper.offsetX")}>
                  <NumberInput
                    disabled={!canEdit}
                    max={20}
                    min={-20}
                    onChange={(value) => update({ offsetXMm: Math.min(20, Math.max(-20, value)) })}
                    value={draft.offsetXMm}
                  />
                </Field>
                <Field label={t("printing.paper.offsetY")}>
                  <NumberInput
                    disabled={!canEdit}
                    max={20}
                    min={-20}
                    onChange={(value) => update({ offsetYMm: Math.min(20, Math.max(-20, value)) })}
                    value={draft.offsetYMm}
                  />
                </Field>
                <div className="sm:col-span-2">
                  <Field hint={t("printing.paper.fontHint")} label={t("printing.paper.font")}>
                    <Input
                      disabled={!canEdit}
                      onChange={(event) => update({ fontFamily: event.target.value.replace(/[<>{};]/g, "") })}
                      placeholder="Leelawadee UI"
                      value={draft.fontFamily}
                    />
                  </Field>
                </div>
              </div>
              <div className="mt-4">
                <Toggle
                  checked={draft.showBorder}
                  description={t("printing.paper.borderDescription")}
                  disabled={!canEdit}
                  label={t("printing.paper.border")}
                  onChange={(checked) => update({ showBorder: checked })}
                />
              </div>
              <p className="mt-4 text-xs leading-5 text-slate-500">{t("printing.paper.driverHint")}</p>
            </Card>
          </div>

          {/* Layout editor */}
          <Card>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-lg font-semibold text-slate-900">{t("printing.layout.title")}</p>
                <p className="mt-1 text-sm text-slate-500">{t("printing.layout.description")}</p>
              </div>
              <div
                aria-label={t("printing.paper.orientation")}
                className="inline-flex shrink-0 rounded-[8px] bg-[var(--color-surface-soft)] p-1"
                role="radiogroup"
              >
                {(["portrait", "landscape"] as const).map((orientation) => {
                  const Icon = orientation === "portrait" ? RectangleVertical : RectangleHorizontal;
                  const active = draft.paper.orientation === orientation;
                  return (
                    <button
                      aria-checked={active}
                      className={cn(
                        "inline-flex items-center gap-2 rounded-[6px] px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed",
                        active
                          ? "bg-[var(--color-accent)] text-white"
                          : "text-slate-600 hover:bg-[var(--color-surface)] hover:text-slate-900",
                      )}
                      disabled={!canEdit}
                      key={orientation}
                      onClick={() => updatePaper({ orientation })}
                      role="radio"
                      type="button"
                    >
                      <Icon className="size-4" />
                      {t(`printing.paper.${orientation}`)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-6 grid gap-8 lg:grid-cols-[auto_minmax(0,1fr)]">
              <div className="flex justify-center rounded-[10px] bg-[var(--color-surface-soft)] p-6">
                <LayoutCanvas
                  disabled={!canEdit}
                  onMove={(id, rect) => updateElement(id, rect)}
                  onSelect={setSelectedId}
                  sampleEventName={currentSeries?.name}
                  selectedId={selectedId}
                  settings={draft}
                />
              </div>

              <div className="min-w-0 space-y-6">
                {/* Element list */}
                <div>
                  <p className="text-sm font-semibold text-slate-900">{t("printing.layout.elements")}</p>
                  <div className="mt-3 space-y-1.5">
                    {draft.elements.map((element) => {
                      const Icon = ELEMENT_ICONS[element.type];
                      return (
                        <div
                          className={cn(
                            "flex items-center gap-3 rounded-[8px] px-3 py-2 text-sm",
                            element.id === selectedId ? "bg-amber-50 text-amber-900" : "bg-[var(--color-surface-soft)] text-slate-700",
                          )}
                          key={element.id}
                        >
                          <button
                            className="flex min-w-0 flex-1 items-center gap-3 text-left"
                            onClick={() => setSelectedId(element.id)}
                            type="button"
                          >
                            <Icon className="size-4 shrink-0" />
                            <span className="truncate">{elementLabel(element)}</span>
                          </button>
                          {canEdit ? (
                            <button
                              aria-label={t("common.delete")}
                              className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                              onClick={() => removeElement(element.id)}
                              type="button"
                            >
                              <Trash2 className="size-4" />
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                    {draft.elements.length === 0 ? <p className="text-sm text-slate-500">{t("printing.layout.empty")}</p> : null}
                  </div>
                </div>

                {/* Add */}
                {canEdit ? (
                  <div className="rounded-[8px] border border-[var(--color-border)] p-4">
                    <p className="text-sm font-semibold text-slate-900">{t("printing.layout.add")}</p>
                    <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                      <Select onChange={(event) => setAddFieldKey(event.target.value as CardFieldKey)} value={addFieldKey}>
                        {CARD_FIELD_KEYS.map((key) => (
                          <option key={key} value={key}>
                            {t(`printing.fields.${key}`)}
                          </option>
                        ))}
                      </Select>
                      <Button
                        className="shrink-0"
                        icon={<Plus className="size-4" />}
                        onClick={() =>
                          addElement("field", {
                            field: addFieldKey,
                            fontSizePt: addFieldKey === "fullName" ? 16 : 10,
                            bold: addFieldKey === "fullName",
                          })
                        }
                        type="button"
                        variant="secondary"
                      >
                        {t("printing.layout.addField")}
                      </Button>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button icon={<Type className="size-4" />} onClick={() => addElement("text")} type="button" variant="secondary">
                        {t("printing.elementTypes.text")}
                      </Button>
                      <Button icon={<QrCode className="size-4" />} onClick={() => addElement("qr")} type="button" variant="secondary">
                        {t("printing.elementTypes.qr")}
                      </Button>
                      <Button icon={<UserRound className="size-4" />} onClick={() => addElement("photo")} type="button" variant="secondary">
                        {t("printing.elementTypes.photo")}
                      </Button>
                      <Button
                        icon={<ImageIcon className="size-4" />}
                        onClick={() => logoInputRef.current?.click()}
                        type="button"
                        variant="secondary"
                      >
                        {t("printing.elementTypes.logo")}
                      </Button>
                      <input
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        className="hidden"
                        onChange={(event) => {
                          void handleLogoFile(event.target.files?.[0]);
                          event.target.value = "";
                        }}
                        ref={logoInputRef}
                        type="file"
                      />
                    </div>
                  </div>
                ) : null}

                {/* Properties */}
                {selected ? (
                  <div className="rounded-[8px] border border-amber-200 p-4">
                    <p className="text-sm font-semibold text-slate-900">
                      {t("printing.layout.properties", { name: elementLabel(selected) })}
                    </p>
                    <fieldset className="mt-4 grid gap-4 sm:grid-cols-2" disabled={!canEdit}>
                      {selected.type === "field" ? (
                        <>
                          <Field label={t("printing.layout.field")}>
                            <Select
                              onChange={(event) => updateElement(selected.id, { field: event.target.value as CardFieldKey })}
                              value={selected.field}
                            >
                              {CARD_FIELD_KEYS.map((key) => (
                                <option key={key} value={key}>
                                  {t(`printing.fields.${key}`)}
                                </option>
                              ))}
                            </Select>
                          </Field>
                          <Field hint={t("printing.layout.prefixHint")} label={t("printing.layout.prefix")}>
                            <Input
                              maxLength={100}
                              onChange={(event) => updateElement(selected.id, { prefix: event.target.value })}
                              value={selected.prefix ?? ""}
                            />
                          </Field>
                        </>
                      ) : null}
                      {selected.type === "text" ? (
                        <div className="sm:col-span-2">
                          <Field label={t("printing.layout.text")}>
                            <textarea
                              className="min-h-20 w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-slate-900"
                              maxLength={500}
                              onChange={(event) => updateElement(selected.id, { text: event.target.value })}
                              value={selected.text ?? ""}
                            />
                          </Field>
                        </div>
                      ) : null}
                      {selected.type === "logo" ? (
                        <div className="sm:col-span-2">
                          <Button
                            icon={<ImageIcon className="size-4" />}
                            onClick={() => replaceLogoInputRef.current?.click()}
                            type="button"
                            variant="secondary"
                          >
                            {t("printing.layout.replaceLogo")}
                          </Button>
                          <input
                            accept="image/png,image/jpeg,image/webp,image/gif"
                            className="hidden"
                            onChange={(event) => {
                              void handleLogoFile(event.target.files?.[0], selected.id);
                              event.target.value = "";
                            }}
                            ref={replaceLogoInputRef}
                            type="file"
                          />
                        </div>
                      ) : null}

                      <Field label={t("printing.layout.x")}>
                        <NumberInput
                          onChange={(value) => updateElement(selected.id, clampRect({ ...selected, xMm: value }, card.widthMm, card.heightMm))}
                          value={selected.xMm}
                        />
                      </Field>
                      <Field label={t("printing.layout.y")}>
                        <NumberInput
                          onChange={(value) => updateElement(selected.id, clampRect({ ...selected, yMm: value }, card.widthMm, card.heightMm))}
                          value={selected.yMm}
                        />
                      </Field>
                      <Field label={t("printing.layout.width")}>
                        <NumberInput
                          onChange={(value) =>
                            updateElement(
                              selected.id,
                              clampRect(
                                { ...selected, widthMm: value, heightMm: selected.type === "qr" ? value : selected.heightMm },
                                card.widthMm,
                                card.heightMm,
                              ),
                            )
                          }
                          value={selected.widthMm}
                        />
                      </Field>
                      <Field label={t("printing.layout.height")}>
                        <NumberInput
                          onChange={(value) =>
                            updateElement(
                              selected.id,
                              clampRect(
                                { ...selected, heightMm: value, widthMm: selected.type === "qr" ? value : selected.widthMm },
                                card.widthMm,
                                card.heightMm,
                              ),
                            )
                          }
                          value={selected.heightMm}
                        />
                      </Field>

                      {isText ? (
                        <>
                          <Field label={t("printing.layout.fontSize")}>
                            <NumberInput
                              max={96}
                              min={4}
                              onChange={(value) => updateElement(selected.id, { fontSizePt: Math.min(96, Math.max(4, value)) })}
                              value={selected.fontSizePt}
                            />
                          </Field>
                          <Field label={t("printing.layout.color")}>
                            <Input
                              className="h-[42px] p-1"
                              onChange={(event) => updateElement(selected.id, { color: event.target.value })}
                              type="color"
                              value={selected.color}
                            />
                          </Field>
                          <Field label={t("printing.layout.align")}>
                            <Select
                              onChange={(event) => updateElement(selected.id, { align: event.target.value as CardElement["align"] })}
                              value={selected.align}
                            >
                              <option value="left">{t("printing.layout.alignLeft")}</option>
                              <option value="center">{t("printing.layout.alignCenter")}</option>
                              <option value="right">{t("printing.layout.alignRight")}</option>
                            </Select>
                          </Field>
                          <Field label={t("printing.layout.verticalAlign")}>
                            <Select
                              onChange={(event) =>
                                updateElement(selected.id, { verticalAlign: event.target.value as CardElement["verticalAlign"] })
                              }
                              value={selected.verticalAlign}
                            >
                              <option value="top">{t("printing.layout.alignTop")}</option>
                              <option value="middle">{t("printing.layout.alignMiddle")}</option>
                              <option value="bottom">{t("printing.layout.alignBottom")}</option>
                            </Select>
                          </Field>
                          <div className="grid gap-2 sm:col-span-2 sm:grid-cols-3">
                            <Toggle
                              checked={selected.bold}
                              label={t("printing.layout.bold")}
                              onChange={(checked) => updateElement(selected.id, { bold: checked })}
                            />
                            <Toggle
                              checked={selected.shrinkToFit}
                              label={t("printing.layout.shrinkToFit")}
                              onChange={(checked) => updateElement(selected.id, { shrinkToFit: checked })}
                            />
                            <Toggle
                              checked={selected.uppercase}
                              label={t("printing.layout.uppercase")}
                              onChange={(checked) => updateElement(selected.id, { uppercase: checked })}
                            />
                          </div>
                        </>
                      ) : null}
                    </fieldset>
                  </div>
                ) : (
                  <p className="rounded-[8px] bg-[var(--color-surface-soft)] px-4 py-3 text-sm text-slate-500">
                    {t("printing.layout.selectHint")}
                  </p>
                )}
              </div>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
