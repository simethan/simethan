// Builds the GitHub profile. Every panel is an SVG drawn in a monochrome,
// ordered-dither style, and README.md only arranges them. GitHub strips
// scripts and page CSS from a README, but an SVG shown as an image keeps its
// own embedded fonts, styles and CSS animation.
//
// Live data: the header's contribution band, from the GitHub GraphQL API
// (needs GITHUB_TOKEN). Everything else comes from profile.config.json.
// PROFILE_PREVIEW=1 draws the band from made-up data, for local previews only.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readConfig } from './check-profile.mjs';

const WIDTH = 880;
const HALF = WIDTH / 2;
const CELL = 4; // px per dither cell; each dot is CELL - 1 square
const BAR = 36; // title bar height shared by panels
const OUT = 'profile';
const DAY = 86_400_000;

// Monochrome: greys only, with pure white kept for the one hot spot per panel.
const C = {
  bg: '#0a0a0a',
  panel: '#121212',
  text: '#ececec',
  muted: '#8c8c8c',
  rule: '#262626',
  hi: '#e4e4e4',
  mid: '#767676',
  lo: '#2d2d2d',
  hot: '#ffffff',
};

// ------------------------------------------------------------------ text

const METRICS = JSON.parse(readFileSync('fonts/metrics.json', 'utf8'));
const FACES = {
  sans: { family: 'Geist', file: 'geist' },
  mono: { family: 'Geist Mono', file: 'geist-mono' },
  pixel: { family: 'Geist Pixel', file: 'geist-pixel' },
};

/** Width in px of `str` set in `face` at `size`, from the font's advances. */
function measure(str, size, face = 'sans') {
  const { widths, fallback } = METRICS[FACES[face].file];
  let em = 0;
  for (const ch of str) em += widths[ch] ?? fallback;
  return em * size;
}

/** Shortens `str` with an ellipsis until it fits `width`. */
function fit(str, width, size, face = 'sans') {
  if (measure(str, size, face) <= width) return str;
  let out = str;
  while (out.length > 1 && measure(`${out}…`, size, face) > width) out = out.slice(0, -1).trimEnd();
  return `${out}…`;
}

/** Greedy word wrap into at most `lines` lines; the last is ellipsized if cut. */
function wrap(str, width, size, face, lines) {
  const out = [];
  let line = '';
  for (const word of str.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (measure(next, size, face) <= width || !line) line = next;
    else {
      out.push(line);
      line = word;
    }
  }
  if (line) out.push(line);
  if (out.length > lines) {
    const rest = out.slice(lines - 1).join(' ');
    out.length = lines - 1;
    out.push(fit(rest, width, size, face));
    console.warn(`  text cut to ${lines} line(s): "${str.slice(0, 48)}…"`);
  }
  return out;
}

const esc = s =>
  String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);

function label(x, y, str, { face = 'sans', size = 13, fill = C.text, anchor, weight, spacing } = {}) {
  const attrs = [
    `x="${x}"`,
    `y="${y}"`,
    `font-family="${FACES[face].family}"`,
    `font-size="${size}"`,
    `fill="${fill}"`,
    anchor && `text-anchor="${anchor}"`,
    weight && `font-weight="${weight}"`,
    spacing && `letter-spacing="${spacing}"`,
  ];
  return `<text ${attrs.filter(Boolean).join(' ')}>${esc(str)}</text>`;
}
const mono = (x, y, str, opts = {}) => label(x, y, str, { size: 11, fill: C.muted, ...opts, face: 'mono' });
const sans = (x, y, str, opts = {}) => label(x, y, str, { ...opts, face: 'sans' });

const hrule = (x1, x2, y) => `<path d="M${x1} ${y + 0.5}H${x2}" stroke="${C.rule}"/>`;
const vrule = (x, y1, y2) => `<path d="M${x + 0.5} ${y1}V${y2}" stroke="${C.rule}"/>`;
const box = (x, y, w, h, fill) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;

const fontFace = face =>
  `@font-face{font-family:'${FACES[face].family}';font-weight:100 900;src:url(data:font/woff2;base64,${readFileSync(
    `fonts/${FACES[face].file}.woff2`
  ).toString('base64')}) format('woff2')}`;

function svg({ width, height, title, faces, css = '', body }) {
  const style = `${faces.map(fontFace).join('')}text{font-variant-numeric:tabular-nums}${css}`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img">`,
    `<title>${esc(title)}</title><style>${style}</style>`,
    box(0, 0, width, height, C.bg),
    body,
    `<rect x=".5" y=".5" width="${width - 1}" height="${height - 1}" fill="none" stroke="${C.rule}"/>`,
    '</svg>',
  ].join('');
}

