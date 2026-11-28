// Downloads the Nutrition5k metadata and a stratified random sample of dishes.
//
//   npx tsx eval/meal/download.ts                 # plan only: prints what would be fetched and its size
//   npx tsx eval/meal/download.ts --yes           # fetch it into eval/data/nutrition5k/ (git-ignored)
//   flags: --n 100  --seed 20261128  --min-kcal 50  --max-mb 300
//
// Nutrition5k (Thames et al., CVPR 2021) is published by Google Research under
// the Creative Commons Attribution 4.0 license. Layout verified against the
// official repository (github.com/google-research-datasets/Nutrition5k) and
// the public bucket on 2026-11-28:
//
//   gs://nutrition5k_dataset/nutrition5k_dataset/
//     metadata/dish_metadata_cafe1.csv, dish_metadata_cafe2.csv
//         one row per dish: dish_id, total_calories, total_mass, total_fat,
//         total_carb, total_protein, then seven fields per ingredient
//         (id, name, grams, calories, fat, carb, protein). No header row.
//         Calories are kcal; mass and macronutrients are grams.
//     imagery/realsense_overhead/dish_<id>/rgb.png      (about 0.4 MB each)
//         plus depth_color.png and depth_raw.png, which are not used here.
//
// The whole archive is 181 GB. This script reads the two metadata files
// (2.3 MB) and one overhead RGB image per sampled dish.
//
// Sampling: dishes that have an overhead image, at least --min-kcal calories
// and internally consistent labels are split into five calorie strata, and
// n / 5 dishes are drawn from each with the seed. The sample therefore covers
// the calorie range evenly; it does not mirror the dataset, which is mostly
// small dishes.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pool } from '../lib/anthropic.ts';
import { pngSize } from '../lib/models.ts';
import { DATA_DIR, DEFAULT_SEED, EVAL_DIR, ensureDir, mdTable, rel, rng, sample, sha256, subSeed, writeJson } from '../lib/util.ts';

const BUCKET = 'nutrition5k_dataset';
const PREFIX = 'nutrition5k_dataset';
const PUBLIC = `https://storage.googleapis.com/${BUCKET}/${PREFIX}`;
const LIST = `https://storage.googleapis.com/storage/v1/b/${BUCKET}/o`;
const METADATA_FILES = ['dish_metadata_cafe1.csv', 'dish_metadata_cafe2.csv'];

export const N5K_DIR = path.join(DATA_DIR, 'nutrition5k');
export const SAMPLE_FILE = path.join(N5K_DIR, 'sample.json');
/** Committed: the dish ids and image hashes of the sample used for reported results. */
export const LOCK_FILE = path.join(EVAL_DIR, 'meal', 'sample.lock.json');

/** Calorie strata, in kcal: [lower bound, upper bound). Fixed before any model output was seen. */
export const STRATA: Array<{ id: string; min: number; max: number }> = [
  { id: '50-149', min: 50, max: 150 },
  { id: '150-299', min: 150, max: 300 },
  { id: '300-449', min: 300, max: 450 },
  { id: '450-649', min: 450, max: 650 },
  { id: '650+', min: 650, max: Infinity },
];

export interface Dish {
  dish_id: string;
  calories: number;
  mass_g: number;
  fat_g: number;
  carb_g: number;
  protein_g: number;
  ingredients: string[];
}

export interface SampledDish extends Dish {
  stratum: string;
  file: string;
  bytes: number;
  sha256?: string;
  width?: number;
  height?: number;
}

/** Parse the metadata CSV. Rows have a fixed head and a variable number of ingredient groups. */
export function parseMetadata(csv: string): Dish[] {
  const dishes: Dish[] = [];
  for (const line of csv.split(/\r?\n/)) {
    const cells = line.split(',');
    if (cells.length < 6 || !cells[0].startsWith('dish_')) continue;
    const [dish_id, calories, mass, fat, carb, protein] = cells;
    const ingredients: string[] = [];
    for (let i = 6; i + 1 < cells.length; i += 1) if (/^ingr_\d+$/.test(cells[i])) ingredients.push(cells[i + 1]);
    dishes.push({
      dish_id,
      calories: Number(calories),
      mass_g: Number(mass),
      fat_g: Number(fat),
      carb_g: Number(carb),
      protein_g: Number(protein),
      ingredients,
    });
  }
  return dishes;
}

/** Energy from the macronutrients (Atwater factors 4, 4 and 9 kcal per gram). */
export const atwater = (d: Pick<Dish, 'fat_g' | 'carb_g' | 'protein_g'>) => 9 * d.fat_g + 4 * d.carb_g + 4 * d.protein_g;

/**
 * A dish is usable when its labels are finite and positive and its stated
 * calories are within 20 percent of the energy its macronutrients imply.
 * The second test removes rows with known labeling errors; alcohol and fiber
 * make small honest differences, which the tolerance allows.
 */
