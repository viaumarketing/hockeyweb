// Venues: how the office names them and links to a map.

type VenueLike = { name: string; address?: string | null; city?: string | null };

/** "Memorial Arena, 100 Main St, Springfield" */
export const venueLine = (v: VenueLike): string => [v.name, v.address, v.city].filter(Boolean).join(', ');

/** A map search for a venue: no API key, and no map script on our pages. */
export const mapLink = (v: VenueLike): string =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(venueLine(v))}`;
