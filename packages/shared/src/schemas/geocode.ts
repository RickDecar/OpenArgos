import { z } from 'zod';

/** Free-text place query accepted by `GET /api/geocode`. */
export const geocodeQuerySchema = z.string().trim().min(2).max(120);

export const geocodeResultSchema = z.object({
  label: z.string().min(1).max(300),
  lat: z.number().finite().min(-90).max(90),
  lon: z.number().finite().min(-180).max(180),
});
export type GeocodeResult = z.infer<typeof geocodeResultSchema>;

export const geocodeResponseSchema = z.object({
  source: z.enum(['nominatim', 'demo']),
  attribution: z.string().min(1),
  results: z.array(geocodeResultSchema).max(10),
});
export type GeocodeResponse = z.infer<typeof geocodeResponseSchema>;
