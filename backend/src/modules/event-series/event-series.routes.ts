import { Router } from "express";
import {
  addSessionAttendance,
  createEventSeries,
  createEventSession,
  deleteEventSeries,
  deleteEventSession,
  getEventSession,
  getEventSeries,
  listEventSeries,
  removeSessionAttendance,
  updateEventSeries,
  updateEventSession,
} from "./event-series.controller";
import { checkInPhotoUpload } from "../scan/scan.upload";
import { OrganizationRole } from "@prisma/client";
import { requireOrganizationRole } from "../../middleware/auth";
import { getPrintSettings, updatePrintSettings } from "../print-settings/print-settings.controller";

const eventSeriesRouter = Router();

eventSeriesRouter.get("/", listEventSeries);
eventSeriesRouter.post("/", createEventSeries);
eventSeriesRouter.get("/:id", getEventSeries);
eventSeriesRouter.patch("/:id", updateEventSeries);
eventSeriesRouter.delete("/:id", deleteEventSeries);
eventSeriesRouter.get("/:id/print-settings", getPrintSettings);
eventSeriesRouter.put(
  "/:id/print-settings",
  requireOrganizationRole([OrganizationRole.OWNER, OrganizationRole.ADMIN]),
  updatePrintSettings,
);
eventSeriesRouter.post("/:id/sessions", createEventSession);
eventSeriesRouter.get("/:id/sessions/:sessionId", getEventSession);
eventSeriesRouter.patch("/:id/sessions/:sessionId", updateEventSession);
eventSeriesRouter.delete("/:id/sessions/:sessionId", deleteEventSession);
eventSeriesRouter.post(
  "/:id/sessions/:sessionId/attendance",
  checkInPhotoUpload.single("photo"),
  addSessionAttendance,
);
eventSeriesRouter.delete("/:id/sessions/:sessionId/attendance/:attendeeId", removeSessionAttendance);

export { eventSeriesRouter };
