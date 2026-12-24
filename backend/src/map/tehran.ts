import { BadRequestException } from "@nestjs/common";

/** Home visits are in Tehran only. A box around the city, a little larger than it: staff confirm the place by phone (the site has the same numbers in assets/js/site/map.js). */
export const TEHRAN = { south: 35.55, north: 35.84, west: 51.08, east: 51.62 };
export const inTehran = (lat: number, lng: number) => lat >= TEHRAN.south && lat <= TEHRAN.north && lng >= TEHRAN.west && lng <= TEHRAN.east;

/** Two real numbers inside Tehran, or a 400. */
export function tehranPoint(lat: unknown, lng: unknown): { lat: number; lng: number } {
  if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) throw new BadRequestException("INVALID_LOCATION");
  if (!inTehran(lat, lng)) throw new BadRequestException("OUTSIDE_TEHRAN");
  return { lat, lng };
}