export function usable(d: Dish, minKcal: number): boolean {
  const values = [d.calories, d.mass_g, d.fat_g, d.carb_g, d.protein_g];
  if (!values.every((v) => Number.isFinite(v) && v >= 0)) return false;
  if (d.calories < minKcal || d.mass_g <= 0) return false;
  return Math.abs(atwater(d) - d.calories) <= 0.2 * d.calories;
}

export const stratumOf = (kcal: number) => STRATA.find((s) => kcal >= s.min && kcal < s.max)?.id ?? null;

/** The stratified draw. Deterministic for a given candidate set, n and seed. */
export function drawSample(candidates: Dish[], n: number, seed: number): Array<Dish & { stratum: string }> {
  const perStratum = Math.floor(n / STRATA.length);
  const picked: Array<Dish & { stratum: string }> = [];
  for (const stratum of STRATA) {
    const pool_ = candidates.filter((d) => stratumOf(d.calories) === stratum.id).sort((a, b) => a.dish_id.localeCompare(b.dish_id));
    picked.push(...sample(pool_, perStratum, rng(subSeed(seed, `stratum:${stratum.id}`))).map((d) => ({ ...d, stratum: stratum.id })));
  }
  return picked.sort((a, b) => a.dish_id.localeCompare(b.dish_id));
}

async function fetchOk(url: string, init?: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000) });
      if (response.ok) return response;
      if (attempt >= 4 || ![408, 429, 500, 502, 503, 504].includes(response.status)) throw new Error(`HTTP ${response.status} for ${url}`);
    } catch (e) {
      if (attempt >= 4) throw e;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
  }
}

/** Every dish that has an overhead RGB image, with the image size in bytes. */
async function listOverheadImages(): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  let pageToken = '';
  do {
    const query = new URLSearchParams({
      prefix: `${PREFIX}/imagery/realsense_overhead/`,
      matchGlob: '**/rgb.png',
      fields: 'items(name,size),nextPageToken',
      maxResults: '1000',
    });
    if (pageToken) query.set('pageToken', pageToken);
    const page = await (await fetchOk(`${LIST}?${query}`)).json() as { items?: Array<{ name: string; size: string }>; nextPageToken?: string };
    for (const item of page.items ?? []) {
      const match = item.name.match(/realsense_overhead\/(dish_\d+)\/rgb\.png$/);
      if (match) sizes.set(match[1], Number(item.size));
    }
    pageToken = page.nextPageToken ?? '';
  } while (pageToken);
  return sizes;
}

function flag(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const value = Number(process.argv[i + 1]);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`--${name} needs a positive number`);
  return value;
}

