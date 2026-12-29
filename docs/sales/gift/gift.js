/* global document, window, location */
/*
 * The gift of the first letter (D-105): draws one picture or page from window.BRIEF — the words of
 * the client's own site, set as text and never as HTML. `render.mjs` opens it and saves the files.
 */

const SVG = 'http://www.w3.org/2000/svg';

function h(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((child) => child !== undefined && child !== ''));
  return node;
}

function svg(viewBox, markup, preserve = 'xMidYMid slice') {
  const node = document.createElementNS(SVG, 'svg');
  node.setAttribute('viewBox', viewBox);
  node.setAttribute('preserveAspectRatio', preserve);
  node.innerHTML = markup;
  return node;
}

const star = (x, y, r, fill) =>
  `<path fill="${fill}" d="M${x} ${y - r}Q${x + r * 0.16} ${y - r * 0.16} ${x + r} ${y}Q${x + r * 0.16} ${y + r * 0.16} ${x} ${y + r}Q${x - r * 0.16} ${y + r * 0.16} ${x - r} ${y}Q${x - r * 0.16} ${y - r * 0.16} ${x} ${y - r}Z"/>`;

const leaf = (x, y, angle, length, fill) =>
  `<path fill="${fill}" transform="translate(${x} ${y}) rotate(${angle})" d="M0 0C${length * 0.3} ${-length * 0.35} ${length * 0.26} ${-length * 0.8} 0 ${-length}C${-length * 0.26} ${-length * 0.8} ${-length * 0.3} ${-length * 0.35} 0 0Z"/>`;

/** A bright, tidy living room: our own drawing for house cleaning. */
const room = `
  <defs>
    <linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f3faf8"/><stop offset="1" stop-color="#d9ece7"/></linearGradient>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9fd8ec"/><stop offset="1" stop-color="#e9f8fb"/></linearGradient>
    <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e8c79b"/><stop offset="1" stop-color="#d9b182"/></linearGradient>
    <linearGradient id="beam" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".62"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <linearGradient id="sofa" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--brand)"/><stop offset="1" stop-color="var(--dark)"/></linearGradient>
  </defs>
  <rect width="960" height="600" fill="url(#wall)"/>
  <rect y="452" width="960" height="148" fill="url(#floor)"/>
  <g stroke="#caa172" stroke-width="2" opacity=".55"><path d="M0 488H960M0 530H960M0 574H960M130 452L96 488M360 452L346 488M590 452L596 488M820 452L842 488M214 488L176 530M470 488L468 530M720 488L744 530M70 530L16 574M330 530L306 574M600 530L612 574M860 530L902 574"/></g>
  <rect y="440" width="960" height="13" fill="#fff"/>
  <g>
    <rect x="80" y="62" width="330" height="292" rx="16" fill="#fff"/>
    <rect x="98" y="80" width="294" height="256" rx="6" fill="url(#sky)"/>
    <circle cx="318" cy="140" r="34" fill="#ffe08a"/><circle cx="318" cy="140" r="52" fill="#ffe08a" opacity=".28"/>
    <path d="M98 292Q170 232 246 280T392 262V336H98Z" fill="#8fcf9f"/>
    <path d="M98 314Q190 272 280 308T392 300V336H98Z" fill="#6dbb86"/>
    <g fill="#fff" opacity=".92"><ellipse cx="164" cy="140" rx="36" ry="13"/><ellipse cx="190" cy="130" rx="27" ry="15"/></g>
    <path d="M245 80V336M98 208H392" stroke="#fff" stroke-width="11"/>
    <rect x="66" y="350" width="358" height="17" rx="8" fill="#fff"/>
    <path d="M98 336L392 336L640 600H190Z" fill="url(#beam)" opacity=".7"/>
  </g>
  <path d="M52 44H438" stroke="#b9cfc9" stroke-width="7" stroke-linecap="round"/>
  <path d="M62 46Q86 210 60 408H112Q126 200 118 46Z" fill="#fff" opacity=".96"/>
  <path d="M428 46Q404 210 430 408H378Q364 200 372 46Z" fill="#fff" opacity=".96"/>
  <g>
    <rect x="560" y="92" width="116" height="146" rx="9" fill="#fff"/><rect x="572" y="104" width="92" height="122" rx="4" fill="#f9e3bd"/>
    <circle cx="618" cy="150" r="21" fill="var(--accent)"/><path d="M572 226Q606 172 664 204V226Z" fill="var(--brand)" opacity=".75"/>
    <rect x="696" y="118" width="88" height="106" rx="8" fill="#fff"/><rect x="706" y="128" width="68" height="86" rx="4" fill="#cfe7e0"/>
    ${leaf(740, 206, -18, 54, 'var(--brand)')}${leaf(740, 206, 20, 60, 'var(--dark)')}
  </g>
  <ellipse cx="640" cy="536" rx="300" ry="42" fill="#fff" opacity=".75"/><ellipse cx="640" cy="536" rx="262" ry="33" fill="none" stroke="var(--accent)" stroke-width="4" opacity=".7"/>
  <g>
    <rect x="476" y="300" width="372" height="150" rx="38" fill="url(#sofa)"/>
    <rect x="500" y="376" width="324" height="78" rx="20" fill="var(--brand)"/>
    <path d="M662 378V452" stroke="var(--dark)" stroke-width="4" opacity=".55"/>
    <rect x="446" y="348" width="72" height="122" rx="32" fill="var(--brand)"/><rect x="806" y="348" width="72" height="122" rx="32" fill="var(--brand)"/>
    <rect x="482" y="466" width="17" height="30" rx="7" fill="#8a5b34"/><rect x="826" y="466" width="17" height="30" rx="7" fill="#8a5b34"/>
    <rect x="532" y="324" width="86" height="80" rx="17" fill="var(--accent)" transform="rotate(-9 575 364)"/>
    <rect x="712" y="322" width="84" height="80" rx="17" fill="#fff" transform="rotate(8 754 362)"/>
    <path d="M722 346L790 354M720 366L788 375" stroke="var(--brand)" stroke-width="5" opacity=".35"/>
  </g>
  <g>
    <rect x="586" y="490" width="148" height="13" rx="6" fill="#8a5b34"/><path d="M606 503L598 546M714 503L722 546" stroke="#8a5b34" stroke-width="8" stroke-linecap="round"/>
    <path d="M640 490Q636 462 646 452H668Q678 462 674 490Z" fill="#fff"/>
    ${leaf(657, 456, -34, 52, '#6dbb86')}${leaf(657, 456, 4, 66, '#4a9c69')}${leaf(657, 456, 36, 50, '#6dbb86')}
  </g>
  <g>
    <path d="M382 468L394 560H468L480 468Z" fill="#fff"/><path d="M386 496H476" stroke="var(--accent)" stroke-width="10"/>
    ${leaf(431, 472, -62, 116, '#4a9c69')}${leaf(431, 472, -34, 150, 'var(--brand)')}${leaf(431, 472, -6, 176, '#4a9c69')}${leaf(431, 472, 24, 150, 'var(--dark)')}${leaf(431, 472, 54, 118, '#6dbb86')}
  </g>
  ${star(520, 244, 23, 'var(--accent)')}${star(486, 276, 11, '#fff')}${star(806, 270, 15, 'var(--accent)')}${star(318, 412, 17, '#fff')}${star(284, 528, 12, '#fff')}`;

