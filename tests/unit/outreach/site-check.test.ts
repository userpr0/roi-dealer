import { describe, expect, it } from 'vitest';
import {
  analyzePage,
  businessAddresses,
  normalizeEmail,
  siteFindings,
  siteText,
  type PageSignals,
} from '@roi-dealer/outreach';

const GOOD_PAGE = `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Sunny Cleaning</title><meta name="description" content="House cleaning in Tampa">
<script src="/js/jquery-3.7.1.min.js"></script></head><body>
<img src="logo.png" alt="Sunny Cleaning"><img src="spacer.gif" alt="">
<a href="tel:+18135550100">Call (813) 555-0100</a>
<a href="https://sunny.example/contact">Contact</a>
<a href="https://calendly.com/sunny">Book online</a>
<form><label for="e">Email</label><input id="e" type="email" name="email">
<label>Message <textarea name="message"></textarea></label><input type="submit" value="Send"></form>
<a href="mailto:Hello@SunnyClean.com?subject=Hi">Write to us</a>
<footer>© 2015–${new Date().getUTCFullYear()} Sunny Cleaning</footer>
</body></html>`;

const OLD_PAGE = `<html><head><title></title>
<script src="http://code.jquery.com/jquery-1.8.3.min.js"></script>
<meta name="generator" content="WordPress 4.9.8"></head><body>
<img src="a.jpg"><img src="b.jpg">
<p>Call us: 614-555-0199. Email: office@oldroof.com or bob [at] oldroof [dot] com</p>
<form><input type="text" name="name"><input type="text" name="phone"></form>
<!-- <a href="mailto:hidden@oldroof.com">old</a> -->
<p>Copyright 2016 Old Roof Co.</p></body></html>`;

