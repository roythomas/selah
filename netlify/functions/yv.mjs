// Selah · YouVersion Platform proxy.
// Keeps the App Key on the server (Netlify environment variable YVP_APP_KEY)
// and reshapes YouVersion responses into what the reader needs.

const API = 'https://api.youversion.com/v1';
const DAY = 'public, max-age=3600';
const CDN = 'public, durable, max-age=86400, stale-while-revalidate=604800';

const booksCache = new Map(); // bible id -> books array (per warm instance)

function key() {
  const k = (globalThis.Netlify && Netlify.env && Netlify.env.get('YVP_APP_KEY')) || process.env.YVP_APP_KEY;
  if (!k) throw Object.assign(new Error('YVP_APP_KEY is not set in Netlify environment variables'), { status: 500 });
  return k;
}

async function yv(path) {
  const r = await fetch(API + path, { headers: { 'X-YVP-App-Key': key(), Accept: 'application/json' } });
  if (!r.ok) {
    let detail = '';
    try { detail = (await r.text()).slice(0, 300); } catch (e) {}
    throw Object.assign(new Error('YouVersion ' + r.status + ' for ' + path.split('?')[0] + (detail ? ': ' + detail : '')), { status: r.status });
  }
  return r.json();
}

const json = (body, status = 200, cache = true) => new Response(JSON.stringify(body), {
  status,
  headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' },
    cache && status === 200 ? { 'Cache-Control': DAY, 'Netlify-CDN-Cache-Control': CDN } : { 'Cache-Control': 'no-store' })
});

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–', hellip: '…', copy: '©', reg: '®', trade: '™', eacute: 'é' };
function plain(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?(?:p|div|li|h[1-6]|tr|blockquote)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => (ENT[n.toLowerCase()] != null ? ENT[n.toLowerCase()] : m))
    .replace(/\s+/g, ' ')
    .trim();
}

async function books(id) {
  if (booksCache.has(id)) return booksCache.get(id);
  const d = await yv('/bibles/' + encodeURIComponent(id) + '/books');
  const out = (d.data || []).map((b) => ({
    id: b.id,
    title: b.title,
    chapters: (b.chapters || []).filter((c) => /^\d+$/.test(String(c.title != null ? c.title : '').trim()) || /\.\d+$/.test(c.passage_id || ''))
      .map((c) => ({ n: +(String(c.passage_id || '').split('.').pop()) || +c.title, verses: (c.verses || []).length }))
  }));
  booksCache.set(id, out);
  return out;
}

// Split chapter HTML into verses. Tries the markers YouVersion-style HTML commonly carries;
// the caller checks the count and falls back to per-verse requests when this cannot be trusted.
function splitHtml(html, book, chap) {
  const marks = [];
  const re = new RegExp(
    '<[^>]*(?:data-usfm="' + book + '\\.' + chap + '\\.(\\d+)[^"]*"|\\sv="(\\d+)"|data-verse="(\\d+)"|class="[^"]*\\bv(\\d+)\\b[^"]*")[^>]*>', 'gi');
  let m;
  while ((m = re.exec(html))) {
    const n = +(m[1] || m[2] || m[3] || m[4]);
    if (!marks.length || marks[marks.length - 1].n !== n) marks.push({ n, at: m.index });
  }
  if (marks.length < 2) return null;
  const out = [];
  marks.forEach((mk, i) => {
    let seg = html.slice(mk.at, i + 1 < marks.length ? marks[i + 1].at : html.length);
    seg = seg.replace(/<([a-z]+)[^>]*class="[^"]*\b(?:label|vlbl|yv-vlbl|verse-num|v-num|note|f|x|heading|s1|s2|d)\b[^"]*"[^>]*>[\s\S]*?<\/\1>/gi, ' ');
    let t = plain(seg).replace(new RegExp('^' + mk.n + '\\s*'), '');
    out[mk.n - 1] = ((out[mk.n - 1] || '') + ' ' + t).trim();
  });
  return out;
}

async function pool(items, n, fn) {
  const res = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const j = i++; res[j] = await fn(items[j]); }
  }));
  return res;
}

async function chapter(id, book, chap) {
  const bk = (await books(id)).find((b) => b.id === book);
  if (!bk) throw Object.assign(new Error('This edition does not include ' + book), { status: 404 });
  const ch = bk.chapters.find((c) => c.n === chap);
  if (!ch) throw Object.assign(new Error('This edition has no chapter ' + chap + ' in ' + book), { status: 404 });
  const want = ch.verses;
  let verses = null, via = 'html';
  try {
    const p = await yv('/bibles/' + id + '/passages/' + book + '.' + chap + '?format=html&include_headings=false&include_notes=false');
    verses = splitHtml(p.content || '', book, chap);
    if (!verses || verses.length < want * 0.9 || verses.filter(Boolean).length < want * 0.9) verses = null;
  } catch (e) { verses = null; }
  if (!verses) {
    via = 'verses';
    verses = await pool(Array.from({ length: want }, (_, i) => i + 1), 6, async (v) => {
      try { const p = await yv('/bibles/' + id + '/passages/' + book + '.' + chap + '.' + v + '?format=text'); return plain(p.content); }
      catch (e) { return ''; }
    });
  }
  return { verses: Array.from(verses, (v) => v || ''), via };
}

export default async (req) => {
  const u = new URL(req.url);
  const what = u.pathname.replace(/^\/api\//, '');
  const q = (k) => u.searchParams.get(k) || '';
  try {
    if (what === 'bibles') {
      const lang = q('lang').replace(/[^a-zA-Z-]/g, '') || 'en';
      const all = []; let token = '';
      for (let i = 0; i < 10; i++) {
        const d = await yv('/bibles?language_ranges[]=' + lang + '&page_size=99' + (token ? '&page_token=' + encodeURIComponent(token) : ''));
        (d.data || []).forEach((b) => all.push({
          id: b.id, abbr: b.localized_abbreviation || b.abbreviation, title: b.localized_title || b.title,
          lang: b.language_tag || lang, copyright: plain(b.copyright), publisher: b.publisher_name || ''
        }));
        token = d.next_page_token; if (!token) break;
      }
      return json({ bibles: all });
    }
    if (what === 'books') {
      const id = q('id').replace(/\D/g, '');
      return json({ books: await books(id) });
    }
    if (what === 'chapter') {
      const id = q('id').replace(/\D/g, ''), book = q('book').replace(/[^A-Z0-9]/gi, '').toUpperCase(), c = +q('c');
      if (!id || !book || !c) return json({ error: 'id, book and c are required' }, 400, false);
      return json(await chapter(id, book, c));
    }
    if (what === 'search') {
      const id = q('id').replace(/\D/g, ''), text = q('q').slice(0, 100);
      const d = await yv('/search-verses?bible_id=' + id + '&query=' + encodeURIComponent(text) + '&page_size=50');
      return json({ refs: (d.verses || []).map((v) => v.reference) });
    }
    if (what === 'debug') {
      const id = q('id').replace(/\D/g, '') || '111', ref = (q('ref') || 'JHN.1').replace(/[^A-Z0-9.]/gi, '');
      const p = await yv('/bibles/' + id + '/passages/' + ref + '?format=html&include_headings=false&include_notes=false');
      return json({ ref, html_start: String(p.content || '').slice(0, 1500) }, 200, false);
    }
    return json({ error: 'Unknown endpoint' }, 404, false);
  } catch (e) {
    return json({ error: e.message }, e.status && e.status < 600 ? (e.status === 401 ? 502 : e.status) : 502, false);
  }
};

export const config = { path: '/api/*' };
