import { z } from 'zod';

export const MAX_ANNOTATIONS = 100;
export const MAX_AREA_POINTS = 50;
export const MAX_NOTE_TEXT = 200;
export const MAX_AREA_NAME = 60;

const positionSchema = z.object({
  lon: z.number().finite().min(-180).max(180),
  lat: z.number().finite().min(-90).max(90),
});

const annotationBase = {
  id: z.string().min(1).max(64),
  createdAt: z.string().datetime(),
};

export const noteAnnotationSchema = z.object({
  ...annotationBase,
  kind: z.literal('note'),
  point: positionSchema,
  text: z.string().trim().min(1).max(MAX_NOTE_TEXT),
});

export const areaAnnotationSchema = z.object({
  ...annotationBase,
  kind: z.literal('area'),
  name: z.string().trim().min(1).max(MAX_AREA_NAME),
  ring: z.array(positionSchema).min(3).max(MAX_AREA_POINTS),
});

/** A note or an area of interest drawn by the analyst. */
export const annotationSchema = z.discriminatedUnion('kind', [
  noteAnnotationSchema,
  areaAnnotationSchema,
]);
export type NoteAnnotation = z.infer<typeof noteAnnotationSchema>;
export type AreaAnnotation = z.infer<typeof areaAnnotationSchema>;
export type Annotation = z.infer<typeof annotationSchema>;
