import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';

/** One answer of a fake site. */
export interface FakeRoute {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  /** Wait this long before answering. */
  readonly delayMs?: number;
  /** Send the body gzip-compressed. */
  readonly gzip?: boolean;
}

export interface FakeSiteRequest {
  readonly path: string;
  readonly userAgent?: string | undefined;
}

export interface FakeSite {
  /** `http://127.0.0.1:<port>/` */
  readonly url: string;
  readonly requests: readonly FakeSiteRequest[];
  setRoutes(routes: Readonly<Record<string, FakeRoute>>): void;
  close(): Promise<void>;
}

/** A local web site with fixed answers per path; an unknown path answers 404. */
export async function startFakeSite(
  routes: Readonly<Record<string, FakeRoute>> = {},
): Promise<FakeSite> {
  const requests: FakeSiteRequest[] = [];
  let current = routes;
  const timers = new Set<NodeJS.Timeout>();

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    const path = req.url ?? '/';
    requests.push({ path, userAgent: req.headers['user-agent'] });
    const route = current[path];
    const answer = (): void => {
      if (route === undefined) {
        res.writeHead(404, { 'content-type': 'text/html' });
        res.end('<html><body>Not found</body></html>');
        return;
      }
      const body = route.body ?? '';
      const bytes = route.gzip === true ? gzipSync(body) : Buffer.from(body);
      res.writeHead(route.status ?? 200, {
        'content-type': 'text/html; charset=utf-8',
        ...(route.gzip === true ? { 'content-encoding': 'gzip' } : {}),
        ...route.headers,
      });
      res.end(bytes);
    };
    if (route?.delayMs === undefined) {
      answer();
      return;
    }
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!res.destroyed) answer();
    }, route.delayMs);
    timers.add(timer);
  };

  const server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}/`,
    requests,
    setRoutes(next) {
      current = next;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const timer of timers) clearTimeout(timer);
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

/** A small business home page with the parts the robot looks at. */
export function homePage(options: {
  readonly viewport?: boolean;
  readonly lang?: boolean;
  readonly contactHref?: string;
  readonly extra?: string;
}): string {
  return [
    '<!doctype html>',
    options.lang === false ? '<html>' : '<html lang="en">',
    '<head>',
    '<title>Fixture Roofing</title>',
    '<meta name="description" content="Roof repair in Tampa">',
    options.viewport === false
      ? ''
      : '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '</head>',
    '<body>',
    '<h1>Fixture Roofing</h1>',
    '<img src="/roof.jpg">',
    '<p>Call us: (813) 555-0101</p>',
    options.contactHref === undefined ? '' : `<a href="${options.contactHref}">Contact us</a>`,
    options.extra ?? '',
    '<footer>© 2019 Fixture Roofing</footer>',
    '</body>',
    '</html>',
  ].join('\n');
}
