-- CreateEnum
CREATE TYPE "PrintJobStatus" AS ENUM ('PENDING', 'CLAIMED', 'PRINTED', 'FAILED', 'EXPIRED');

-- CreateTable
CREATE TABLE "print_jobs" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "event_series_id" UUID NOT NULL,
    "attendee_id" UUID NOT NULL,
    "status" "PrintJobStatus" NOT NULL DEFAULT 'PENDING',
    "source" TEXT NOT NULL,
    "card_data" JSONB NOT NULL,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimed_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "print_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "print_jobs_organization_id_status_created_at_idx" ON "print_jobs"("organization_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "print_jobs_event_series_id_idx" ON "print_jobs"("event_series_id");

-- AddForeignKey
ALTER TABLE "print_jobs" ADD CONSTRAINT "print_jobs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "print_jobs" ADD CONSTRAINT "print_jobs_event_series_id_fkey" FOREIGN KEY ("event_series_id") REFERENCES "event_series"("id") ON DELETE CASCADE ON UPDATE CASCADE;
