/** Loads the generated star catalog (see scripts/build-catalog.ts). */

export interface StarMeta {
  /** Proper name, e.g. "Sirius". */
  n?: string;
  /** Bayer letter or Flamsteed number, e.g. "α" or "61". */
  d?: string;
  /** Constellation abbreviation, e.g. "CMa". */
  c?: string;
  hip: number;
}

export interface Constellation {
  id: string;
  name: string;
  gen: string;
  rank: number;
  /** Label position [raDeg, decDeg]. */
  label: [number, number];
  /** Polylines, each flattened [ra, dec, ra, dec, ...] in degrees. */
  lines: number[][];
}

export interface Catalog {
  count: number;
  /** [raRad, decRad, mag, bv] × count, brightest first. */
  data: Float32Array;
  stars: Record<number, StarMeta>;
  constellations: Constellation[];
  constellationById: Map<string, Constellation>;
}

export async function loadCatalog(baseUrl: string): Promise<Catalog> {
  const [bin, meta] = await Promise.all([
    fetch(`${baseUrl}data/stars.bin`).then((r) => {
      if (!r.ok) throw new Error(`stars.bin: ${r.status}`);
      return r.arrayBuffer();
    }),
    fetch(`${baseUrl}data/catalog.json`).then((r) => {
      if (!r.ok) throw new Error(`catalog.json: ${r.status}`);
      return r.json();
    }),
  ]);
  const constellations = meta.constellations as Constellation[];
  return {
    count: meta.count,
    data: new Float32Array(bin),
    stars: meta.stars,
    constellations,
    constellationById: new Map(constellations.map((c) => [c.id, c])),
  };
}

/** "Sirius", or "α Canis Majoris" for stars without a proper name. */
export function starDisplayName(cat: Catalog, index: number): string | null {
  const m = cat.stars[index];
  if (!m) return null;
  if (m.n) return m.n;
  return designation(cat, index);
}

export function designation(cat: Catalog, index: number): string | null {
  const m = cat.stars[index];
  if (!m?.d) return null;
  const con = m.c ? cat.constellationById.get(m.c) : undefined;
  return con ? `${m.d} ${con.gen}` : m.d;
}