/** A house with a sound roof: our own drawing for roofing and other outdoor work. */
const house = `
  <defs>
    <linearGradient id="sky2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8fcdea"/><stop offset="1" stop-color="#eef9fb"/></linearGradient>
    <pattern id="tiles" width="46" height="30" patternUnits="userSpaceOnUse"><rect width="46" height="30" fill="var(--brand)"/><path d="M0 0H46M0 15H46M12 0V15M35 15V30" stroke="var(--dark)" stroke-width="2.6" opacity=".55"/></pattern>
  </defs>
  <rect width="960" height="600" fill="url(#sky2)"/>
  <circle cx="800" cy="104" r="44" fill="#ffe08a"/><circle cx="800" cy="104" r="68" fill="#ffe08a" opacity=".3"/>
  <g fill="#fff" opacity=".95"><ellipse cx="180" cy="120" rx="76" ry="22"/><ellipse cx="222" cy="102" rx="50" ry="28"/><ellipse cx="610" cy="76" rx="60" ry="17"/><ellipse cx="640" cy="62" rx="38" ry="21"/></g>
  <path d="M0 470Q220 380 480 440T960 420V600H0Z" fill="#8fcf9f"/><path d="M0 520Q260 460 540 508T960 494V600H0Z" fill="#6dbb86"/>
  <rect x="252" y="296" width="456" height="216" fill="#fffaf0"/><rect x="252" y="498" width="456" height="16" fill="#cdbfa6"/>
  <path d="M576 150H624V240H576Z" fill="#b5684a"/><rect x="568" y="138" width="64" height="16" rx="4" fill="#8f4d34"/>
  <path d="M206 312L356 152H604L754 312Z" fill="url(#tiles)"/><path d="M196 306H764V324H196Z" fill="#fff"/>
  <rect x="432" y="378" width="96" height="134" rx="8" fill="var(--accent)"/><circle cx="512" cy="448" r="6" fill="#7a4a10"/>
  <g fill="#cfeaf4" stroke="#fff" stroke-width="10"><rect x="292" y="360" width="100" height="84" rx="4"/><rect x="568" y="360" width="100" height="84" rx="4"/></g>
  <path d="M342 360V444M618 360V444" stroke="#fff" stroke-width="7"/>
  <path d="M440 514H520L586 600H374Z" fill="#e6dcc6"/>
  <g><rect x="122" y="404" width="20" height="104" rx="8" fill="#8a5b34"/><circle cx="132" cy="356" r="66" fill="#4a9c69"/><circle cx="96" cy="388" r="42" fill="#5fae7b"/><circle cx="170" cy="386" r="42" fill="#3f8d5d"/></g>
  <g fill="#4a9c69"><ellipse cx="288" cy="508" rx="42" ry="24"/><ellipse cx="680" cy="508" rx="46" ry="26"/><ellipse cx="846" cy="512" rx="56" ry="30"/></g>
  ${star(338, 128, 20, 'var(--accent)')}${star(700, 214, 14, '#fff')}${star(276, 226, 12, '#fff')}`;

