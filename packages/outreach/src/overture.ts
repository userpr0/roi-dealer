import { decompress } from 'fzstd';
import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects, rowIndex } from 'hyparquet';
import type { BoundingBox } from '@roi-dealer/domain';
import { OutreachError } from './errors.js';

/*
 * Overture Maps Places (phase 44, ADR-0028): the open base of businesses — CDLA Permissive 2.0 and
 * Apache 2.0 records. The release files are public GeoParquet on S3. The reader takes the latest
 * release, keeps only the row groups whose bounding boxes touch our areas (statistics, so most of
 * the ~12 GB is never fetched) and only the categories of our niches.
 */

export const OVERTURE_BUCKET = 'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/';

/** The licences a record may carry for us to use it (ADR-0028). */
export const OVERTURE_LICENCES: ReadonlySet<string> = new Set([
  'CDLA-Permissive-2.0',
  'Apache-2.0',
  'CC0-1.0',
]);

/** At most this long per request to the bucket. */
export const OVERTURE_REQUEST_TIMEOUT_MS = 60_000;
/** The footer is read as its 8-byte tail, then exactly the metadata (~3 MB in a release file). */
const FOOTER_PROBE_BYTES = 8;

export interface OvertureFile {
  readonly url: string;
  readonly size: number;
}

export interface OverturePlace {
  /** The Overture id of the place. */
  readonly id: string;
  readonly name?: string | undefined;
  readonly category?: string | undefined;
  readonly websites: readonly string[];
  readonly emails: readonly string[];
  readonly phones: readonly string[];
  /** Street, city, state and ZIP joined, as the record has them. */
  readonly address?: string | undefined;
  readonly confidence?: number | undefined;
  readonly licences: readonly string[];
  readonly operatingStatus?: string | undefined;
  readonly longitude: number;
  readonly latitude: number;
}

type Fetch = typeof fetch;

