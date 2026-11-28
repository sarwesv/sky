/**
 * Converts the raw d3-celestial data in data/source/ into compact runtime assets:
 *
 *   public/data/stars.bin     Float32Array, 4 floats per star: [raRad, decRad, mag, bv],
 *                             sorted brightest first (so index order == draw priority).
 *   public/data/catalog.json  Star names/designations keyed by index into stars.bin,
 *                             plus constellation names, label positions and stick figures.
 *   public/data/art.json      Constellation illustrations: image file + 3 anchor stars
 *                             (pixel position ↔ RA/Dec) used to place each image on the sky.
 *
 * Run with: npm run build:catalog
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (f: string) => JSON.parse(readFileSync(join(root, 'data/source', f), 'utf8'));

const DEG = Math.PI / 180;
/** d3-celestial stores RA as a longitude in [-180, 180]; convert to [0, 360). */
const raDeg = (lon: number) => (lon < 0 ? lon + 360 : lon);
const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

interface StarFeature {
  id: number;
  properties: { mag: number; bv: string };
  geometry: { coordinates: [number, number] };
}
interface NameEntry {
  name: string;
  bayer: string;
  flam: string;
  c: string;
}

const stars: StarFeature[] = src('stars.6.json').features;
const names: Record<string, NameEntry> = src('starnames.json');
const consts = src('constellations.json').features as {
  id: string;
  properties: { name: string; gen: string; rank: string };
  geometry: { coordinates: [number, number] };
}[];
const lines = src('constellations.lines.json').features as {
  id: string;
  geometry: { coordinates: [number, number][][] };
}[];

stars.sort((a, b) => a.properties.mag - b.properties.mag);

const buf = new Float32Array(stars.length * 4);
const starMeta: Record<number, { n?: string; d?: string; c?: string; hip: number }> = {};

stars.forEach((s, i) => {
  const [lon, dec] = s.geometry.coordinates;
  const bv = parseFloat(s.properties.bv);
  buf[i * 4 + 0] = raDeg(lon) * DEG;
  buf[i * 4 + 1] = dec * DEG;
  buf[i * 4 + 2] = s.properties.mag;
  buf[i * 4 + 3] = Number.isFinite(bv) ? bv : 0.6;

  const nm = names[String(s.id)];
  if (nm) {
    const desig = nm.bayer || nm.flam;
    const meta: (typeof starMeta)[number] = { hip: s.id };
    if (nm.name) meta.n = nm.name;
    if (desig) meta.d = desig;
    if (nm.c) meta.c = nm.c;
    if (meta.n || meta.d) starMeta[i] = meta;
  }
});

const lineById = new Map(lines.map((l) => [l.id, l]));
const constellations = consts.map((c) => ({
  id: c.id,
  name: c.properties.name,
  gen: c.properties.gen,
  rank: Number(c.properties.rank),
  label: [round(raDeg(c.geometry.coordinates[0]), 2), round(c.geometry.coordinates[1], 2)],
  // Each polyline flattened to [ra, dec, ra, dec, ...] in degrees.
  lines: (lineById.get(c.id)?.geometry.coordinates ?? []).map((pl) =>
    pl.flatMap(([lon, dec]) => [round(raDeg(lon)), round(dec)]),
  ),
}));

// ---- Constellation artwork (Stellarium western sky culture, illustrations by Johan Meuris)
const stel = JSON.parse(readFileSync(join(root, 'data/source/stellarium-western/index.json'), 'utf8')) as {
  constellations: { iau: string; image?: { file: string; size: [number, number]; anchors: { hip: number; pos: [number, number] }[] } }[];
};
const extra: Record<string, { ra: number; dec: number }> = JSON.parse(
  readFileSync(join(root, 'data/source/stellarium-western/extra-anchor-stars.json'), 'utf8'),
);
const hipPos = new Map<number, [number, number]>();
for (const s of stars) hipPos.set(s.id, [raDeg(s.geometry.coordinates[0]), s.geometry.coordinates[1]]);
for (const [hip, p] of Object.entries(extra)) if (hip !== '_comment') hipPos.set(Number(hip), [p.ra, p.dec]);

const art = stel.constellations
  .filter((c) => c.image)
  .map((c) => {
    const img = c.image!;
    return {
      id: c.iau,
      file: img.file.replace(/^illustrations\//, ''),
      size: img.size,
      anchors: img.anchors.map((a) => {
        const p = hipPos.get(a.hip);
        if (!p) throw new Error(`Artwork anchor HIP ${a.hip} (${c.iau}) not found`);
        return { x: a.pos[0], y: a.pos[1], ra: round(p[0], 4), dec: round(p[1], 4) };
      }),
    };
  });

const out = join(root, 'public/data');
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'stars.bin'), Buffer.from(buf.buffer));
writeFileSync(join(out, 'catalog.json'), JSON.stringify({ count: stars.length, stars: starMeta, constellations }));
writeFileSync(join(out, 'art.json'), JSON.stringify(art));

console.log(
  `stars: ${stars.length} (${(buf.byteLength / 1024).toFixed(0)} KB), named/designated: ${Object.keys(starMeta).length}, constellations: ${constellations.length}, artwork: ${art.length}`,
);