const SCENES = { room, house };

const ICONS = {
  calendar:
    '<rect x="13" y="16" width="32" height="28" rx="6" fill="none" stroke="var(--brand)" stroke-width="4"/><path d="M13 25H45M22 11V19M36 11V19" stroke="var(--brand)" stroke-width="4" stroke-linecap="round"/><path d="M23 34L28 38L36 30" fill="none" stroke="var(--accent)" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>',
  sparkle: `${star(26, 30, 16, 'var(--brand)')}${star(43, 16, 8, 'var(--accent)')}${star(43, 42, 6, 'var(--accent)')}`,
  key: '<circle cx="22" cy="24" r="9" fill="none" stroke="var(--brand)" stroke-width="4.5"/><path d="M29 31L44 46M38 40L43 35" stroke="var(--brand)" stroke-width="4.5" stroke-linecap="round"/><circle cx="22" cy="24" r="2.6" fill="var(--accent)"/>',
  house:
    '<path d="M11 29L29 13L47 29" fill="none" stroke="var(--brand)" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M17 27V45H41V27" fill="none" stroke="var(--brand)" stroke-width="4.5" stroke-linejoin="round"/><rect x="25" y="33" width="8" height="12" fill="var(--accent)"/>',
};

function icon(name) {
  return svg(
    '0 0 58 58',
    `<rect width="58" height="58" rx="17" fill="#fff"/>${ICONS[name] ?? ICONS.sparkle}`,
  );
}

function art(brief) {
  const box = h('div', 'art');
  if (brief.photo) {
    const photo = h('img');
    photo.src = brief.photo;
    photo.alt = '';
    box.append(photo);
  } else {
    box.append(svg('0 0 960 600', SCENES[brief.scene] ?? room));
  }
  return box;
}

const name = (brief) => h('span', 'name', h('i'), brief.company);
const button = (kind, text) => h('span', `button ${kind}`, text);
const list = (tag, items, draw) => h(tag, '', ...items.map((item, index) => draw(item, index)));

function desktop(brief) {
  const hero = h(
    'div',
    'hero',
    h(
      'div',
      '',
      h('h1', '', brief.title),
      h('p', '', brief.text),
      button('main', brief.primary),
      button('plain', brief.secondary),
      h('div', 'facts', ...brief.facts.map((fact) => h('span', '', fact))),
    ),
    art(brief),
  );
  const cards = h(
    'div',
    'cards',
    ...brief.services.map((service) =>
      h(
        'div',
        'card',
        icon(service.icon),
        h('div', '', h('h2', '', service.name), h('p', '', service.text)),
      ),
    ),
  );
  const nav = h(
    'nav',
    '',
    ...brief.menu.map((item) => h('span', '', item)),
    button('main', brief.primary),
  );
  return h(
    'div',
    'canvas desktop',
    h(
      'div',
      'window',
      h('div', 'bar', h('b'), h('b'), h('b')),
      h('div', 'menu', name(brief), nav),
      hero,
      cards,
    ),
    h('span', 'concept', 'Concept by AI Zone'),
  );
}

function phones(brief) {
  const today = h('img');
  today.src = brief.today;
  today.alt = '';
  const better = h(
    'div',
    'phone mobile',
    h('div', 'menu', name(brief), h('span', 'lines')),
    art(brief),
    h('h1', '', brief.title),
    h('p', '', brief.text),
    list('ul', brief.services, (service) => h('li', '', service.name)),
    h('div', 'stick', button('plain', 'Call'), button('main', brief.secondary)),
  );
  return h(
    'div',
    'canvas phones',
    h('div', 'words', h('div', 'big', brief.phones.title), h('p', '', brief.phones.text)),
    h('div', 'side today', h('h2', '', 'Today'), h('div', 'phone', today)),
    h('div', 'side better', h('h2', '', 'Could be'), better),
    h('span', 'concept', 'Concept by AI Zone'),
  );
}

const foot = (brief, right) => h('div', 'foot', name(brief), right);