describe('analyzePage', () => {
  it('reads the signals of a good page', () => {
    const page = analyzePage(GOOD_PAGE);
    expect(page.viewport).toBe(true);
    expect(page.lang).toBe(true);
    expect(page.images).toBe(2);
    expect(page.imagesWithoutAlt).toBe(0);
    expect(page.fields).toBe(2);
    expect(page.unlabeledFields).toBe(0);
    expect(page.contactForm).toBe(true);
    expect(page.telLinks).toBe(1);
    expect(page.phoneInText).toBe(true);
    expect(page.title).toBe(true);
    expect(page.description).toBe(true);
    expect(page.copyrightYear).toBe(new Date().getUTCFullYear());
    expect(page.oldTech).toBe(false);
    expect(page.booking).toBe(true);
    expect(page.contactLinks).toContain('https://sunny.example/contact');
    expect(page.emails).toEqual(['hello@sunnyclean.com']);
    expect(page.hiddenEmail).toBe(false);
    expect(page.noSolicitation).toBe(false);
  });

  it('reads the signals of an old page and ignores commented-out addresses', () => {
    const page = analyzePage(OLD_PAGE);
    expect(page.viewport).toBe(false);
    expect(page.lang).toBe(false);
    expect(page.imagesWithoutAlt).toBe(2);
    expect(page.unlabeledFields).toBe(2);
    expect(page.contactForm).toBe(true);
    expect(page.telLinks).toBe(0);
    expect(page.phoneInText).toBe(true);
    expect(page.title).toBe(false);
    expect(page.copyrightYear).toBe(2016);
    expect(page.oldTech).toBe(true);
    expect(page.booking).toBe(false);
    expect(page.emails).toEqual(['office@oldroof.com']);
    expect(page.hiddenEmail).toBe(true);
  });

  it('sees every common way to book online, so a letter never says there is none (D-100)', () => {
    const books = (html: string) => analyzePage(html).booking;
    for (const words of [
      'Book now',
      'Book Online →',
      'Booking',
      'Book your cleaning today!',
      'Schedule Service',
      'Schedule a free estimate',
      'Click here to schedule',
      'Online scheduling',
      'Request an appointment',
      'Get an instant quote',
    ]) {
      expect(books(`<a class="btn" href="/go">${words}</a>`), words).toBe(true);
      expect(books(`<button type="button"><span>${words}</span></button>`), words).toBe(true);
      expect(books(`<form><input type="submit" value="${words}"></form>`), words).toBe(true);
    }
    for (const words of [
      'Bookkeeping',
      'Schedule of fees',
      'Get a free estimate',
      'Request a quote',
      'Contact us',
      `Schedule ${'a long story about our work '.repeat(5)}`,
    ]) {
      expect(books(`<a href="/go">${words}</a><button>${words}</button>`), words).toBe(false);
    }
    for (const url of [
      'https://embed.scheduleengine.net/schedule-engine-v2.js',
      'https://online-booking.workiz.com/?ac=1',
      'https://www.thumbtack.com/fl/tampa/house-cleaning/sunny',
      'https://www.angi.com/companylist/us/fl/tampa/sunny.htm',
      'https://calendar.google.com/calendar/u/0/appointments/AcZssZ1',
      'https://cal.com/sunny/visit',
    ]) {
      expect(books(`<a href="${url}">Our page</a>`), url).toBe(true);
      expect(books(`<script src="${url}"></script>`), url).toBe(true);
    }
    for (const path of [
      '/book',
      '/book-online/',
      '/booking.html',
      'https://a.com/schedule-service',
    ]) {
      expect(books(`<a href="${path}">Start here</a>`), path).toBe(true);
    }
    for (const path of ['/bookkeeping', '/our-books', '/schedule-of-fees', '/x']) {
      expect(books(`<a href="${path}">Our page</a><script src="/app.js"></script>`), path).toBe(
        false,
      );
    }
  });

  it('reads the page the way a browser shows it', () => {
    const page = analyzePage(
      [
        '<title>Roof One</title>',
        // «>» inside a quoted value does not end the tag.
        '<a href="/contact" data-label="<b>Contact</b> > us">Write to us</a>',
        // A tracking pixel nobody sees is no image without a description.
        '<noscript><img src="https://pixel.example/p.gif"></noscript>',
        '<template><input name="hidden"></template>',
        '<script>document.write("<img src=1><a href=\'mailto:x@roof.example\'>x</a>")</script>',
        '<!--[if IE]><img src="old.gif"><![endif]--><!-->Shown<!-- hidden -->',
        '<img src="a.jpg" alt="New roof">',
      ].join('\n'),
    );
    expect(page.images).toBe(1);
    expect(page.imagesWithoutAlt).toBe(0);
    expect(page.fields).toBe(0);
    expect(page.emails).toEqual([]);
    expect(page.contactLinks).toEqual(['/contact']);
    expect(siteText('<p title="a > b">One</p><style>p{}</style ><!-- no --><p>Two<br>Three')).toBe(
      'One Two Three',
    );
  });

  it('notices a request not to send offers', () => {
    expect(analyzePage('<p>No solicitations, please.</p>').noSolicitation).toBe(true);
    expect(analyzePage('<p>We do not accept marketing offers.</p>').noSolicitation).toBe(true);
    expect(analyzePage('<p>Solicitation of donations welcome</p>').noSolicitation).toBe(false);
  });
});

describe('odd and hostile pages (ADR-0028: the robot reads anyone’s text)', () => {
  it('reads wrong entities, percent signs and unclosed tags without failing', () => {
    const page = analyzePage(
      [
        '<p>&#99999999999; &#xFFFFFFFF; &#0; &#55357; Caf&#233; &#x2014; open</p>',
        '<a href="mailto:100%@roof.example">Write</a>',
        '<a href="mailto:Office%40Roof.example?subject=100%">Write</a>',
        '<a href="mailto:%zz">Write</a>',
        `<a href="mailto:${'x'.repeat(300)}@roof.example">Write</a>`,
        '<form><label>Name <input name="name"></label><input name="phone"></form>',
        '<label>Not closed <input name="city">',
        '<title>Roof One</title><script>var a = 1;',
        '<!-- not closed',
      ].join('\n'),
    );
    expect(page.emails).toEqual(['100%@roof.example', 'office@roof.example']);
    expect(page.title).toBe(true);
    expect(page.fields).toBe(3);
    expect(page.unlabeledFields).toBe(2);
    expect(page.contactForm).toBe(true);
    expect(siteText('<p>&#99999999999;Caf&#233;&#55357; open</p>')).toBe('Café open');
    expect(normalizeEmail(`${'x'.repeat(250)}@roof.example`)).toBeUndefined();
  });

  it('reads a hostile page in linear time', () => {
    const size = 300_000;
    const fill = (piece: string) => piece.repeat(Math.ceil(size / piece.length));
    // With patterns that scan to the end from every tag each of these took minutes.
    for (const html of [
      fill('<a>'),
      fill('<a href="/contact">contact'),
      fill('<button>'),
      fill('<label>'),
      fill('<label></label><input>'),
      fill('<form>'),
      fill('<title>'),
      fill('<script>'),
      fill('<!--'),
      fill('<'),
      fill('</a '),
      fill('a'),
      fill('a.'),
      fill('a@'),
      fill('a at '),
      fill('&#'),
      fill('<!'),
      fill('<a href="'),
      fill("<a x='1' y="),
      fill('<p a="b">'),
      fill(' '),
      `<a>${fill('.')}a</a>`,
    ]) {
      const started = performance.now();
      analyzePage(html);
      siteText(html);
      expect(performance.now() - started, html.slice(0, 20)).toBeLessThan(5_000);
    }
  });
});