/** The shell-style title bar: a dim "~" prompt, a command, and optional right text. */
function titleBar(width, command, right) {
  let out = box(0, 0, width, BAR, C.panel);
  out += mono(16, 23, '~', { size: 13 });
  out += mono(32, 23, command, { size: 13, fill: C.text });
  if (right) out += mono(width - 16, 23, right, { anchor: 'end' });
  return out + hrule(0, width, BAR);
}

// ------------------------------------------------------------------ dither

/** Bayer threshold matrix of size n (a power of two), built recursively. */
function bayer(n) {
  let m = [[0]];
  while (m.length < n) {
    const s = m.length;
    const next = Array.from({ length: s * 2 }, () => new Array(s * 2));
    for (let y = 0; y < s; y += 1) {
      for (let x = 0; x < s; x += 1) {
        const v = 4 * m[y][x];
        next[y][x] = v;
        next[y][x + s] = v + 2;
        next[y + s][x] = v + 3;
        next[y + s][x + s] = v + 1;
      }
    }
    m = next;
  }
  return m.map(row => row.map(v => (v + 0.5) / (n * n)));
}
const BAYER = bayer(8);

/** Deterministic hash of an integer pair to 0..1. */
function hash(x, y, seed = 0) {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b9);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth 2D value noise in 0..1. */
function noise(seed) {
  const ease = t => t * t * (3 - 2 * t);
  return (x, y) => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const tx = ease(x - x0);
    const ty = ease(y - y0);
    const top = hash(x0, y0, seed) * (1 - tx) + hash(x0 + 1, y0, seed) * tx;
    const bottom = hash(x0, y0 + 1, seed) * (1 - tx) + hash(x0 + 1, y0 + 1, seed) * tx;
    return top * (1 - ty) + bottom * ty;
  };
}

/** Sparse dim speckle behind the data, so empty areas aren't flat black. */
function grain(seed) {
  const n = noise(seed);
  return (c, r) => Math.max(0, 0.7 * n(c / 22, r / 8) + 0.3 * n(c / 5 + 31, r / 3 + 7) - 0.56) * 1.1;
}

/** One SVG path per tone/class; cells in a row are joined with short relative moves. */
function paths(groups, x0, y0) {
  const order = [...groups.keys()].sort((a, b) => a.includes('|.') - b.includes('|.'));
  return order
    .map(key => {
      const cells = groups.get(key).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
      let d = '';
      let px = 0;
      let py = -1;
      for (const [c, r] of cells) {
        const x = x0 + c * CELL;
        const y = y0 + r * CELL;
        d += y === py ? `m${x - px} 0` : `M${x} ${y}`;
        d += `h${CELL - 1}v${CELL - 1}h${1 - CELL}z`;
        px = x;
        py = y;
      }
      const [tone, cls] = key.split('|');
      const extra = cls ? ` class="${cls.slice(1)}" opacity="0"` : '';
      return `<path${extra} fill="${C[tone]}" d="${d}"/>`;
    })
    .join('');
}

/**
 * Ordered dithering of a grid to three grey tones. `sample(c, r)` returns the
 * data intensity `v` and the background speckle `f`, both 0..1. `hot(c, r)`
 * marks cells drawn pure white. `overlay(c, r, kind, v)` lists animated
 * copies of a lit cell as [tone, class] pairs; they start hidden.
 */
function dither({ x0, y0, cols, rows, sample, hot, overlay }) {
  const groups = new Map();
  const add = (key, c, r) => {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push([c, r]);
  };
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (hot?.(c, r)) {
        add('hot|', c, r);
        continue;
      }
      const { v, f = 0 } = sample(c, r);
      const t = BAYER[r & 7][c & 7];
      let kind;
      let tone;
      if (v > t && v >= f) {
        kind = 'data';
        tone = v > 0.7 ? 'hi' : v > 0.4 ? 'mid' : 'lo';
      } else if (f > t) {
        kind = 'field';
        tone = 'lo';
      } else continue;
      add(`${tone}|`, c, r);
      for (const [layerTone, cls] of overlay?.(c, r, kind, v) ?? []) add(`${layerTone}|.${cls}`, c, r);
    }
  }
  return paths(groups, x0, y0);
}

// Small geometry helpers for the figures, in cell units.
const clamp01 = v => Math.max(0, Math.min(1, v));
function segmentDistance(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = clamp01(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
function insidePolygon(px, py, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const near = (px, py, segments, width) => segments.some(([a, b]) => segmentDistance(px, py, a, b) < width);

// ------------------------------------------------------------------ data

const ymd = time => {
  const d = new Date(time);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
};
const monthDay = time =>
  new Date(time).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).toLowerCase();
const monthYear = time =>
  new Date(time).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

async function graphql(query, variables) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error('Set GITHUB_TOKEN (or PROFILE_PREVIEW=1 for a local preview)');
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'simethan-profile' },
    body: JSON.stringify({ query, variables }),
  });
  const json = await response.json();
  if (!response.ok || json.errors) throw new Error(`GitHub GraphQL: ${response.status} ${JSON.stringify(json.errors ?? json)}`);
  return json.data;
}

