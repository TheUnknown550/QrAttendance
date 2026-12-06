import { PrintJobStatus, type Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { ApiError } from "../../utils/api-error";
import { successResponse } from "../../utils/api-response";
import { asyncHandler } from "../../utils/async-handler";
import { parseStoredPrintSettings } from "../print-settings/print-settings.schemas";

/** Jobs not picked up by a print station within this window are expired instead of printed late. */
const PENDING_TTL_MS = 10 * 60 * 1000;
/** A claimed job that the station never confirmed is treated as failed after this long. */
const CLAIM_TTL_MS = 2 * 60 * 1000;
/** Repeated requests for the same attendee within this window reuse the existing job. */
const DEDUPE_WINDOW_MS = 20 * 1000;
const CLAIM_BATCH = 5;

const uuid = z.string().uuid();

const createJobSchema = z.object({
  attendeeId: uuid,
  eventSeriesId: uuid,
  eventSessionId: uuid.optional(),
});

const publicCreateJobSchema = z.object({
  qrToken: z.string().min(1).max(500),
});

const claimSchema = z.object({
  eventSeriesId: uuid.optional(),
});

const completeSchema = z.object({
  success: z.boolean(),
  error: z.string().max(500).optional(),
});

const listSchema = z.object({
  eventSeriesId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

type AttendeeForCard = {
  id: string;
  firstName: string;
  surname: string;
  organizationName: string | null;
  attendeeType: string | null;
  email: string | null;
  phone: string | null;
  attendeeNumber: number | null;
  profileImageUrl: string | null;
  qrToken: string;
};

function buildCardData(attendee: AttendeeForCard, eventName: string, sessionTitle: string | null) {
  return {
    firstName: attendee.firstName,
    surname: attendee.surname,
    organizationName: attendee.organizationName,
    attendeeType: attendee.attendeeType,
    email: attendee.email,
    phone: attendee.phone,
    attendeeNumber: attendee.attendeeNumber,
    profileImageUrl: attendee.profileImageUrl,
    qrToken: attendee.qrToken,
    eventName,
    sessionTitle,
  } satisfies Prisma.InputJsonObject;
}

function serializeJob(job: {
  id: string;
  eventSeriesId: string;
  attendeeId: string;
  status: PrintJobStatus;
  source: string;
  cardData: Prisma.JsonValue;
  error: string | null;
  createdAt: Date;
  claimedAt: Date | null;
  completedAt: Date | null;
}) {
  return job;
}

async function queueJob(params: {
  organizationId: string;
  eventSeriesId: string;
  eventName: string;
  sessionTitle: string | null;
  attendee: AttendeeForCard;
  source: string;
}) {
  const settingsRecord = await prisma.eventPrintSettings.findUnique({
    where: { eventSeriesId: params.eventSeriesId },
    select: { settings: true },
  });
  const settings = parseStoredPrintSettings(settingsRecord?.settings);

  if (settings.mode === "off") {
    throw new ApiError(400, "Card printing is turned off for this event");
  }

  const recent = await prisma.printJob.findFirst({
    where: {
      eventSeriesId: params.eventSeriesId,
      attendeeId: params.attendee.id,
      status: { in: [PrintJobStatus.PENDING, PrintJobStatus.CLAIMED] },
      createdAt: { gt: new Date(Date.now() - DEDUPE_WINDOW_MS) },
    },
  });

  if (recent) {
    return { job: recent, duplicate: true };
  }

  const job = await prisma.printJob.create({
    data: {
      organizationId: params.organizationId,
      eventSeriesId: params.eventSeriesId,
      attendeeId: params.attendee.id,
      source: params.source,
      cardData: buildCardData(params.attendee, params.eventName, params.sessionTitle),
    },
  });

  return { job, duplicate: false };
}

async function sweepStaleJobs(organizationId: string) {
  const now = Date.now();
  await prisma.printJob.updateMany({
    where: {
      organizationId,
      status: PrintJobStatus.PENDING,
      createdAt: { lte: new Date(now - PENDING_TTL_MS) },
    },
    data: { status: PrintJobStatus.EXPIRED, completedAt: new Date(now), error: "No print station picked this up in time" },
  });
  await prisma.printJob.updateMany({
    where: {
      organizationId,
      status: PrintJobStatus.CLAIMED,
      claimedAt: { lte: new Date(now - CLAIM_TTL_MS) },
    },
    data: { status: PrintJobStatus.FAILED, completedAt: new Date(now), error: "The print station did not confirm this job" },
  });
}

const attendeeSelect = {
  id: true,
  firstName: true,
  surname: true,
  organizationName: true,
  attendeeType: true,
  email: true,
  phone: true,
  attendeeNumber: true,
  profileImageUrl: true,
  qrToken: true,
} as const;

/** Phone scanner (public link): send the scanned attendee's card to the print station. */
export const publicCreatePrintJob = asyncHandler(async (request, response) => {
  const body = publicCreateJobSchema.parse(request.body);
  const session = await prisma.eventSession.findUnique({
    where: { publicScanToken: request.params.token as string },
    select: {
      title: true,
      eventSeries: { select: { id: true, name: true, organizationId: true } },
    },
  });

  if (!session) {
    throw new ApiError(404, "Scanner link not found");
  }

  const attendee = await prisma.attendee.findFirst({
    where: { qrToken: body.qrToken, organizationId: session.eventSeries.organizationId, deletedAt: null },
    select: attendeeSelect,
  });

  if (!attendee) {
    throw new ApiError(404, "Attendee not found");
  }

  const result = await queueJob({
    organizationId: session.eventSeries.organizationId,
    eventSeriesId: session.eventSeries.id,
    eventName: session.eventSeries.name,
    sessionTitle: session.title,
    attendee,
    source: "phone",
  });

  response.status(result.duplicate ? 200 : 201).json(successResponse({ id: result.job.id, status: result.job.status }, "Sent to print station"));
});

/** Signed-in scanner or attendee page: send a card to the print station. */
export const createPrintJob = asyncHandler(async (request, response) => {
  const organizationId = request.auth!.organizationId as string;
  const body = createJobSchema.parse(request.body);

  const [series, attendee, session] = await Promise.all([
    prisma.eventSeries.findFirst({ where: { id: body.eventSeriesId, organizationId }, select: { id: true, name: true } }),
    prisma.attendee.findFirst({ where: { id: body.attendeeId, organizationId, deletedAt: null }, select: attendeeSelect }),
    body.eventSessionId
      ? prisma.eventSession.findFirst({
          where: { id: body.eventSessionId, eventSeriesId: body.eventSeriesId },
          select: { title: true },
        })
      : Promise.resolve(null),
  ]);

  if (!series) throw new ApiError(404, "Event series not found");
  if (!attendee) throw new ApiError(404, "Attendee not found");

  const result = await queueJob({
    organizationId,
    eventSeriesId: series.id,
    eventName: series.name,
    sessionTitle: session?.title ?? null,
    attendee,
    source: "scanner",
  });

  response.status(result.duplicate ? 200 : 201).json(successResponse({ id: result.job.id, status: result.job.status }, "Sent to print station"));
});

/** Print station: atomically take the next pending jobs so two stations never print the same card. */
export const claimPrintJobs = asyncHandler(async (request, response) => {
  const organizationId = request.auth!.organizationId as string;
  const body = claimSchema.parse(request.body ?? {});

  await sweepStaleJobs(organizationId);

  const candidates = await prisma.printJob.findMany({
    where: {
      organizationId,
      status: PrintJobStatus.PENDING,
      ...(body.eventSeriesId ? { eventSeriesId: body.eventSeriesId } : {}),
    },
    orderBy: { createdAt: "asc" },
    take: CLAIM_BATCH,
    select: { id: true },
  });

  const claimed = [];
  for (const candidate of candidates) {
    const now = new Date();
    const result = await prisma.printJob.updateMany({
      where: { id: candidate.id, status: PrintJobStatus.PENDING },
      data: { status: PrintJobStatus.CLAIMED, claimedAt: now },
    });
    if (result.count === 1) {
      const job = await prisma.printJob.findUnique({ where: { id: candidate.id } });
      if (job) claimed.push(serializeJob(job));
    }
  }

  response.json(successResponse(claimed));
});

export const completePrintJob = asyncHandler(async (request, response) => {
  const organizationId = request.auth!.organizationId as string;
  const body = completeSchema.parse(request.body);
  const id = uuid.parse(request.params.id);

  const result = await prisma.printJob.updateMany({
    where: { id, organizationId, status: PrintJobStatus.CLAIMED },
    data: {
      status: body.success ? PrintJobStatus.PRINTED : PrintJobStatus.FAILED,
      completedAt: new Date(),
      error: body.success ? null : body.error ?? "Printing failed",
    },
  });

  if (result.count === 0) {
    throw new ApiError(409, "This print job is no longer waiting to be confirmed");
  }

  response.json(successResponse({ id }));
});

export const retryPrintJob = asyncHandler(async (request, response) => {
  const organizationId = request.auth!.organizationId as string;
  const id = uuid.parse(request.params.id);

  const result = await prisma.printJob.updateMany({
    where: {
      id,
      organizationId,
      status: { in: [PrintJobStatus.FAILED, PrintJobStatus.EXPIRED, PrintJobStatus.PRINTED] },
    },
    data: { status: PrintJobStatus.PENDING, createdAt: new Date(), claimedAt: null, completedAt: null, error: null },
  });

  if (result.count === 0) {
    throw new ApiError(409, "This print job can't be retried right now");
  }

  response.json(successResponse({ id }));
});

export const listPrintJobs = asyncHandler(async (request, response) => {
  const organizationId = request.auth!.organizationId as string;
  const query = listSchema.parse(request.query);

  await sweepStaleJobs(organizationId);

  const jobs = await prisma.printJob.findMany({
    where: { organizationId, ...(query.eventSeriesId ? { eventSeriesId: query.eventSeriesId } : {}) },
    orderBy: { createdAt: "desc" },
    take: query.limit,
  });

  response.json(successResponse(jobs.map(serializeJob)));
});
