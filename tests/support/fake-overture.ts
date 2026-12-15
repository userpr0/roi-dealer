import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** The synthetic places file: three row groups — Tampa, Kansas and Charlotte. */
export const FIXTURE_PLACES = readFileSync(
  new URL('../fixtures/overture/places.zstd.parquet', import.meta.url),
);

export const FAKE_RELEASE = '2026-11-18.0';

export interface FakeOvertureRequest {
  readonly path: string;
  /** The `Range` header, when there was one. */
  readonly range?: string | undefined;
}

export interface FakeOverture {
  /** Pass as the bucket: the base URL with a trailing slash. */
  readonly bucket: string;
  /** Every request, in order. */
  readonly requests: readonly FakeOvertureRequest[];
  /** The key of the places file of the latest release. */
  readonly placesKey: string;
  /** Answer byte ranges with the whole file and status 200, like a server without ranges. */
  ignoreRanges(on: boolean): void;
  /** The next responses fail with this status; `undefined` restores normal answers. */
  failWith(status: number | undefined): void;
  close(): Promise<void>;
}

function xml(res: ServerResponse, body: string): void {
  res.writeHead(200, { 'content-type': 'application/xml' });
  res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<ListBucketResult>${body}</ListBucketResult>`);
}

/**
 * A minimal public S3 bucket shaped like Overture's: `ListObjectsV2` listings of the releases and
 * of the places files, and byte-range reads of the files.
 */
export async function startFakeOverture(
  files: Readonly<Record<string, Buffer>> = { 'part-00000.zstd.parquet': FIXTURE_PLACES },
): Promise<FakeOverture> {
  const requests: FakeOvertureRequest[] = [];
  const placesPrefix = `release/${FAKE_RELEASE}/theme=places/type=place/`;
  let wholeFiles = false;
  let failure: number | undefined;

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    const url = new URL(req.url ?? '/', 'http://fake');
    const range = req.headers.range;
    requests.push({ path: `${url.pathname}${url.search}`, range });
    if (failure !== undefined) {
      res.writeHead(failure);
      res.end();
      return;
    }
    if (url.pathname === '/' && url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') ?? '';
      if (prefix === 'release/' && url.searchParams.get('delimiter') === '/') {
        xml(
          res,
          `<Prefix>release/</Prefix><Delimiter>/</Delimiter>` +
            ['release/2026-10-22.0/', `release/${FAKE_RELEASE}/`, 'release/latest/']
              .map((item) => `<CommonPrefixes><Prefix>${item}</Prefix></CommonPrefixes>`)
              .join(''),
        );
        return;
      }
      if (prefix === placesPrefix) {
        const contents = Object.entries(files).map(
          ([name, body]) =>
            `<Contents><Key>${placesPrefix}${name}</Key><Size>${String(body.length)}</Size></Contents>`,
        );
        contents.push(`<Contents><Key>${placesPrefix}_SUCCESS</Key><Size>0</Size></Contents>`);
        xml(res, `<Prefix>${placesPrefix}</Prefix>${contents.join('')}`);
        return;
      }
      xml(res, `<Prefix>${prefix}</Prefix>`);
      return;
    }
    const name = url.pathname.startsWith(`/${placesPrefix}`)
      ? url.pathname.slice(placesPrefix.length + 1)
      : undefined;
    const body = name === undefined ? undefined : files[name];
    if (body === undefined) {
      res.writeHead(404);
      res.end();
      return;
    }
    const match = /^bytes=(\d+)-(\d*)$/.exec(range ?? '');
    if (wholeFiles || match === null) {
      res.writeHead(200, { 'content-length': String(body.length) });
      res.end(body);
      return;
    }
    const start = Number(match[1]);
    const end = match[2] === '' ? body.length - 1 : Math.min(Number(match[2]), body.length - 1);
    res.writeHead(206, {
      'content-length': String(end - start + 1),
      'content-range': `bytes ${String(start)}-${String(end)}/${String(body.length)}`,
    });
    res.end(body.subarray(start, end + 1));
  };

  const server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    bucket: `http://127.0.0.1:${String(port)}/`,
    requests,
    placesKey: `${placesPrefix}part-00000.zstd.parquet`,
    ignoreRanges(on) {
      wholeFiles = on;
    },
    failWith(status) {
      failure = status;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