/** Contributions per week since the account was created; one query per year. */
async function contributions(login) {
  const { user } = await graphql('query($login:String!){user(login:$login){createdAt}}', { login });
  const start = ymd(Date.parse(user.createdAt));
  const end = ymd(Date.now());
  const query = `query($login:String!,$from:DateTime!,$to:DateTime!){user(login:$login){
    contributionsCollection(from:$from,to:$to){contributionCalendar{weeks{contributionDays{date contributionCount}}}}}}`;
  const firstYear = new Date(start).getUTCFullYear();
  const lastYear = new Date(end).getUTCFullYear();
  const years = Array.from({ length: lastYear - firstYear + 1 }, (_, i) => firstYear + i);
  const results = await Promise.all(
    years.map(year =>
      graphql(query, {
        login,
        from: new Date(Math.max(start, Date.UTC(year, 0, 1))).toISOString(),
        to: new Date(Math.min(end + DAY - 1, Date.UTC(year + 1, 0, 1) - 1)).toISOString(),
      })
    )
  );
  const weeks = new Array(Math.floor((end - start) / DAY / 7) + 1).fill(0);
  let total = 0;
  let last = start;
  for (const data of results) {
    for (const week of data.user.contributionsCollection.contributionCalendar.weeks) {
      for (const { date, contributionCount: count } of week.contributionDays) {
        const time = Date.parse(`${date}T00:00:00Z`);
        if (time < start || time > end || count === 0) continue;
        weeks[Math.floor((time - start) / DAY / 7)] += count;
        total += count;
        last = Math.max(last, time);
      }
    }
  }
  return { start, end, last, weeks, total };
}

/** Made-up weekly history with bursts, for previews without a token. */
function previewContributions() {
  const end = ymd(Date.now());
  const start = Date.UTC(2020, 5, 14);
  const n = noise(3);
  const weeks = Array.from({ length: Math.floor((end - start) / DAY / 7) + 1 }, (_, i) => {
    const base = Math.max(0, n(i / 9, 0.5) - 0.35) * 40;
    const burst = hash(i, 1, 5) > 0.93 ? 30 + 50 * hash(i, 2, 5) : 0;
    return Math.round(base + burst + (i / 300) * 12 * n(i / 4, 2));
  });
  return { start, end, last: end - DAY, weeks, total: weeks.reduce((a, b) => a + b, 0), preview: true };
}

// ------------------------------------------------------------------ header

// Motion: a scanner sweeps the band left to right, lighting the data behind
// a white leading edge, then rests; background speckle twinkles on periods
// that don't divide each other, so the whole never quite repeats.
const SWEEP = { cycle: 12, travel: 7, bands: 55 };
const TWINKLE = [3.1, 4.3, 5.9, 7.7, 9.7];

function headerCss() {
  const rules = [
    '@keyframes trail{0%,100%{opacity:0}.6%{opacity:1}7%{opacity:0}}',
    '@keyframes edge{0%,100%{opacity:0}.4%{opacity:1}1.6%{opacity:0}}',
    '@keyframes twinkle{0%,100%{opacity:0}50%{opacity:1}}',
    '@keyframes blink{0%,49%{opacity:1}50%,100%{opacity:0}}',
    '.cursor{animation:blink 1.1s steps(1) infinite}',
  ];
  for (let b = 0; b < SWEEP.bands; b += 1) {
    const delay = ((b / SWEEP.bands) * SWEEP.travel).toFixed(2);
    rules.push(`.t${b}{animation:trail ${SWEEP.cycle}s linear ${delay}s infinite}`);
    rules.push(`.e${b}{animation:edge ${SWEEP.cycle}s linear ${delay}s infinite}`);
  }
  TWINKLE.forEach((period, i) => rules.push(`.w${i}{animation:twinkle ${period}s ease-in-out ${(-i * 1.7).toFixed(1)}s infinite}`));
  rules.push('@media (prefers-reduced-motion:reduce){path,rect{animation:none!important}}');
  return rules.join('');
}

