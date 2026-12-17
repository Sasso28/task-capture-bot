// Study link page: the safe page HTML, its security headers, and the GET /s/<token> handler.

import { isValidTokenShape, hashToken } from './token.js';
import { getSetByHash } from './db.js';

export const SECURITY_HEADERS = {
  'Cache-Control': 'no-store, private',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'",
};

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Every value goes through escapeHtml. The script only toggles visibility and counts answers.
const STYLE = `
body{font-family:system-ui,sans-serif;max-width:640px;margin:0 auto;padding:16px;line-height:1.4;color:#222}
h1{font-size:1.4rem}h2{font-size:1.1rem;margin-top:1.5rem}
.cards{display:grid;gap:10px}
.card{text-align:left;padding:14px;border:1px solid #bbb;border-radius:8px;background:#fafafa;font:inherit;cursor:pointer}
.opt{display:block;width:100%;text-align:left;margin:6px 0;padding:8px;border:1px solid #999;border-radius:6px;background:#fff;font:inherit;cursor:pointer}
.opt.right{background:#d8f5d8;border-color:#3a8f3a}.opt.wrong{background:#f8d7d7;border-color:#b33}
.explain{color:#444;margin:8px 0}.next,.restart{margin-top:8px;padding:8px 14px;font:inherit;cursor:pointer}
.score{font-size:1.2rem;font-weight:bold}
`;

const SCRIPT = `
document.querySelectorAll('.card').forEach(function (c) {
  c.addEventListener('click', function () {
    var f = c.querySelector('.front'), b = c.querySelector('.back');
    f.hidden = !f.hidden; b.hidden = !b.hidden;
  });
});
var qs = Array.prototype.slice.call(document.querySelectorAll('.q'));
var correct = 0;
var score = document.querySelector('.score');
function showNext(i) {
  if (i < qs.length) { qs[i].hidden = false; return; }
  score.textContent = 'Score: ' + correct + ' / ' + qs.length;
  score.hidden = false;
}
qs.forEach(function (q, i) {
  var answer = Number(q.getAttribute('data-answer'));
  var done = false;
  q.querySelectorAll('.opt').forEach(function (btn) {
    btn.addEventListener('click', function () {
      if (done) return;
      done = true;
      var chosen = Number(btn.getAttribute('data-index'));
      if (chosen === answer) { correct++; btn.classList.add('right'); }
      else {
        btn.classList.add('wrong');
        q.querySelector('.opt[data-index="' + answer + '"]').classList.add('right');
      }
      q.querySelector('.explain').hidden = false;
      q.querySelector('.next').hidden = false;
    });
  });
  q.querySelector('.next').addEventListener('click', function () {
    q.hidden = true;
    showNext(i + 1);
  });
});
`;

// Renders the whole page. Cards are flipped by a click; questions are one at a time with a score at the end.
export function renderPage(set) {
  const title = escapeHtml(set.title);
  const cards = set.cards
    .map(
      (c) =>
        `<button class="card" type="button"><span class="front">${escapeHtml(c.front)}</span><span class="back" hidden>${escapeHtml(c.back)}</span></button>`
    )
    .join('\n');
  const questions = set.questions
    .map((q, i) => {
      const opts = q.options
        .map((o, j) => `<li><button class="opt" type="button" data-index="${j}">${escapeHtml(o)}</button></li>`)
        .join('');
      return `<div class="q" data-answer="${Number(q.answer_index)}"${i === 0 ? '' : ' hidden'}>
<p>${i + 1}. ${escapeHtml(q.question)}</p>
<ol style="list-style:none;padding:0">${opts}</ol>
<p class="explain" hidden>${escapeHtml(q.explanation)}</p>
<button class="next" type="button" hidden>Next</button>
</div>`;
    })
    .join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<h1>${title}</h1>
<h2>Cards</h2>
<div class="cards">
${cards}
</div>
<h2>Questions</h2>
<div id="quiz">
${questions}
<p class="score" hidden></p>
</div>
<script>${SCRIPT}</script>
</body>
</html>`;
}

// The same plain 404 for every failure: bad shape, wrong method, unknown, or expired.
export function notFound() {
  return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
}

// GET /s/<token>: looks the link up by its hash. Logs failures without the token.
export async function handleLinkRequest(request, env) {
  const m = /^\/s\/([^/]+)$/.exec(new URL(request.url).pathname);
  if (request.method !== 'GET' || !m || !isValidTokenShape(m[1])) return notFound();

  const row = await getSetByHash(env['study-cards-binding'], await hashToken(m[1]));
  if (!row || Date.now() >= row.expires_at) {
    console.log('study: link not found');
    return notFound();
  }
  let set;
  try {
    set = JSON.parse(row.payload);
  } catch {
    console.log('study: stored set unreadable');
    return notFound();
  }
  return new Response(renderPage(set), {
    status: 200,
    headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' },
  });
}
