import { Router } from "express";
import { createRateLimit } from "../../middleware/rate-limit";
import {
  claimPrintJobs,
  completePrintJob,
  createPrintJob,
  listPrintJobs,
  publicCreatePrintJob,
  retryPrintJob,
} from "./print-jobs.controller";

const printJobsRouter = Router();

printJobsRouter.get("/", listPrintJobs);
printJobsRouter.post("/", createPrintJob);
printJobsRouter.post("/claim", claimPrintJobs);
printJobsRouter.post("/:id/complete", completePrintJob);
printJobsRouter.post("/:id/retry", retryPrintJob);

export const publicPrintJobRateLimit = createRateLimit({
  windowMs: 60_000,
  maxRequests: 60,
  message: "Too many print requests. Please wait a moment.",
  keyPrefix: "public-print-job",
});

export { printJobsRouter, publicCreatePrintJob };
