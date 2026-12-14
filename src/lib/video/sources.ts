// What sends a camera's picture (cameras.source). The office says it when it adds or edits a
// camera; the camera's page then shows the setup steps for it (a Spiideo camera gets its own, see
// spiideo.ts). Empty means not said. Pure: the forms, the actions and the cameras list share it.

export const CAMERA_SOURCES = ['spiideo', 'encoder', 'phone', 'other'] as const;
export type CameraSource = (typeof CAMERA_SOURCES)[number];

/** The choices under "What sends the picture?". */
export const SOURCE_LABEL: Record<CameraSource, string> = {
  spiideo: 'A Spiideo camera',
  encoder: 'Streaming software or a hardware encoder',
  phone: 'A phone',
  other: 'Something else',
};

/** On the cameras list, before the rink: "Spiideo · North Arena". */
export const SOURCE_SHORT: Record<CameraSource, string> = {
  spiideo: 'Spiideo',
  encoder: 'Encoder',
  phone: 'Phone',
  other: 'Other source',
};

export function isCameraSource(v: unknown): v is CameraSource {
  return typeof v === 'string' && (CAMERA_SOURCES as readonly string[]).includes(v);
}

/** A stored or submitted value as a source; anything else is "not said" (null). */
export function cameraSource(v: unknown): CameraSource | null {
  return isCameraSource(v) ? v : null;
}

/** "Spiideo", "Encoder"... or null when the camera's source isn't said. */
export function sourceShort(v: string | null | undefined): string | null {
  const s = cameraSource(v);
  return s ? SOURCE_SHORT[s] : null;
}