describe('siteFindings', () => {
  const year = 2027;
  const good = analyzePage(GOOD_PAGE);
  const old = analyzePage(OLD_PAGE);

  it('reports a missing site and an unreachable one', () => {
    expect(siteFindings({ hasSite: false, reachable: false, https: false, year })).toEqual([
      { code: 'no_site' },
    ]);
    expect(siteFindings({ hasSite: true, reachable: false, https: true, year })).toEqual([
      { code: 'unreachable' },
    ]);
  });

  it('finds nothing to fix on a good, fast https page', () => {
    const now: PageSignals = { ...good, copyrightYear: year };
    expect(
      siteFindings({
        hasSite: true,
        reachable: true,
        https: true,
        firstResponseMs: 400,
        home: now,
        year,
      }),
    ).toEqual([]);
  });

  it('lists every reason for an offer on an old page', () => {
    const codes = siteFindings({
      hasSite: true,
      reachable: true,
      https: false,
      firstResponseMs: 4_200,
      home: old,
      contactPage: { status: 404 },
      year,
    });
    expect(codes).toEqual([
      { code: 'no_https' },
      { code: 'not_mobile' },
      { code: 'slow' },
      { code: 'missing_alt', count: 2 },
      { code: 'no_lang' },
      { code: 'unlabeled_inputs', count: 2 },
      { code: 'no_booking' },
      { code: 'outdated' },
      { code: 'no_click_to_call' },
      { code: 'no_meta' },
      { code: 'broken_links', count: 1 },
      { code: 'old_tech' },
    ]);
  });

  it('counts what the contact page adds', () => {
    const findings = siteFindings({
      hasSite: true,
      reachable: true,
      https: true,
      home: { ...good, copyrightYear: year },
      contactPage: { status: 200, signals: { ...old, booking: false, contactForm: false } },
      year,
    });
    expect(findings).toContainEqual({ code: 'missing_alt', count: 2 });
    expect(findings).not.toContainEqual({ code: 'no_booking' });
  });
});

describe('businessAddresses', () => {
  const good = analyzePage(GOOD_PAGE);

  it('takes published addresses, own domain first, without placeholders', () => {
    expect(
      businessAddresses({
        pages: [good],
        openData: ['owner@gmail.com', 'noreply@sunnyclean.com', 'test@example.com', 'logo@2x.png'],
        site: 'https://www.sunnyclean.com/',
      }),
    ).toEqual(['hello@sunnyclean.com', 'owner@gmail.com']);
  });

  it('takes nothing from a site that asks not to receive offers', () => {
    const page = analyzePage('<p>No solicitations. Mail: office@quiet.com</p>');
    expect(businessAddresses({ pages: [page], openData: ['office@quiet.com'] })).toEqual([]);
  });

  it('keeps at most three addresses', () => {
    expect(
      businessAddresses({ pages: [], openData: ['a@x.com', 'b@x.com', 'c@x.com', 'd@x.com'] }),
    ).toHaveLength(3);
  });

  it('normalizes and rejects addresses', () => {
    expect(normalizeEmail(' Mailto:Info@Shop.Com ')).toBe('info@shop.com');
    expect(normalizeEmail('no-reply@shop.com')).toBeUndefined();
    expect(normalizeEmail('broken@')).toBeUndefined();
  });
});
