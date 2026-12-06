import QRCode from "qrcode";
import { resolveMediaUrl } from "./utils";

export const CARD_FIELD_KEYS = [
  "fullName",
  "firstName",
  "surname",
  "organizationName",
  "attendeeType",
  "attendeeNumber",
  "email",
  "phone",
  "eventName",
  "sessionTitle",
] as const;

export type CardFieldKey = (typeof CARD_FIELD_KEYS)[number];
export type CardElementType = "field" | "text" | "qr" | "photo" | "logo";

export type CardElement = {
  id: string;
  type: CardElementType;
  field?: CardFieldKey;
  text?: string;
  imageDataUrl?: string;
  prefix?: string;
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
  fontSizePt: number;
  bold: boolean;
  align: "left" | "center" | "right";
  verticalAlign: "top" | "middle" | "bottom";
  color: string;
  shrinkToFit: boolean;
  uppercase: boolean;
};

export type PaperPreset = "A7" | "A6" | "CR80" | "custom";

export type PrintSettings = {
  version: 1;
  mode: "ask" | "auto" | "off";
  offerReprintOnDuplicate: boolean;
  printerName: string;
  paper: {
    preset: PaperPreset;
    orientation: "portrait" | "landscape";
    widthMm: number;
    heightMm: number;
  };
  offsetXMm: number;
  offsetYMm: number;
  copies: number;
  fontFamily: string;
  showBorder: boolean;
  elements: CardElement[];
};

export type CardData = {
  firstName: string;
  surname: string;
  organizationName?: string | null;
  attendeeType?: string | null;
  attendeeNumber?: number | null;
  email?: string | null;
  phone?: string | null;
  profileImageUrl?: string | null;
  qrToken: string;
  eventName?: string | null;
  sessionTitle?: string | null;
};

/** Portrait dimensions (width x height, mm) for each paper preset. */
export const PAPER_PRESETS: Record<Exclude<PaperPreset, "custom">, { widthMm: number; heightMm: number }> = {
  A7: { widthMm: 74, heightMm: 105 },
  A6: { widthMm: 105, heightMm: 148 },
  CR80: { widthMm: 54, heightMm: 85.6 },
};

export const DEFAULT_FONT_STACK = '"Leelawadee UI", "Sarabun", "Noto Sans Thai", Tahoma, "Segoe UI", sans-serif';
export const PX_PER_MM = 96 / 25.4;

export function getCardSize(settings: PrintSettings) {
  const { widthMm, heightMm, orientation } = settings.paper;
  const short = Math.min(widthMm, heightMm);
  const long = Math.max(widthMm, heightMm);
  return orientation === "landscape" ? { widthMm: long, heightMm: short } : { widthMm: short, heightMm: long };
}

export function createElementId() {
  return `el-${Math.random().toString(36).slice(2, 10)}`;
}