async function main() {
  const n = flag('n', 100);
  const seed = flag('seed', DEFAULT_SEED);
  const minKcal = flag('min-kcal', 50);
  const maxMb = flag('max-mb', 300);
  const yes = process.argv.includes('--yes');
  if (n % STRATA.length !== 0) throw new Error(`--n must be a multiple of ${STRATA.length} (one share per calorie stratum)`);

  ensureDir(path.join(N5K_DIR, 'metadata'));
  ensureDir(path.join(N5K_DIR, 'overhead'));

  // The metadata is needed to plan the sample at all, and is 2.3 MB.
  let metadataBytes = 0;
  const dishes: Dish[] = [];
  for (const file of METADATA_FILES) {
    const target = path.join(N5K_DIR, 'metadata', file);
    if (!existsSync(target)) {
      const body = Buffer.from(await (await fetchOk(`${PUBLIC}/metadata/${file}`)).arrayBuffer());
      writeFileSync(target, body);
    }
    const text = readFileSync(target, 'utf-8');
    metadataBytes += Buffer.byteLength(text);
    dishes.push(...parseMetadata(text));
  }

  const images = await listOverheadImages();
  const withImage = dishes.filter((d) => images.has(d.dish_id));
  const candidates = withImage.filter((d) => usable(d, minKcal));
  const picked = drawSample(candidates, n, seed);
  const short = STRATA.filter((s) => picked.filter((d) => d.stratum === s.id).length < n / STRATA.length);
  if (short.length) throw new Error(`not enough dishes in stratum ${short.map((s) => s.id).join(', ')} for n=${n}`);

  // The committed lock pins the sample used for reported results. The draw
  // depends on what the bucket holds, so if Google ever adds or removes a
  // dish, the same seed would give a different sample without anyone noticing.
  const lock = readLock();
  const lockApplies = lock !== null && lock.seed === seed && lock.n === n && lock.min_kcal === minKcal;
  if (lockApplies && !process.argv.includes('--relock')) {
    const drawn = picked.map((d) => d.dish_id).join(',');
    const locked = lock.dishes.map((d) => d.dish_id).join(',');
    if (drawn !== locked) {
      throw new Error(`the sample drawn today differs from ${rel(LOCK_FILE)}: the dataset or the sampling code has changed. Investigate before re-running; pass --relock only to replace the pinned sample on purpose.`);
    }
  }

  const imageBytes = picked.reduce((total, d) => total + (images.get(d.dish_id) ?? 0), 0);
  const totalMb = (imageBytes + metadataBytes) / 1024 / 1024;

  console.log(`Nutrition5k: ${dishes.length} dishes in the metadata, ${withImage.length} with an overhead image, ${candidates.length} usable (at least ${minKcal} kcal, labels consistent).`);
  console.log('');
  console.log(mdTable(
    ['Calorie stratum (kcal)', 'Usable dishes', 'Sampled'],
    STRATA.map((s) => [s.id, candidates.filter((d) => stratumOf(d.calories) === s.id).length, picked.filter((d) => d.stratum === s.id).length]),
  ));
  console.log('');
  console.log(`Sample: ${picked.length} dishes, seed ${seed}. Download size: ${(imageBytes / 1024 / 1024).toFixed(1)} MB of images plus ${(metadataBytes / 1024 / 1024).toFixed(1)} MB of metadata = ${totalMb.toFixed(1)} MB.`);

  if (totalMb > maxMb) {
    console.log(`That is over the ${maxMb} MB limit. Nothing was downloaded. Lower --n or raise --max-mb.`);
    process.exitCode = 2;
    return;
  }
  if (!yes) {
    console.log('Plan only. Re-run with --yes to download the images.');
    return;
  }

  const sampled: SampledDish[] = await pool(picked, 6, async (dish) => {
    const file = path.join(N5K_DIR, 'overhead', `${dish.dish_id}.png`);
    const expected = images.get(dish.dish_id) ?? 0;
    if (!existsSync(file) || readFileSync(file).length !== expected) {
      const body = Buffer.from(await (await fetchOk(`${PUBLIC}/imagery/realsense_overhead/${dish.dish_id}/rgb.png`)).arrayBuffer());
      if (body.length !== expected) throw new Error(`${dish.dish_id}: got ${body.length} bytes, the bucket lists ${expected}`);
      writeFileSync(file, body);
    }
    const bytes = new Uint8Array(readFileSync(file));
    const size = pngSize(bytes);
    return { ...dish, file: rel(file), bytes: bytes.length, sha256: sha256(bytes), width: size?.width, height: size?.height };
  });

  writeJson(SAMPLE_FILE, {
    dataset: 'Nutrition5k',
    citation: 'Thames, Karpur, Norris, Xia, Panait, Weyand, Sim. Nutrition5k: Towards Automatic Nutritional Understanding of Generic Food. CVPR 2021, pp. 8903-8911.',
    license: 'Creative Commons Attribution 4.0 International (CC BY 4.0)',
    source: `gs://${BUCKET}/${PREFIX}/ (https://github.com/google-research-datasets/Nutrition5k)`,
    image_kind: 'imagery/realsense_overhead/<dish_id>/rgb.png (overhead RGB)',
    retrieved_at: new Date().toISOString(),
    seed,
    n: sampled.length,
    min_kcal: minKcal,
    label_consistency_tolerance: 0.2,
    strata: STRATA.map((s) => ({ id: s.id, min: s.min, max: Number.isFinite(s.max) ? s.max : null })),
    population: { dishes_in_metadata: dishes.length, with_overhead_image: withImage.length, usable: candidates.length },
    total_bytes: sampled.reduce((total, d) => total + d.bytes, 0),
    dishes: sampled,
  });
  console.log(`Downloaded ${sampled.length} images to ${rel(path.join(N5K_DIR, 'overhead'))}/ and wrote ${rel(SAMPLE_FILE)}.`);

  if (lockApplies && !process.argv.includes('--relock')) {
    const changed = sampled.filter((d) => lock.dishes.find((l) => l.dish_id === d.dish_id)?.sha256 !== d.sha256);
    if (changed.length) throw new Error(`${changed.length} image(s) differ from ${rel(LOCK_FILE)}: ${changed.slice(0, 5).map((d) => d.dish_id).join(', ')}`);
    console.log(`The sample matches ${rel(LOCK_FILE)} (same ${sampled.length} dishes, same image hashes).`);
  } else if (lock === null || process.argv.includes('--relock') || (seed === DEFAULT_SEED && n === 100 && minKcal === 50)) {
    writeJson(LOCK_FILE, {
      note: 'The pinned Nutrition5k sample for reported results. Written by eval/meal/download.ts; do not edit by hand.',
      seed, n, min_kcal: minKcal,
      dishes: sampled.map((d) => ({ dish_id: d.dish_id, stratum: d.stratum, calories: d.calories, bytes: d.bytes, sha256: d.sha256 })),
    });
    console.log(`Wrote ${rel(LOCK_FILE)}. Commit it.`);
  } else {
    console.log(`This sample uses other settings than ${rel(LOCK_FILE)} (seed, n or min-kcal), so the lock was left as it is.`);
  }
}

interface Lock {
  seed: number;
  n: number;
  min_kcal: number;
  dishes: Array<{ dish_id: string; stratum: string; calories: number; bytes: number; sha256: string }>;
}

export function readLock(): Lock | null {
  return existsSync(LOCK_FILE) ? JSON.parse(readFileSync(LOCK_FILE, 'utf-8')) as Lock : null;
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('eval/meal/download.ts')) {
  main().catch((error) => {
    console.error(`error: ${(error as Error).message}`);
    process.exitCode = 1;
  });
}
