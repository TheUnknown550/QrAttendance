import { z } from "zod";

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

const MAX_PAPER_MM = 300;
const MAX_LOGO_DATA_URL_LENGTH = 700_000;

const mm = z.number().finite().min(0).max(MAX_PAPER_MM);

const cardElementSchema = z
  .object({
    id: z.string().min(1).max(64),
    type: z.enum(["field", "text", "qr", "photo", "logo"]),
    field: z.enum(CARD_FIELD_KEYS).optional(),
    text: z.string().max(500).optional(),
    imageDataUrl: z
      .string()
      .max(MAX_LOGO_DATA_URL_LENGTH)
      .regex(/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/, "Logo must be a PNG, JPEG, WEBP or GIF image")
      .optional(),
    prefix: z.string().max(100).optional(),
    xMm: mm,
    yMm: mm,
    widthMm: z.number().finite().min(1).max(MAX_PAPER_MM),
    heightMm: z.number().finite().min(1).max(MAX_PAPER_MM),
    fontSizePt: z.number().finite().min(4).max(96).default(10),
    bold: z.boolean().default(false),
    align: z.enum(["left", "center", "right"]).default("center"),
    verticalAlign: z.enum(["top", "middle", "bottom"]).default("middle"),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .default("#000000"),
    shrinkToFit: z.boolean().default(true),
    uppercase: z.boolean().default(false),
  })
  .refine((element) => element.type !== "field" || Boolean(element.field), {
    message: "Field elements need a field",
    path: ["field"],
  });

export const printSettingsSchema = z.object({
  version: z.literal(1).default(1),
  mode: z.enum(["ask", "auto", "off"]),
  offerReprintOnDuplicate: z.boolean().default(true),
  printerName: z
    .string()
    .trim()
    .min(1)
    .max(120)
    // Printer name is embedded in a Windows batch launcher, so block characters cmd.exe treats specially.
    .regex(/^[^"%&|<>^!\r\n]+$/, "Printer name contains characters that are not allowed"),
  paper: z.object({
    preset: z.enum(["A7", "A6", "CR80", "custom"]),
    orientation: z.enum(["portrait", "landscape"]),
    widthMm: z.number().finite().min(20).max(MAX_PAPER_MM),
    heightMm: z.number().finite().min(20).max(MAX_PAPER_MM),
  }),
  offsetXMm: z.number().finite().min(-20).max(20).default(0),
  offsetYMm: z.number().finite().min(-20).max(20).default(0),
  copies: z.number().int().min(1).max(5).default(1),
  fontFamily: z.string().max(200).regex(/^[^<>{};]*$/).default(""),
  showBorder: z.boolean().default(false),
  elements: z.array(cardElementSchema).max(30),
});

export type PrintSettings = z.infer<typeof printSettingsSchema>;

export const DEFAULT_PRINT_SETTINGS: PrintSettings = {
  version: 1,
  mode: "ask",
  offerReprintOnDuplicate: true,
  printerName: "TP874 S",
  paper: { preset: "A7", orientation: "portrait", widthMm: 74, heightMm: 105 },
  offsetXMm: 0,
  offsetYMm: 0,
  copies: 1,
  fontFamily: "",
  showBorder: false,
  elements: [
    {
      id: "full-name",
      type: "field",
      field: "fullName",
      xMm: 4,
      yMm: 8,
      widthMm: 66,
      heightMm: 16,
      fontSizePt: 16,
      bold: true,
      align: "center",
      verticalAlign: "middle",
      color: "#000000",
      shrinkToFit: true,
      uppercase: false,
    },
    {
      id: "company",
      type: "field",
      field: "organizationName",
      xMm: 4,
      yMm: 25,
      widthMm: 66,
      heightMm: 9,
      fontSizePt: 10,
      bold: false,
      align: "center",
      verticalAlign: "middle",
      color: "#000000",
      shrinkToFit: true,
      uppercase: false,
    },
    {
      id: "attendee-type",
      type: "field",
      field: "attendeeType",
      xMm: 4,
      yMm: 35,
      widthMm: 66,
      heightMm: 8,
      fontSizePt: 11,
      bold: true,
      align: "center",
      verticalAlign: "middle",
      color: "#000000",
      shrinkToFit: true,
      uppercase: false,
    },
    {
      id: "qr",
      type: "qr",
      xMm: 17,
      yMm: 50,
      widthMm: 40,
      heightMm: 40,
      fontSizePt: 10,
      bold: false,
      align: "center",
      verticalAlign: "middle",
      color: "#000000",
      shrinkToFit: true,
      uppercase: false,
    },
  ],
};

export function parseStoredPrintSettings(value: unknown): PrintSettings {
  const parsed = printSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_PRINT_SETTINGS;
}