function header(config, history) {
  const { profile, username } = config;
  const BAND = 136;
  const INFO = 176;
  const height = BAND + INFO;
  const cols = WIDTH / CELL;
  const rows = BAND / CELL;
  let body = '';

  // Band: weekly contributions since the account began, as a waveform
  // mirrored about the middle. Square roots keep quiet weeks visible.
  const smooth = history.weeks.map((_, i, w) => {
    const window = w.slice(Math.max(0, i - 1), i + 2);
    return Math.sqrt(window.reduce((a, b) => a + b, 0) / window.length);
  });
  const peak = Math.max(...smooth, 1);
  const level = c => {
    const i = (c / (cols - 1)) * (smooth.length - 1);
    const lo = Math.floor(i);
    const hi = Math.min(smooth.length - 1, lo + 1);
    return (smooth[lo] + (smooth[hi] - smooth[lo]) * (i - lo)) / peak;
  };
  const middle = (rows - 1) / 2;
  const speckle = grain(17);
  body += dither({
    x0: 0,
    y0: 0,
    cols,
    rows,
    sample: (c, r) => {
      const amp = 0.8 + level(c) * (rows / 2 - 5);
      const d = Math.abs(r - middle);
      const v = d < amp ? 0.98 - 0.42 * (d / amp) ** 2 : 0.5 * Math.exp(-(((d - amp) / 1.5) ** 2));
      return { v, f: speckle(c, r) };
    },
    overlay: (c, r, kind, v) => {
      const band = Math.floor((c / cols) * SWEEP.bands);
      if (kind === 'data') {
        const layers = [['hi', `t${band}`]];
        if (v > 0.6 && hash(c, r, 9) < 0.6) layers.push(['hot', `e${band}`]);
        return layers;
      }
      return hash(r, c, 4) < 0.45 ? [['mid', `w${Math.floor(hash(c, r, 6) * TWINKLE.length)}`]] : [];
    },
  });

  // Year ticks along the bottom edge of the band.
  const span = history.end - history.start || 1;
  for (let year = new Date(history.start).getUTCFullYear() + 1; year <= new Date(history.end).getUTCFullYear(); year += 1) {
    const x = Math.round(((Date.UTC(year, 0, 1) - history.start) / span) * WIDTH);
    if (x > WIDTH - 44) continue;
    body += vrule(x, BAND - 10, BAND);
    body += box(x + 2, BAND - 19, measure(String(year), 10, 'mono') + 6, 14, C.bg);
    body += mono(x + 5, BAND - 8, String(year), { size: 10 });
  }

  // Top left: the total. Top right: when the last contribution landed.
  const total = `${history.total.toLocaleString('en-US')} contributions since ${monthYear(history.start).toLowerCase()}`;
  body += box(10, 9, measure(total, 11, 'mono') + 12, 19, C.bg);
  body += mono(16, 22, total);
  const status = history.last === history.end ? 'contributed today' : `last contribution ${monthDay(history.last)}`;
  const statusWidth = measure(status, 12, 'pixel');
  body += box(WIDTH - statusWidth - 44, 9, statusWidth + 34, 19, C.bg);
  body += label(WIDTH - 30, 22, status, { face: 'pixel', size: 12, anchor: 'end' });
  body += `<rect class="cursor" x="${WIDTH - 22}" y="13" width="7" height="11" fill="${C.hot}"/>`;
  body += hrule(0, WIDTH, BAND);

  // Who: name, handle and one line on what I do; a column of facts on the right.
  const FACTS_X = 612;
  body += sans(24, BAND + 66, profile.name, { size: 54, weight: 480, spacing: '-0.035em' });
  body += mono(27, BAND + 94, `@${username}`, { size: 13 });
  wrap(profile.intro, FACTS_X - 64, 16, 'sans', 2).forEach((line, i) => {
    body += sans(24, BAND + 128 + i * 23, line, { size: 16 });
  });
  body += vrule(FACTS_X - 24, BAND + 24, BAND + INFO - 24);
  profile.facts.forEach(([key, value], i) => {
    const y = BAND + 50 + i * 26;
    body += mono(FACTS_X, y, key);
    body += mono(FACTS_X + 64, y, fit(value, WIDTH - FACTS_X - 64 - 20, 12, 'mono'), { size: 12, fill: C.text });
  });

  return svg({
    width: WIDTH,
    height,
    title: `${profile.name} (@${username}). ${profile.intro}`,
    faces: ['sans', 'mono', 'pixel'],
    css: headerCss(),
    body,
  });
}

// ------------------------------------------------------------------ figures

// Each featured project gets a small dithered figure, drawn in cell units on
// a 110 × 42 grid. Rows 0–8 stay clear for the caption.
const FIG_COLS = HALF / CELL;
const FIG_ROWS = 42;

