-- The team page (src/team). Three columns; nothing else is changed. Every technician starts with Friday (5) as a day off.
ALTER TABLE "technician_profile" ADD COLUMN "daysOff" INTEGER[] DEFAULT ARRAY[5]::INTEGER[];
ALTER TABLE "technician_presence" ADD COLUMN "freeSince" TIMESTAMP(3);
ALTER TABLE "staff_message" ADD COLUMN "notTakenAt" TIMESTAMP(3);
