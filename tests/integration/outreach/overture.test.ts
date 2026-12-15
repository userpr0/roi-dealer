import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { outreachArea, type BoundingBox } from '@roi-dealer/domain';
import {
  groupTouches,
  latestPlacesFiles,
  OutreachError,
  readPlaces,
  type OverturePlace,
  type ReadPlacesStats,
} from '@roi-dealer/outreach';
import {
  FAKE_RELEASE,
  FIXTURE_PLACES,
  startFakeOverture,
  type FakeOverture,
} from '../../support/fake-overture.js';

const SPANS = (
  JSON.parse(
    readFileSync(new URL('../../fixtures/overture/places.groups.json', import.meta.url), 'utf8'),
  ) as { groups: { rows: number; start: number; end: number }[] }
).groups;

function areaBox(key: string): BoundingBox {
  const area = outreachArea(key);
  if (area === undefined) throw new Error(`no area ${key}`);
  return area.bbox;
}

const TAMPA = areaBox('tampa-fl');
const CHARLOTTE = areaBox('charlotte-nc');
const CATEGORIES = ['home_cleaning', 'roofing', 'hvac_service'];

async function readAll(
  fake: FakeOverture,
  boxes = [TAMPA, CHARLOTTE],
): Promise<{ places: OverturePlace[]; stats: ReadPlacesStats }> {
  const { files } = await latestPlacesFiles({ bucket: fake.bucket });
  const reader = readPlaces({ files, boxes, categories: CATEGORIES, bucket: fake.bucket });
  const places: OverturePlace[] = [];
  for (;;) {
    const next = await reader.next();
    if (next.done === true) return { places, stats: next.value };
    places.push(next.value);
  }
}

function ranges(fake: FakeOverture): [number, number][] {
  return fake.requests.flatMap((request) => {
    const match = /^bytes=(\d+)-(\d+)$/.exec(request.range ?? '');
    return match === null ? [] : [[Number(match[1]), Number(match[2]) + 1] as [number, number]];
  });
}