const MOTIFS = {
  // object-scanner: the real object, solid; the agent's model of it, as edges;
  // the probe that pokes the lid is the white tip.
  scan() {
    const cube = (cx, cy, s) => {
      const k = 0.866 * s;
      const top = [[cx, cy - s], [cx + k, cy - s / 2], [cx, cy], [cx - k, cy - s / 2]];
      const left = [[cx - k, cy - s / 2], [cx, cy], [cx, cy + s], [cx - k, cy + s / 2]];
      const right = [[cx, cy], [cx + k, cy - s / 2], [cx + k, cy + s / 2], [cx, cy + s]];
      const edges = [
        [top[0], top[1]], [top[1], top[2]], [top[2], top[3]], [top[3], top[0]],
        [left[0], left[3]], [left[1], left[2]], [right[1], right[2]],
        [left[3], left[2]], [left[2], right[2]],
      ];
      const hidden = [[[cx, cy - s], [cx, cy]], [[cx - k, cy + s / 2], [cx, cy]], [[cx + k, cy + s / 2], [cx, cy]]];
      return { top, left, right, edges, hidden };
    };
    const real = cube(30, 25, 14);
    const model = cube(82, 25, 14);
    const tip = [37, 18];
    const probe = [[56, 9], tip];
    const arrow = [[[50, 26], [62, 26]], [[59, 23], [62, 26]], [[59, 29], [62, 26]]];
    const speckle = grain(23);
    return {
      hot: (c, r) => Math.abs(c - tip[0]) <= 1 && Math.abs(r - tip[1]) <= 0.5,
      sample: (c, r) => {
        const x = c + 0.5;
        const y = r + 0.5;
        let v = 0;
        if (near(x, y, real.edges, 0.75)) v = 0.98;
        else if (insidePolygon(x, y, real.top)) v = 0.86;
        else if (insidePolygon(x, y, real.left)) v = 0.56;
        else if (insidePolygon(x, y, real.right)) v = 0.3;
        if (near(x, y, model.edges, 0.62)) v = Math.max(v, 0.9);
        else if (near(x, y, model.hidden, 0.5) && (c + r) % 3 === 0) v = Math.max(v, 0.6);
        if (near(x, y, [probe], 0.55)) v = Math.max(v, 0.78);
        if (near(x, y, arrow, 0.55)) v = Math.max(v, 0.55);
        return { v, f: speckle(c, r) };
      },
    };
  },

  // lore (SIH 2026): accounts linked into one customer memory; the white
  // node is the account an Ops report just flagged.
  graph() {
    const spots = [[14, 15], [24, 31], [37, 14], [46, 26], [57, 17], [63, 34], [73, 12], [81, 26], [93, 16], [97, 33], [31, 22], [87, 37], [50, 37], [16, 37]];
    const nodes = spots.map(([x, y], i) => ({
      x: x + (hash(i, 1, 51) - 0.5) * 3,
      y: y + (hash(i, 2, 51) - 0.5) * 2,
      r: i === 3 ? 3.2 : 1.3 + hash(i, 3, 51) * 1.5,
    }));
    const hub = nodes[3];
    const edges = [];
    nodes.forEach((a, i) => {
      nodes
        .map((b, j) => [j, Math.hypot(a.x - b.x, a.y - b.y)])
        .filter(([j]) => j !== i)
        .sort((p, q) => p[1] - q[1])
        .slice(0, 2)
        .forEach(([j]) => edges.push([[a.x, a.y], [nodes[j].x, nodes[j].y], i === 3 || j === 3]));
    });
    const speckle = grain(43);
    return {
      hot: (c, r) => Math.hypot(c + 0.5 - hub.x, r + 0.5 - hub.y) < 1.3,
      sample: (c, r) => {
        const x = c + 0.5;
        const y = r + 0.5;
        let v = 0;
        for (const node of nodes) {
          const d = Math.hypot(x - node.x, y - node.y);
          if (d < node.r) v = Math.max(v, 0.95);
          else if (d < node.r + 0.9) v = Math.max(v, 0.45);
        }
        for (const [a, b, lit] of edges) {
          if (segmentDistance(x, y, a, b) < 0.5) v = Math.max(v, lit ? 0.78 : (c + r) % 2 === 0 ? 0.42 : 0);
        }
        return { v, f: speckle(c, r) };
      },
    };
  },

  // cambridge-battlecode: a MOBA-style map, two bases joined by three lanes,
  // units along them, camps between; the white cell is a champion mid-lane.
  arena() {
    const lanes = [
      [[17, 31], [93, 17]],
      [[12, 28], [12, 11]], [[12, 11], [93, 11]],
      [[17, 37], [98, 37]], [[98, 37], [98, 20]],
    ];
    const units = [[30, 28.6], [41, 26.6], [70, 21.2], [79, 19.5], [12, 19], [40, 11], [66, 11], [33, 37], [80, 37], [98, 29]];
    const camps = [[38, 19, 1.8], [72, 30, 1.8], [55, 31, 1.4], [56, 17, 1.4], [26, 22, 1.2], [86, 25, 1.2]];
    const inBase = (c, r, x0, y0) => c >= x0 && c <= x0 + 9 && r >= y0 && r <= y0 + 9;
    const speckle = grain(47);
    return {
      hot: (c, r) => (c === 55 || c === 56) && (r === 23 || r === 24),
      sample: (c, r) => {
        const x = c + 0.5;
        const y = r + 0.5;
        let v = 0;
        for (const [x0, y0] of [[6, 28], [94, 9]]) {
          if (!inBase(c, r, x0, y0)) continue;
          const edge = c === x0 || c === x0 + 9 || r === y0 || r === y0 + 9;
          v = edge ? 0.95 : 0.5;
        }
        if (v === 0 && near(x, y, lanes, 0.6)) v = 0.62;
        for (const [ux, uy] of units) if (Math.abs(x - ux) < 1.1 && Math.abs(y - uy) < 0.9) v = 0.95;
        for (const [cx, cy, s] of camps) v = Math.max(v, 0.62 * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * s * s)));
        return { v, f: speckle(c, r) };
      },
    };
  },

  // Seer: an image cut into ViT patches, hot where the model thinks it's fake,
  // with a p(ai) gauge beside it.
  heatmap() {
    const frame = { x0: 14, y0: 10, x1: 72, y1: 39 };
    const blobs = [[35, 22, 6.5, 1], [56, 31, 4.2, 0.85], [61, 16, 2.6, 0.6]];
    const gauge = { x0: 84, x1: 89, y0: 10, y1: 39, fill: 0.86 };
    const texture = noise(41);
    const speckle = grain(29);
    return {
      hot: (c, r) => Math.abs(c - 35) <= 1 && Math.abs(r - 22) <= 1 && (c + r) % 2 === 0,
      sample: (c, r) => {
        let v = 0;
        const inFrame = c >= frame.x0 && c <= frame.x1 && r >= frame.y0 && r <= frame.y1;
        if (inFrame) {
          const edge = c === frame.x0 || c === frame.x1 || r === frame.y0 || r === frame.y1;
          const grid = (c - frame.x0) % 7 === 0 || (r - frame.y0) % 7 === 0;
          const heat = Math.max(...blobs.map(([bx, by, s, a]) => a * Math.exp(-((c - bx) ** 2 + (r - by) ** 2) / (2 * s * s))));
          v = edge ? 0.9 : Math.max(grid ? 0.32 : 0.1 + 0.2 * texture(c / 6, r / 4), heat * 0.98);
        }
        if (c >= gauge.x0 && c <= gauge.x1 && r >= gauge.y0 && r <= gauge.y1) {
          const edge = c === gauge.x0 || c === gauge.x1 || r === gauge.y0 || r === gauge.y1;
          const filled = r >= gauge.y1 - (gauge.y1 - gauge.y0) * gauge.fill;
          v = edge ? 0.75 : filled ? 0.92 : 0;
        }
        return { v, f: inFrame ? 0 : speckle(c, r) };
      },
    };
  },

  // santas-speedy-shopper: tokens streaming out, bright at the head.
  stream() {
    const streaks = Array.from({ length: 10 }, (_, i) => {
      const head = 46 + Math.round(hash(i, 3, 77) * 58);
      const length = 18 + Math.round(hash(i, 4, 77) * 34);
      return { row: 10 + i * 3, head, length };
    });
    const speckle = grain(31);
    return {
      hot: (c, r) => streaks.some((s, i) => i % 3 === 0 && (r === s.row || r === s.row + 1) && c >= s.head - 1 && c <= s.head),
      sample: (c, r) => {
        let v = 0;
        for (const s of streaks) {
          if (c > s.head || c < s.head - s.length) continue;
          const t = (c - (s.head - s.length)) / s.length;
          if (r === s.row || r === s.row + 1) v = Math.max(v, (r === s.row ? 1 : 0.8) * (0.2 + 0.78 * t ** 1.3));
        }
        return { v, f: speckle(c, r) };
      },
    };
  },

  // firetogether: yours, mine and the shared middle.
  venn() {
    const R = 13.5;
    const a = [45, 25];
    const b = [65, 25];
    const speckle = grain(37);
    return {
      hot: (c, r) => Math.abs(c + 0.5 - 55) <= 1 && Math.abs(r + 0.5 - 25) <= 1,
      sample: (c, r) => {
        const da = Math.hypot(c + 0.5 - a[0], r + 0.5 - a[1]);
        const db = Math.hypot(c + 0.5 - b[0], r + 0.5 - b[1]);
        let v = 0;
        if (da < R && db < R) v = 0.94;
        else if (da < R || db < R) v = 0.36;
        if (Math.abs(da - R) < 0.6 || Math.abs(db - R) < 0.6) v = Math.max(v, 0.88);
        return { v, f: speckle(c, r) };
      },
    };
  },
};

