import { z } from 'zod';

/** True when the template has every placeholder MapLibre needs. */
export function hasTilePlaceholders(template: string): boolean {
  return ['{z}', '{y}', '{x}'].every((part) => template.includes(part));
}

/** Only tile templates served by Esri's public Wayback host are accepted. */
export const WAYBACK_TILE_PREFIX = 'https://wayback.maptiles.arcgis.com/';

export const waybackReleaseSchema = z.object({
  releaseNum: z.number().int().positive(),
  /** Publication date of the release (not the capture date of each tile). */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  tileUrlTemplate: z
    .string()
    .startsWith(WAYBACK_TILE_PREFIX)
    .refine(hasTilePlaceholders, 'Missing {z}/{y}/{x} placeholders'),
});

export const waybackCatalogSchema = z.object({
  /** `bundled` means the offline list shipped with OpenArgos, which may be outdated. */
  source: z.enum(['live', 'bundled']),
  releases: z.array(waybackReleaseSchema).min(2),
});

export type WaybackRelease = z.infer<typeof waybackReleaseSchema>;
export type WaybackCatalog = z.infer<typeof waybackCatalogSchema>;