export interface OvertureAccess {
  readonly fetch?: Fetch | undefined;
  /** Default: `OVERTURE_BUCKET`; tests pass a local fake. */
  readonly bucket?: string | undefined;
  /** Stops the requests when the worker stops. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * Every request with a time limit and the worker's stop signal. A byte-range request must get a
 * range back: a whole release file (~800 MB) would not fit in memory.
 */
function guardedFetch(access: OvertureAccess): Fetch {
  const fetchImpl = access.fetch ?? fetch;
  return async (input, init) => {
    const timeout = AbortSignal.timeout(OVERTURE_REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetchImpl(input, {
        ...init,
        signal: access.signal === undefined ? timeout : AbortSignal.any([access.signal, timeout]),
      });
    } catch (error) {
      throw new OutreachError('fetch_failed', 'Overture is not reachable', {
        cause: error instanceof Error ? error.name : 'unknown',
      });
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new OutreachError('fetch_failed', 'Overture answered with an error', {
        status: response.status,
      });
    }
    if (response.status !== 206 && new Headers(init?.headers).has('range')) {
      await response.body?.cancel();
      throw new OutreachError('bad_response', 'Overture answered without a byte range', {
        status: response.status,
      });
    }
    return response;
  };
}

/** Everything but `sources`: that nested column is the heaviest to assemble, so it is read alone. */
const PLACE_COLUMNS = [
  'id',
  'names',
  'taxonomy',
  'addresses',
  'websites',
  'emails',
  'phones',
  'confidence',
  'operating_status',
  'bbox',
];

const COMPRESSORS = {
  ZSTD: (input: Uint8Array, outputLength: number): Uint8Array =>
    decompress(input, new Uint8Array(outputLength)),
};

/** The latest release and its places files, from the public bucket listing. */
export async function latestPlacesFiles(
  access: OvertureAccess = {},
): Promise<{ readonly release: string; readonly files: readonly OvertureFile[] }> {
  const fetchImpl = guardedFetch(access);
  const bucket = access.bucket ?? OVERTURE_BUCKET;
  const releases = await fetchImpl(`${bucket}?list-type=2&prefix=release/&delimiter=/`);
  const prefixes = [...(await releases.text()).matchAll(/<Prefix>(release\/[^<]+\/)<\/Prefix>/g)]
    .map((match) => match[1] ?? '')
    .filter((prefix) => /^release\/\d{4}-\d{2}-\d{2}\.\d+\/$/.test(prefix))
    .sort();
  const release = prefixes.at(-1);
  if (release === undefined) {
    throw new OutreachError('bad_response', 'The Overture listing has no release');
  }
  const listing = await fetchImpl(
    `${bucket}?list-type=2&prefix=${encodeURIComponent(`${release}theme=places/type=place/`)}`,
  );
  const files: OvertureFile[] = [];
  for (const match of (await listing.text()).matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const body = match[1] ?? '';
    const key = /<Key>([^<]+)<\/Key>/.exec(body)?.[1];
    const size = Number(/<Size>(\d+)<\/Size>/.exec(body)?.[1]);
    if (key !== undefined && key.endsWith('.parquet') && Number.isFinite(size) && size > 0) {
      files.push({ url: `${bucket}${key}`, size });
    }
  }
  if (files.length === 0) {
    throw new OutreachError('bad_response', 'The Overture release has no places files');
  }
  return { release: release.replace(/^release\/|\/$/g, ''), files };
}

function boxFilter(box: BoundingBox): Record<string, unknown> {
  return {
    $and: [
      { 'bbox.xmin': { $gte: box.xmin } },
      { 'bbox.xmax': { $lte: box.xmax } },
      { 'bbox.ymin': { $gte: box.ymin } },
      { 'bbox.ymax': { $lte: box.ymax } },
    ],
  };
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function licencesOf(sources: unknown): string[] {
  return (Array.isArray(sources) ? (sources as unknown[]) : [])
    .map((source) => text((source as Record<string, unknown> | undefined)?.['license']))
    .filter((licence): licence is string => licence !== undefined);
}

function toPlace(
  row: Record<string, unknown>,
  licences: readonly string[],
): OverturePlace | undefined {
  const id = text(row['id']);
  const bbox = row['bbox'] as Record<string, unknown> | undefined;
  const longitude = Number(bbox?.['xmin']);
  const latitude = Number(bbox?.['ymin']);
  if (id === undefined || !Number.isFinite(longitude) || !Number.isFinite(latitude)) {
    return undefined;
  }
  const names = row['names'] as Record<string, unknown> | undefined;
  const taxonomy = row['taxonomy'] as Record<string, unknown> | undefined;
  const addresses = Array.isArray(row['addresses']) ? (row['addresses'] as unknown[]) : [];
  const first = addresses[0] as Record<string, unknown> | undefined;
  const address = [first?.['freeform'], first?.['locality'], first?.['region'], first?.['postcode']]
    .map(text)
    .filter((part): part is string => part !== undefined)
    .join(', ');
  const confidence = Number(row['confidence']);
  return {
    id,
    name: text(names?.['primary']),
    category: text(taxonomy?.['primary']),
    websites: strings(row['websites']),
    emails: strings(row['emails']),
    phones: strings(row['phones']),
    address: address === '' ? undefined : address,
    confidence: Number.isFinite(confidence) ? confidence : undefined,
    licences,
    operatingStatus: text(row['operating_status']),
    longitude,
    latitude,
  };
}

export interface ReadPlacesOptions extends OvertureAccess {
  readonly files: readonly OvertureFile[];
  /** Places must lie inside one of these boxes. */
  readonly boxes: readonly BoundingBox[];
  /** `taxonomy.primary` values to keep. */
  readonly categories: readonly string[];
}

interface GroupStatistics {
  readonly columns: readonly {
    readonly meta_data?: {
      readonly path_in_schema: readonly string[];
      readonly statistics?: { readonly min_value?: unknown; readonly max_value?: unknown };
    };
  }[];
}

/** Whether a row group may hold a place inside one of the boxes (unknown statistics: yes). */
export function groupTouches(group: GroupStatistics, boxes: readonly BoundingBox[]): boolean {
  const stat = (path: string, side: 'min_value' | 'max_value'): number | undefined => {
    const column = group.columns.find((item) => item.meta_data?.path_in_schema.join('.') === path);
    const value = Number(column?.meta_data?.statistics?.[side]);
    return Number.isFinite(value) ? value : undefined;
  };
  const xminMax = stat('bbox.xmin', 'max_value');
  const xmaxMin = stat('bbox.xmax', 'min_value');
  const yminMax = stat('bbox.ymin', 'max_value');
  const ymaxMin = stat('bbox.ymax', 'min_value');
  return boxes.some(
    (box) =>
      !(
        (xminMax !== undefined && xminMax < box.xmin) ||
        (xmaxMin !== undefined && xmaxMin > box.xmax) ||
        (yminMax !== undefined && yminMax < box.ymin) ||
        (ymaxMin !== undefined && ymaxMin > box.ymax)
      ),
  );
}

/** What a read went through, for the log. */
export interface ReadPlacesStats {
  readonly files: number;
  readonly groups: number;
  /** Groups whose bounding boxes touch an area: only these are downloaded. */
  readonly groupsRead: number;
  readonly places: number;
}

/**
 * The places of our niches inside our areas, one row group at a time: groups outside the boxes
 * are skipped by their statistics, so only the touched parts of a file are downloaded. A group is
 * read in two passes — the place fields, then the licences — so that the two heavy parts are never
 * in memory together (a run stays under 256 MB of heap).
 */
export async function* readPlaces(
  options: ReadPlacesOptions,
): AsyncGenerator<OverturePlace, ReadPlacesStats> {
  let groups = 0;
  let groupsRead = 0;
  let places = 0;
  const stats = (): ReadPlacesStats => ({
    files: options.files.length,
    groups,
    groupsRead,
    places,
  });
  if (options.boxes.length === 0 || options.categories.length === 0) return stats();
  const filter = {
    $and: [
      { $or: options.boxes.map(boxFilter) },
      { 'taxonomy.primary': { $in: [...options.categories] } },
    ],
  };
  const fetchImpl = guardedFetch(options);
  for (const source of options.files) {
    const file = await asyncBufferFromUrl({
      url: source.url,
      byteLength: source.size,
      fetch: fetchImpl,
    });
    const metadata = await parquetMetadataAsync(file, { initialFetchSize: FOOTER_PROBE_BYTES });
    let rowStart = 0;
    for (const group of metadata.row_groups) {
      const rowEnd = rowStart + Number(group.num_rows);
      const range = { rowStart, rowEnd };
      rowStart = rowEnd;
      groups += 1;
      if (!groupTouches(group, options.boxes)) continue;
      groupsRead += 1;
      const read = (columns: string[]) =>
        parquetReadObjects({
          file,
          metadata,
          columns,
          ...range,
          filter: filter as never,
          includeRowIndex: true,
          compressors: COMPRESSORS,
        });
      const rows = await read(PLACE_COLUMNS);
      if (rows.length === 0) continue;
      const licences = new Map<number | undefined, string[]>();
      for (const row of await read(['sources']))
        licences.set(row[rowIndex], licencesOf(row['sources']));
      for (const row of rows) {
        const place = toPlace(row, licences.get(row[rowIndex]) ?? []);
        if (place === undefined) continue;
        places += 1;
        yield place;
      }
    }
  }
  return stats();
}