// ------------------------------------------------------------------ panels

function card(project) {
  const FIGURE = FIG_ROWS * CELL;
  const FOOT = 98;
  const height = BAR + FIGURE + FOOT;
  let body = box(0, 0, HALF, BAR, C.panel);
  const eventWidth = measure(project.event, 11, 'mono');
  body += mono(16, 23, fit(project.name, HALF - eventWidth - 48, 13, 'mono'), { size: 13, fill: C.text });
  body += mono(HALF - 16, 23, project.event, { anchor: 'end' });
  body += hrule(0, HALF, BAR);

  const motif = MOTIFS[project.motif]();
  body += dither({ x0: 0, y0: BAR, cols: FIG_COLS, rows: FIG_ROWS, sample: motif.sample, hot: motif.hot });
  const resultWidth = project.result ? measure(project.result, 11, 'mono') + 24 : 0;
  body += mono(16, BAR + 20, fit(project.figure, HALF - 40 - resultWidth, 11, 'mono'));
  if (project.result) body += mono(HALF - 16, BAR + 20, project.result, { fill: C.text, anchor: 'end' });
  body += hrule(0, HALF, BAR + FIGURE);

  const y0 = BAR + FIGURE;
  wrap(project.description, HALF - 32, 14, 'sans', 2).forEach((line, i) => {
    body += sans(16, y0 + 28 + i * 20, line, { size: 14 });
  });
  const dateWidth = measure(project.date, 11, 'mono');
  body += mono(16, y0 + 80, fit(project.stack, HALF - dateWidth - 48, 11, 'mono'));
  body += mono(HALF - 16, y0 + 80, project.date, { anchor: 'end' });

  return svg({
    width: HALF,
    height,
    title: `${project.name}: ${project.description}`,
    faces: ['sans', 'mono'],
    body,
  });
}

