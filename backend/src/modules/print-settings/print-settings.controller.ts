import { prisma } from "../../lib/prisma";
import { ApiError } from "../../utils/api-error";
import { successResponse } from "../../utils/api-response";
import { asyncHandler } from "../../utils/async-handler";
import { touchOrganizationActivity } from "../organizations/organizations.activity";
import { parseStoredPrintSettings, printSettingsSchema } from "./print-settings.schemas";

async function loadSettings(eventSeriesId: string) {
  const record = await prisma.eventPrintSettings.findUnique({
    where: { eventSeriesId },
    select: { settings: true },
  });

  return parseStoredPrintSettings(record?.settings);
}

async function requireScopedSeriesId(eventSeriesId: string, organizationId: string) {
  const series = await prisma.eventSeries.findFirst({
    where: { id: eventSeriesId, organizationId },
    select: { id: true },
  });

  if (!series) {
    throw new ApiError(404, "Event series not found");
  }

  return series.id;
}

export const getPrintSettings = asyncHandler(async (request, response) => {
  const organizationId = request.auth!.organizationId as string;
  const eventSeriesId = await requireScopedSeriesId(request.params.id as string, organizationId);

  response.json(successResponse(await loadSettings(eventSeriesId)));
});

export const updatePrintSettings = asyncHandler(async (request, response) => {
  const organizationId = request.auth!.organizationId as string;
  const eventSeriesId = await requireScopedSeriesId(request.params.id as string, organizationId);
  const settings = printSettingsSchema.parse(request.body);

  await prisma.eventPrintSettings.upsert({
    where: { eventSeriesId },
    create: { eventSeriesId, settings },
    update: { settings },
  });

  await touchOrganizationActivity(organizationId);

  response.json(successResponse(settings, "Print settings saved"));
});

export const getPublicPrintSettings = asyncHandler(async (request, response) => {
  const session = await prisma.eventSession.findUnique({
    where: { publicScanToken: request.params.token as string },
    select: { eventSeriesId: true },
  });

  if (!session) {
    throw new ApiError(404, "Scanner link not found");
  }

  response.json(successResponse(await loadSettings(session.eventSeriesId)));
});