describe('Overture places reader (phase 44)', () => {
  let fake: FakeOverture;
  beforeEach(async () => {
    fake = await startFakeOverture();
  });
  afterEach(async () => {
    await fake.close();
  });

  it('finds the latest dated release and its parquet files', async () => {
    const { release, files } = await latestPlacesFiles({ bucket: fake.bucket });
    expect(release).toBe(FAKE_RELEASE);
    expect(files).toEqual([
      { url: `${fake.bucket}${fake.placesKey}`, size: FIXTURE_PLACES.length },
    ]);
  });

  it('keeps the places of our niches inside our areas, with their open-data fields', async () => {
    const { places, stats } = await readAll(fake);
    expect(places.map((place) => place.id).sort()).toEqual([
      'fx-clean-1',
      'fx-hvac-1',
      'fx-hvac-odbl',
      'fx-roof-1',
      'fx-roof-2',
      'fx-roof-closed',
    ]);
    expect(stats).toEqual({ files: 1, groups: 3, groupsRead: 2, places: 6 });

    const roof = places.find((place) => place.id === 'fx-roof-1');
    expect(roof).toMatchObject({
      name: 'Fixture Roofing One',
      category: 'roofing',
      websites: ['https://roof-one.example'],
      emails: ['info@roof-one.example'],
      phones: ['+1 813-555-0101'],
      address: '1 Example St, Tampa, FL, 33601',
      licences: ['CDLA-Permissive-2.0'],
      operatingStatus: 'open',
    });
    expect(roof?.confidence).toBeCloseTo(0.9);
    expect(roof?.longitude).toBeCloseTo(-82.5);
    expect(roof?.latitude).toBeCloseTo(27.95);

    const cleaning = places.find((place) => place.id === 'fx-clean-1');
    expect(cleaning).toMatchObject({
      websites: [],
      emails: [],
      phones: ['(813) 555-0102'],
      licences: ['Apache-2.0', 'CDLA-Permissive-2.0'],
      address: undefined,
      operatingStatus: undefined,
    });
    // The reader reports licences and closures as they are; the collector decides.
    expect(places.find((place) => place.id === 'fx-hvac-odbl')?.licences).toEqual(['ODbL-1.0']);
    expect(places.find((place) => place.id === 'fx-roof-closed')?.operatingStatus).toBe(
      'permanently_closed',
    );
  });

  it('downloads only the touched row groups and the footer', async () => {
    await readAll(fake);
    const [tampa, far, charlotte] = SPANS;
    if (tampa === undefined || far === undefined || charlotte === undefined) throw new Error();
    expect(far.rows).toBe(2);
    const read = ranges(fake);
    expect(read.length).toBeGreaterThan(0);
    const inside = (start: number, end: number, span: { start: number; end: number }) =>
      start >= span.start && end <= span.end;
    for (const [start, end] of read) {
      const footer = start >= charlotte.end;
      expect(inside(start, end, tampa) || inside(start, end, charlotte) || footer).toBe(true);
    }
    expect(read.some(([start, end]) => inside(start, end, tampa))).toBe(true);
    expect(read.some(([start, end]) => inside(start, end, charlotte))).toBe(true);
  });

  it('reads nothing of a file whose groups are all outside the areas', async () => {
    const { places, stats } = await readAll(fake, [areaBox('columbus-oh')]);
    expect(places).toEqual([]);
    expect(stats).toEqual({ files: 1, groups: 3, groupsRead: 0, places: 0 });
    for (const [start] of ranges(fake)) expect(start).toBeGreaterThanOrEqual(SPANS[2]?.end ?? 0);
  });

  it('refuses a whole file instead of a byte range', async () => {
    fake.ignoreRanges(true);
    await expect(readAll(fake)).rejects.toMatchObject({ code: 'bad_response' });
  });

  it('reports a failing bucket with its status only', async () => {
    fake.failWith(503);
    const error = await latestPlacesFiles({ bucket: fake.bucket }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(OutreachError);
    expect(error).toMatchObject({ code: 'fetch_failed', details: { status: 503 } });
  });

  it('stops when the worker stops', async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(
      latestPlacesFiles({ bucket: fake.bucket, signal: stop.signal }),
    ).rejects.toMatchObject({ code: 'fetch_failed', details: { cause: 'AbortError' } });
  });
});

describe('groupTouches', () => {
  const group = (xmin: [number, number], ymin: [number, number]) => {
    const ranges: [string, [number, number]][] = [
      ['bbox.xmin', xmin],
      ['bbox.xmax', xmin],
      ['bbox.ymin', ymin],
      ['bbox.ymax', ymin],
    ];
    return {
      columns: ranges.map(([path, [min, max]]) => ({
        meta_data: {
          path_in_schema: path.split('.'),
          statistics: { min_value: min, max_value: max },
        },
      })),
    };
  };
  const box = { xmin: -83, xmax: -82, ymin: 27, ymax: 28 };

  it('keeps groups that overlap a box', () => {
    expect(groupTouches(group([-82.5, -82.4], [27.5, 27.6]), [box])).toBe(true);
    expect(groupTouches(group([-90, -82.9], [20, 27.1]), [box])).toBe(true);
  });

  it('skips groups beyond any side of every box', () => {
    expect(groupTouches(group([-90, -83.1], [27.5, 27.6]), [box])).toBe(false);
    expect(groupTouches(group([-81.9, -80], [27.5, 27.6]), [box])).toBe(false);
    expect(groupTouches(group([-82.5, -82.4], [20, 26.9]), [box])).toBe(false);
    expect(groupTouches(group([-82.5, -82.4], [28.1, 30]), [box])).toBe(false);
  });

  it('keeps a group without statistics', () => {
    expect(groupTouches({ columns: [] }, [box])).toBe(true);
  });
});