/** `column` is where descriptions start, shared by every row so they line up. */
function moreRow(project, column) {
  const height = 44;
  const tagWidth = measure(project.tag, 11, 'mono');
  const room = WIDTH - column - tagWidth - 40;
  if (measure(project.description, 14) > room) console.warn(`  "${project.name}" description cut to fit`);
  let body = mono(16, 27, project.name, { size: 13, fill: C.text });
  body += sans(column, 27, fit(project.description, room, 14), { size: 14, fill: C.muted });
  body += mono(WIDTH - 16, 27, project.tag, { anchor: 'end' });
  return svg({ width: WIDTH, height, title: `${project.name}: ${project.description}`, faces: ['sans', 'mono'], body });
}

function stackPanel(stack) {
  const ROW = 42;
  const X = 168;
  const height = BAR + 10 + ROW * stack.length + 8;
  let body = titleBar(WIDTH, 'ls tools/', `${stack.reduce((n, row) => n + row.items.length, 0)} entries`);
  stack.forEach((row, i) => {
    const y = BAR + 10 + i * ROW;
    if (i > 0) body += hrule(16, WIDTH - 16, y);
    body += mono(16, y + 26, row.label);
    let x = X;
    for (const item of row.items) {
      const w = Math.ceil(measure(item, 12, 'mono') + 20);
      body += `<rect x="${x + 0.5}" y="${y + 10.5}" width="${w}" height="22" fill="${C.panel}" stroke="${C.rule}"/>`;
      body += mono(x + 10.5, y + 25.5, item, { size: 12, fill: C.text });
      x += w + 8;
    }
    if (x > WIDTH - 16) console.warn(`  stack row "${row.label}" runs past the panel edge`);
  });
  return svg({
    width: WIDTH,
    height,
    title: `Tools: ${stack.map(row => `${row.label}: ${row.items.join(', ')}`).join('; ')}`,
    faces: ['mono'],
    body,
  });
}