export function getFieldValue(field: CardFieldKey, data: CardData): string {
  switch (field) {
    case "fullName":
      return [data.firstName, data.surname].filter(Boolean).join(" ");
    case "attendeeNumber":
      return data.attendeeNumber != null ? String(data.attendeeNumber) : "";
    default:
      return (data[field] ?? "").toString();
  }
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function num(value: number) {
  return Number.isFinite(value) ? Number(value.toFixed(2)) : 0;
}

const FLEX_ALIGN = { left: "flex-start", center: "center", right: "flex-end" } as const;
const FLEX_VALIGN = { top: "flex-start", middle: "center", bottom: "flex-end" } as const;

function elementBoxStyle(element: CardElement) {
  return [
    `left:${num(element.xMm)}mm`,
    `top:${num(element.yMm)}mm`,
    `width:${num(element.widthMm)}mm`,
    `height:${num(element.heightMm)}mm`,
  ].join(";");
}

async function renderElement(element: CardElement, data: CardData, qrCache: Map<string, string>) {
  const box = elementBoxStyle(element);

  if (element.type === "qr") {
    if (!data.qrToken) return "";
    let qr = qrCache.get(data.qrToken);
    if (!qr) {
      qr = await QRCode.toDataURL(data.qrToken, { margin: 0, width: 600, errorCorrectionLevel: "M" });
      qrCache.set(data.qrToken, qr);
    }
    return `<div class="el img" style="${box}"><img alt="" src="${qr}" /></div>`;
  }

  if (element.type === "photo") {
    const src = resolveMediaUrl(data.profileImageUrl);
    if (!src) return "";
    return `<div class="el img photo" style="${box}"><img alt="" src="${escapeHtml(src)}" /></div>`;
  }

  if (element.type === "logo") {
    if (!element.imageDataUrl || !element.imageDataUrl.startsWith("data:image/")) return "";
    return `<div class="el img" style="${box}"><img alt="" src="${escapeHtml(element.imageDataUrl)}" /></div>`;
  }

  const rawValue = element.type === "field" && element.field ? getFieldValue(element.field, data) : element.text ?? "";
  if (!rawValue.trim()) return "";
  const value = `${element.type === "field" ? element.prefix ?? "" : ""}${rawValue}`;

  const style = [
    box,
    `justify-content:${FLEX_ALIGN[element.align]}`,
    `align-items:${FLEX_VALIGN[element.verticalAlign]}`,
    `color:${/^#[0-9a-fA-F]{6}$/.test(element.color) ? element.color : "#000000"}`,
  ].join(";");
  const textStyle = [
    `font-size:${num(element.fontSizePt)}pt`,
    `font-weight:${element.bold ? 700 : 400}`,
    `text-align:${element.align}`,
    element.uppercase ? "text-transform:uppercase" : "",
  ]
    .filter(Boolean)
    .join(";");

  return `<div class="el text" style="${style}"${element.shrinkToFit ? ` data-fit="${num(element.fontSizePt)}"` : ""}><div class="txt" style="${textStyle}">${escapeHtml(value)}</div></div>`;
}

/**
 * Builds a standalone HTML document containing one page per card. The same document is used for
 * the on-screen preview and for printing, so what admins see is what gets printed.
 */
export async function buildCardDocument(settings: PrintSettings, cards: CardData[], options: { preview?: boolean } = {}) {
  const { widthMm, heightMm } = getCardSize(settings);
  const fontFamily = settings.fontFamily.trim() ? `${settings.fontFamily.replace(/[<>{};]/g, "")}, ${DEFAULT_FONT_STACK}` : DEFAULT_FONT_STACK;
  const qrCache = new Map<string, string>();

  const pages: string[] = [];
  for (const data of cards) {
    const elements = await Promise.all(settings.elements.map((element) => renderElement(element, data, qrCache)));
    pages.push(
      `<section class="card"><div class="inner" style="transform:translate(${num(settings.offsetXMm)}mm,${num(settings.offsetYMm)}mm)">${elements.join("")}</div></section>`,
    );
  }

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8" />
<style>
@page { size: ${num(widthMm)}mm ${num(heightMm)}mm; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; }
body { font-family: ${fontFamily}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.card { position: relative; width: ${num(widthMm)}mm; height: ${num(heightMm)}mm; overflow: hidden; break-after: page; page-break-after: always; ${settings.showBorder ? "outline: 0.2mm solid #000; outline-offset: -0.2mm;" : ""} }
.card:last-child { break-after: auto; page-break-after: auto; }
.inner { position: absolute; inset: 0; }
.el { position: absolute; display: flex; overflow: hidden; }
.el.img { align-items: center; justify-content: center; }
.el img { width: 100%; height: 100%; object-fit: contain; display: block; }
.el.photo img { object-fit: cover; }
.txt { width: 100%; line-height: 1.15; overflow-wrap: anywhere; word-break: break-word; white-space: pre-wrap; }
${options.preview ? "html, body { overflow: hidden; }" : ""}
</style></head><body>${pages.join("")}</body></html>`;
}

async function waitForDocumentReady(doc: Document) {
  await Promise.all(
    Array.from(doc.images).map((image) =>
      image.complete
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            image.addEventListener("load", () => resolve(), { once: true });
            image.addEventListener("error", () => resolve(), { once: true });
          }),
    ),
  );

  try {
    await doc.fonts?.ready;
  } catch {
    // Fonts API unavailable; continue with fallback fonts.
  }
}

/** Shrinks text in elements marked data-fit until it fits inside its box. */
export function fitCardText(doc: Document) {
  doc.querySelectorAll<HTMLElement>(".el[data-fit]").forEach((box) => {
    const text = box.firstElementChild as HTMLElement | null;
    if (!text) return;
    let size = Number(box.dataset.fit) || 10;
    text.style.fontSize = `${size}pt`;
    let guard = 0;
    while ((text.scrollHeight > box.clientHeight + 0.5 || text.scrollWidth > box.clientWidth + 0.5) && size > 4 && guard < 200) {
      size -= 0.5;
      text.style.fontSize = `${size}pt`;
      guard += 1;
    }
  });
}

export async function prepareCardFrame(iframe: HTMLIFrameElement) {
  const doc = iframe.contentDocument;
  if (!doc) return;
  await waitForDocumentReady(doc);
  fitCardText(doc);
}

/**
 * Prints cards through a hidden iframe. When Chrome/Edge is started with --kiosk-printing the job
 * goes straight to the default printer without a dialog; otherwise the normal print dialog opens.
 */
export async function printCards(settings: PrintSettings, cards: CardData[]) {
  const copies = Math.min(Math.max(Math.round(settings.copies) || 1, 1), 5);
  const pages = cards.flatMap((card) => Array.from({ length: copies }, () => card));
  const html = await buildCardDocument(settings, pages);
  const { widthMm, heightMm } = getCardSize(settings);

  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.setAttribute("sandbox", "allow-same-origin allow-modals");
  Object.assign(iframe.style, {
    position: "fixed",
    left: "-10000px",
    top: "0",
    width: `${widthMm}mm`,
    height: `${heightMm}mm`,
    border: "0",
  });

  const loaded = new Promise<void>((resolve) => iframe.addEventListener("load", () => resolve(), { once: true }));
  iframe.srcdoc = html;
  document.body.appendChild(iframe);

  try {
    await loaded;
    await prepareCardFrame(iframe);
    const frameWindow = iframe.contentWindow;
    if (!frameWindow) throw new Error("Print frame is not available");
    frameWindow.focus();
    frameWindow.print();
  } finally {
    // print() blocks until the dialog closes (or returns immediately in kiosk mode); give the
    // spooler a moment to read the document before removing the frame.
    window.setTimeout(() => iframe.remove(), 3000);
  }
}

export function getSampleCardData(eventName?: string | null): CardData {
  const placeholder =
    "data:image/svg+xml;charset=utf-8," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#e2e8f0"/><circle cx="150" cy="115" r="55" fill="#94a3b8"/><rect x="60" y="190" width="180" height="90" rx="45" fill="#94a3b8"/></svg>',
    );

  return {
    firstName: "สมชาย",
    surname: "ใจดี",
    organizationName: "Chulalongkorn University",
    attendeeType: "VIP",
    attendeeNumber: 12,
    email: "somchai@example.com",
    phone: "081-234-5678",
    profileImageUrl: placeholder,
    qrToken: "SAMPLE-QR-TOKEN",
    eventName: eventName ?? "Sample Event",
    sessionTitle: "Day 1",
  };
}

// --- Device print mode -----------------------------------------------------------------------

/**
 * How this device handles cards after a check-in:
 * - "local": this device is connected to the printer and prints itself (also prints jobs sent by phones)
 * - "station": send the card to the print station PC
 * - "off": don't print from this device
 */
export type DevicePrintMode = "local" | "station" | "off";

export function readDevicePrintMode(storageKey: string, defaultMode: DevicePrintMode): DevicePrintMode {
  try {
    const value = window.localStorage.getItem(storageKey);
    if (value === "local" || value === "station" || value === "off") return value;
  } catch {
    // Storage blocked; fall back to the default.
  }
  return defaultMode;
}

/** Separate keys so a PC running the signed-in scanner and a phone link keep independent choices. */
export const DEVICE_MODE_KEYS = {
  app: "eventqr-print-mode-app",
  phone: "eventqr-print-mode-phone",
} as const;

export function writeDevicePrintMode(storageKey: string, mode: DevicePrintMode) {
  try {
    window.localStorage.setItem(storageKey, mode);
  } catch {
    // Storage blocked; the choice just won't persist.
  }
}

export type PrintJobStatus = "PENDING" | "CLAIMED" | "PRINTED" | "FAILED" | "EXPIRED";

export type PrintJob = {
  id: string;
  eventSeriesId: string;
  attendeeId: string;
  status: PrintJobStatus;
  source: string;
  cardData: CardData;
  error: string | null;
  createdAt: string;
  claimedAt: string | null;
  completedAt: string | null;
};

// --- Windows launcher -----------------------------------------------------------------------

export function sanitizePrinterName(name: string) {
  return name.replace(/["%&|<>^!\r\n]/g, "").trim();
}

/**
 * A Windows batch file that makes the chosen printer the default and opens the scanner in a
 * dedicated Chrome (or Edge) profile with --kiosk-printing, so cards print without a dialog.
 */
export function buildLauncherScript(printerName: string, scannerUrl: string) {
  const printer = sanitizePrinterName(printerName);
  const url = scannerUrl.replace(/["%&|<>^!\r\n]/g, "");
  const lines = [
    "@echo off",
    "chcp 65001 >nul",
    "title EventQR Print Station",
    `set "PRINTER=${printer}"`,
    `set "URL=${url}"`,
    'set "PROFILE=%LOCALAPPDATA%\\EventQR-PrintStation"',
    "",
    "echo Setting \"%PRINTER%\" as the default printer...",
    'reg add "HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Windows" /v LegacyDefaultPrinterMode /t REG_DWORD /d 1 /f >nul',
    'rundll32 printui.dll,PrintUIEntry /y /n "%PRINTER%"',
    "if errorlevel 1 echo WARNING: could not set \"%PRINTER%\" as default. Check the printer name in Settings ^> Printers.",
    "",
    'set "BROWSER="',
    'if exist "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" set "BROWSER=%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not defined BROWSER if exist "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe" set "BROWSER=%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not defined BROWSER if exist "%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe" set "BROWSER=%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not defined BROWSER if exist "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" set "BROWSER=%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not defined BROWSER if exist "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" set "BROWSER=%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe"',
    "if not defined BROWSER (",
    "  echo Chrome or Edge was not found.",
    "  pause",
    "  exit /b 1",
    ")",
    "",
    "echo Opening the scanner with silent printing...",
    'start "" "%BROWSER%" --kiosk-printing --user-data-dir="%PROFILE%" --no-first-run --no-default-browser-check "%URL%"',
    "",
  ];
  return lines.join("\r\n");
}

export function downloadTextFile(filename: string, content: string) {
  const blob = new Blob([content], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Reads an image file and downsizes it to a PNG/JPEG data URL small enough to store in settings. */
export async function imageFileToDataUrl(file: File, maxSide = 600): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not read image"));
      img.src = objectUrl;
    });
    const ratio = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = canvas.toDataURL("image/png");
    return png.length < 650_000 ? png : canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
