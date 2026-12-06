-- CreateTable
CREATE TABLE "event_print_settings" (
    "eventSeriesId" UUID NOT NULL,
    "settings" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "event_print_settings_pkey" PRIMARY KEY ("eventSeriesId")
);

-- AddForeignKey
ALTER TABLE "event_print_settings" ADD CONSTRAINT "event_print_settings_eventSeriesId_fkey" FOREIGN KEY ("eventSeriesId") REFERENCES "event_series"("id") ON DELETE CASCADE ON UPDATE CASCADE;
