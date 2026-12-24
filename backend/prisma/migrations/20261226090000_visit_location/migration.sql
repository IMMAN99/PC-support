-- Where a home visit is, chosen on the map: two empty columns; existing rows are not changed.
ALTER TABLE "service_request" ADD COLUMN "locationLat" DOUBLE PRECISION, ADD COLUMN "locationLng" DOUBLE PRECISION;