function tips(brief) {
  const post = brief.posts.tips;
  return h(
    'div',
    'canvas post tips',
    h('span', 'kicker', post.kicker),
    h('div', 'big', post.title),
    list('ol', post.items, (item, index) =>
      h(
        'li',
        '',
        h('b', '', String(index + 1)),
        h('div', '', h('strong', '', item.name), h('span', '', item.text)),
      ),
    ),
    foot(brief, h('span', '', brief.area)),
  );
}

function offer(brief) {
  const post = brief.posts.offer;
  return h(
    'div',
    'canvas post offer',
    art(brief),
    h('span', 'kicker', post.kicker),
    h(
      'div',
      'words',
      h('div', 'big', post.title),
      list('ul', post.items, (item) => h('li', '', item)),
    ),
    foot(brief, button('main', post.button)),
  );
}

function season(brief) {
  const post = brief.posts.season;
  return h(
    'div',
    'canvas post season',
    h(
      'div',
      'words',
      h('span', 'kicker', post.kicker),
      h('div', 'big', post.title),
      h('p', '', post.text),
    ),
    art(brief),
    foot(brief, h('span', '', brief.area)),
  );
}

function review(brief) {
  const page = brief.review;
  return h(
    'div',
    'page',
    h(
      'header',
      '',
      h('div', '', h('h1', '', 'Website review'), h('p', '', `${brief.company}, ${brief.area}`)),
      h('p', '', `Prepared by ${page.by}, AI Zone · ${page.date}`),
    ),
    h('h2', '', 'What works'),
    list('ul', page.works, (item) => h('li', '', item)),
    h('h2', '', 'What to change first'),
    ...page.fixes.map((fix, index) =>
      h(
        'div',
        'fix',
        h('b', '', String(index + 1)),
        h(
          'div',
          '',
          h('strong', '', fix.saw),
          h('div', '', `Why it matters: ${fix.why}`),
          h('div', '', `What to do: ${fix.fix}`),
        ),
        h('aside', '', 'If we do it', h('strong', '', fix.price), fix.service),
      ),
    ),
    h('h2', '', 'What you could add'),
    list('ul', page.add, (item) => h('li', '', item)),
    h('h2', '', 'See it yourself'),
    h('div', '', page.check),
    h(
      'p',
      'small',
      'This review was prepared with AI and checked by a person. Prices are in US dollars. You see the exact price before you pay.',
    ),
  );
}

function terms(brief) {
  const plan = (title, price, text) =>
    h('div', '', h('strong', '', title), h('em', '', price), h('span', '', text));
  return h(
    'div',
    'page',
    h(
      'header',
      '',
      h('div', '', h('h1', '', 'How we can work together'), h('p', '', `For ${brief.company}`)),
      h('p', '', 'AI Zone · aizone.pro'),
    ),
    h('h2', '', 'Monthly plans'),
    h(
      'div',
      'plans',
      plan(
        'Start',
        'from $49 a month',
        'Website care: updates, fixes and checks. Your Google Business Profile kept up to date.',
      ),
      plan(
        'Growth',
        '$149 a month',
        'Everything in Start, an AI assistant on your site, help with reviews and a monthly report.',
      ),
      plan(
        'Pictures and videos',
        '$299 a month',
        '12 pictures and 8 short videos for your website and social media. You see a sample first.',
      ),
    ),
    h('h2', '', 'What you can count on'),
    list(
      'ul',
      [
        'The same price for 12 months.',
        'No long contract: stop any month with one email.',
        'Everything we make for you is yours: the website, the texts, the pictures.',
        'A reply within one business hour, 8 am to 2 pm Eastern Time.',
        'Pay for a year at once and two months are free. Three or more services: 10% off.',
        'Not happy with a project? Tell us within 14 days after delivery and we will refund you.',
      ],
      (item) => h('li', '', item),
    ),
    h('h2', '', 'What we ask from you'),
    list(
      'ul',
      [
        'Monthly plans are paid in advance. Projects: half to start, half when the work is done.',
        'One person who can answer our questions.',
        'If you like the result, we may ask to show it on our website. Only with your written OK.',
      ],
      (item) => h('li', '', item),
    ),
    h('h2', '', 'About the pictures'),
    h(
      'div',
      '',
      'Pictures and videos are made with AI. Use them anywhere you like; pictures made with AI may not be protected by copyright. If a social network asks whether a picture was made with AI, choose yes. Please do not use them as photos of your real work or in your Google profile: Google wants real photos there.',
    ),
  );
}

const VIEWS = { desktop, phones, tips, offer, season, review, terms };

const brief = window.BRIEF;
for (const [key, value] of Object.entries(brief.colors ?? {})) {
  document.documentElement.style.setProperty(`--${key}`, value);
}
document.body.append(VIEWS[new URLSearchParams(location.search).get('view')](brief));