/** Experience and awards, side by side; both are drawn to the same height. */
function logPanels(log) {
  const experience = [];
  let y = BAR + 30;
  for (const entry of log.experience) {
    const lines = wrap(entry.detail, HALF - 124 - 16, 12.5, 'sans', 3);
    experience.push({ entry, lines, y });
    y += 22 + lines.length * 18 + 14;
  }
  const experienceHeight = y - 6;
  const AWARD_ROW = 28;
  const awardsHeight = BAR + 16 + AWARD_ROW * log.awards.length + 8;
  const height = Math.max(experienceHeight, awardsHeight);

  let left = titleBar(HALF, 'cat experience.log');
  experience.forEach(({ entry, lines, y: top }, i) => {
    if (i > 0) left += hrule(16, HALF - 16, top - 22);
    left += mono(16, top, entry.when);
    left += sans(124, top, fit(entry.title, HALF - 140, 14), { size: 14, weight: 520 });
    lines.forEach((line, j) => {
      left += sans(124, top + 20 + j * 18, line, { size: 12.5, fill: C.muted });
    });
  });

  let right = titleBar(HALF, 'grep -h award *.log');
  log.awards.forEach((award, i) => {
    const top = BAR + 16 + i * AWARD_ROW + 18;
    right += mono(16, top, award.when);
    right += sans(72, top, fit(award.title, HALF - 88, 13.5), { size: 13.5 });
  });

  return {
    experience: svg({
      width: HALF,
      height,
      title: `Experience and education: ${log.experience.map(e => `${e.title} (${e.when})`).join('; ')}`,
      faces: ['sans', 'mono'],
      body: left,
    }),
    awards: svg({
      width: HALF,
      height,
      title: `Awards: ${log.awards.map(a => `${a.title} (${a.when})`).join('; ')}`,
      faces: ['sans', 'mono'],
      body: right,
    }),
  };
}

function chip(link) {
  const height = 36;
  const width = Math.ceil(16 + measure(`${link.label} ↗`, 13, 'mono') + 16);
  let body = box(0, 0, width, height, C.panel);
  body += mono(16, 23, link.label, { size: 13, fill: C.text });
  body += mono(width - 16, 23, '↗', { size: 13, anchor: 'end' });
  return svg({ width, height, title: link.label, faces: ['mono'], body });
}

// ------------------------------------------------------------------ build

const config = readConfig('profile.config.json');
const history = process.env.PROFILE_PREVIEW ? previewContributions() : await contributions(config.username);
if (history.preview) console.warn('PROFILE_PREVIEW: the contribution band uses made-up data');

mkdirSync(OUT, { recursive: true });
const written = {};
const write = (file, content) => {
  writeFileSync(`${OUT}/${file}`, content);
  written[file] = createHash('sha256').update(content).digest('hex').slice(0, 10);
};

write('header.svg', header(config, history));
config.featured.forEach((project, i) => write(`card-${i + 1}.svg`, card(project)));
const moreColumn = Math.max(168, Math.ceil(16 + Math.max(...config.more.map(p => measure(p.name, 13, 'mono'))) + 28));
config.more.forEach((project, i) => write(`more-${i + 1}.svg`, moreRow(project, moreColumn)));
write('stack.svg', stackPanel(config.stack));
const logs = logPanels(config.log);
write('experience.svg', logs.experience);
write('awards.svg', logs.awards);
config.links.forEach((link, i) => write(`link-${i + 1}.svg`, chip(link)));
for (const file of readdirSync(OUT)) {
  if (file.endsWith('.svg') && !(file in written)) rmSync(`${OUT}/${file}`);
}

// A bare <img> in a README gets wrapped in a link to its own file; inside
// <picture> it doesn't, so panels that aren't links sit in one.
const img = (file, alt, size) => `<img src="./${OUT}/${file}?v=${written[file]}" ${size} alt="${esc(alt)}">`;
const picture = (file, alt, size) => `<picture>${img(file, alt, size)}</picture>`;
const link = (url, inner) => `<a href="${esc(url)}">${inner}</a>`;
const cards = config.featured.map((p, i) => {
  const file = `card-${i + 1}.svg`;
  const alt = `${p.name} (${p.event}${p.result ? `, ${p.result}` : ''}): ${p.description}`;
  return p.url ? link(p.url, img(file, alt, 'width="50%"')) : picture(file, alt, 'width="50%"');
});
const cardRows = [];
for (let i = 0; i < cards.length; i += 2) cardRows.push(cards.slice(i, i + 2).join(''));

const readme = [
  '<!-- Generated by scripts/build-profile.mjs from profile.config.json. Edit those, not this file. -->',
  `<p align="center">${picture('header.svg', `${config.profile.name} (@${config.username}). ${config.profile.intro}`, 'width="100%"')}</p>`,
  '',
  ...cardRows,
  '',
  config.more.map((p, i) => link(p.url, img(`more-${i + 1}.svg`, `${p.name}: ${p.description} (${p.tag})`, 'width="100%"'))).join('\n'),
  '',
  picture('stack.svg', `Tools: ${config.stack.map(row => row.items.join(', ')).join(', ')}`, 'width="100%"'),
  '',
  picture('experience.svg', 'Experience and education', 'width="50%"') + picture('awards.svg', 'Awards', 'width="50%"'),
  '',
  `<p align="center">${config.links.map((l, i) => link(l.url, img(`link-${i + 1}.svg`, l.label, 'height="36"'))).join(' ')}</p>`,
  '',
].join('\n');
writeFileSync('README.md', readme);
console.log(`Built README.md and ${Object.keys(written).length} panels in ${OUT}/`);
