/**
 * Markdown rendering tests for the post plugins in src/lib/markdown-plugins.mjs
 * (GitHub-style callouts). Runs the same Sätteri hast plugins as the build, on fixtures only —
 * no example post has to be published.
 */
import { hastToHtml, markdownToHast } from 'satteri';
import { callouts, lazyImages } from '../src/lib/markdown-plugins.mjs';

const render = (md) => hastToHtml(markdownToHast(md, { hastPlugins: [lazyImages, callouts] }));
let failures = 0;
function check(name, md, assertions) {
  const html = render(md);
  const failed = assertions.filter(([, ok]) => !ok(html)).map(([label]) => label);
  if (failed.length) {
    failures++;
    console.log(`FAIL  ${name}\n      ${failed.join('\n      ')}\n      output: ${html.replace(/\n/g, '⏎')}`);
  } else console.log(`PASS  ${name}`);
}
const has = (s) => (h) => h.includes(s);
const not = (s) => (h) => !h.includes(s);
const count = (re, n) => (h) => (h.match(re) ?? []).length === n;

check('default title per kind', ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'].map((k) => `> [!${k}]\n> body ${k}`).join('\n\n'), [
  ['five callouts', count(/<blockquote class="callout callout-/g, 5)],
  ['Korean default titles', (h) => ['참고', '팁', '중요', '주의', '경고'].every((t) => h.includes(`<p class="callout-title">${t}</p>`))],
  ['marker removed', not('[!')],
  ['body kept', has('<p>body NOTE</p>')],
]);
check('custom title', '> [!WARNING] 운영 서버에서는 실행하지 마세요\n> 실습 환경에서만 사용합니다.', [
  ['custom title', has('<p class="callout-title">운영 서버에서는 실행하지 마세요</p>')],
  ['body', has('<p>실습 환경에서만 사용합니다.</p>')],
  ['kind data attribute', has('data-callout="warning"')],
]);
check('lowercase marker, multiple paragraphs', '> [!tip]\n> 첫 문단 **강조**\n>\n> 둘째 문단', [
  ['tip callout', has('callout-tip')],
  ['first paragraph with inline markup', has('<p>첫 문단 <strong>강조</strong></p>')],
  ['second paragraph', has('<p>둘째 문단</p>')],
]);
check('marker on its own paragraph', '> [!NOTE]\n>\n> 본문', [
  ['no empty paragraph', not('<p></p>')],
  ['title then body', (h) => h.indexOf('callout-title') < h.indexOf('<p>본문</p>')],
]);
check('code block inside', '> [!IMPORTANT]\n> 설정 파일:\n>\n> ```bash\n> sudo systemctl restart nginx\n> ```', [
  ['callout', has('callout-important')],
  ['code kept inside', (h) => /<blockquote[^>]*>[\s\S]*<pre[\s\S]*systemctl restart nginx[\s\S]*<\/pre>[\s\S]*<\/blockquote>/.test(h)],
]);
check('list inside', '> [!CAUTION]\n> - 첫째\n> - 둘째', [
  ['callout', has('callout-caution')],
  ['list kept', (h) => /<ul>[\s\S]*<li>첫째<\/li>[\s\S]*<li>둘째<\/li>[\s\S]*<\/ul>/.test(h)],
]);
check('plain blockquote untouched', '> 그냥 인용문입니다.', [
  ['no callout class', not('callout')],
  ['plain blockquote', has('<blockquote>')],
]);
check('unknown kind untouched', '> [!FOO] 제목\n> 본문', [
  ['no callout class', not('callout')],
  ['text kept', has('[!FOO]')],
]);
check('marker later in text untouched', '> 본문 중간의 [!NOTE] 표기', [['no callout class', not('callout')]]);

console.log(failures ? `\n${failures} markdown test(s) FAILED` : '\nmarkdown rendering verified');
process.exit(failures ? 1 : 0);
