# ARC LAB — 기록하는 개발자

Personal engineering blog of MQ, published at <https://mingyu2.github.io/>.
A static [Astro](https://astro.build) site with the ARC LAB workstation design (dark "Deep Space" / light "Mist Paper").

The site was migrated from Jekyll + Minimal Mistakes; see [MIGRATION.md](MIGRATION.md) for the
audit, URL-compatibility rules, deployment and rollback procedure.

## Commands

| Command | Purpose |
| --- | --- |
| `npm ci` | Install exact dependency versions from `package-lock.json` (Node ≥ 22.23, see `.nvmrc`) |
| `npm run dev` | Dev server at <http://localhost:4321> (full-text search needs a production build) |
| `npm run build` | Static build to `dist/` and Pagefind search index (`dist/pagefind/`) |
| `npm run preview` | Serve the production build locally |
| `npm run check` | `astro check` (TypeScript + template diagnostics) |
| `npm run verify` | Runs `verify:site`, `verify:migration`, `test:experiments` and `test:markdown` (used by CI after the build) |
| `npm run test:markdown` | Rendering tests for the post Markdown plugins (callouts) on fixtures |
| `npm run verify:site` | Current content + built site: taxonomy, historical URLs, pages, comments mapping, feed/sitemap, links, module statistics |
| `npm run verify:migration` | Frozen Jekyll → Astro baseline (Git commits in `migration/baseline.json`); never blocks later edits |
| `npm run migrate -- --check` | Re-run the migration in memory and compare with the baseline migration commit |

## Writing a post

Create `src/content/posts/<any-folder>/YYYY-MM-DD-<slug>.md`:

```markdown
---
title: "제목"
excerpt: "목록에 보일 요약 (선택)"
module: infrastructure        # required — primary knowledge module
submodule: containers         # required — must belong to the module
tags:
  - docker
# series:                     # optional — only for posts in a defined series
#   id: web-server-lab
#   order: 20
---

본문 (CommonMark + GFM). 코드 블록은 빌드 시 Shiki로 하이라이트됩니다.
```

- **Classification** (`module`, `submodule`, `series`) is defined in `src/data/taxonomy.ts`. The build fails
  with a message listing the valid IDs if a value is missing or does not belong to its module.

  | module | submodules |
  | --- | --- |
  | `security` | `web-security`, `wargame`, `security-lab`, `system-security`, `network-security` |
  | `infrastructure` | `linux`, `windows-wsl`, `containers`, `virtualization`, `networking`, `system-administration` |
  | `development` | `web-backend`, `desktop-apps`, `developer-tools`, `programming-languages` |
  | `ai` | `llm-agents`, `local-ai`, `gpu-npu`, `machine-learning` |
  | `computer-science` | `algorithms`, `computer-architecture`, `operating-systems`, `math-theory` |
  | `notes` | `blog`, `learning-notes`, `retrospectives`, `technical-documentation` |

  Choose by the article's main purpose, not by keywords it mentions. Empty modules stay hidden until
  they have a post. To add a submodule or a series, edit only `taxonomy.ts` (series also need a title
  and description there; `series.order` must be unique within the series).
- **Tags** are free-form technical keywords, independent of the module.
- **`categories`** is historical metadata from the Jekyll site. It is not needed for new posts, but if
  present it still feeds the URL rule below.
- **URL**: `/:categories/:slug/` (categories lowercased; no categories → `/:slug/`), e.g. `/<slug>/`.
  Set `legacyPath: "/custom/path/"` to choose a URL explicitly. The module never affects URLs.
  Migrated posts already record their historical `legacyPath` — do not change it (`verify:site` fails).
- `date` defaults to the file-name date. `last_modified_at` is shown as the update date when later.
- Raw HTML is passed through as authored (trusted content), e.g. GitHub Gist `<script>` embeds.
- Callouts use GitHub alert syntax: a blockquote starting with `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`,
  `[!WARNING]` or `[!CAUTION]` (text after the marker on the same line replaces the default title).
  ```markdown
  > [!WARNING] 운영 서버에서는 실행하지 마세요
  > 실습 환경에서만 사용합니다.
  ```
- In the reader, code blocks longer than 30 lines start collapsed (expand button; browser find and
  printing reveal them), overflowing code gets a line-wrap toggle, wide tables show a scroll hint, and
  images open in a viewer (fit / original size / zoom). Readers can set font size, line height, code
  wrapping and long-code collapsing under "읽기 설정" (saved in the browser).

## Project structure

```
src/
  content/posts/        Markdown posts (migrated 1:1 from _posts/, same folder and file names)
  content.config.ts     Content collection schema
  pages/                Routes: index, posts/, page[num] (legacy pagination), categories/ (Knowledge Modules), tags/,
                        projects/, lab/, about/, [...slug] (articles at legacy URLs),
                        feed.xml, sitemap.xml, search-index.json, 404
  layouts/              BaseLayout (head, header, footer, search), ArticleLayout (reader)
  components/           hud/ navigation/ blog/ projects/ lab/
  scripts/              Small client modules (theme, search palette, archive filters, reader, lab)
  styles/               tokens.css (theme tokens), global/hud/typography/animations.css
  data/                 taxonomy.ts (modules, submodules, series), projects.ts, experiments.ts
  lib/                  posts.ts (collection, ordering, taxonomy), site.ts, Shiki/Markdown plugins
public/                 Static files (robots.txt, favicon, Google verification); experiments/ for standalone lab apps
scripts/                migrate-jekyll.mjs, lib/markdown-compat.mjs, verify-site.mjs, verify-migration.mjs, test-experiments.mjs
migration/              baseline.json (frozen migration commits), inventory.json (legacy ↔ migrated mapping),
                        legacy-urls.txt (pre-migration live sitemap), optional retired-urls.txt
```

## Experiment Lab

`/lab/` is a catalog and launcher: it never runs an experiment itself. Experiments open on their own
pages, so heavy runtimes (Three.js, WebGL, WASM, physics engines, large textures) load only when one is
launched. The catalog is built once at build time (`src/lib/experiments.ts`) and also feeds the
dashboard and the Ctrl/Cmd+K palette.

### Add a standalone experiment (no code changes)

```
public/experiments/physics/new-simulation/index.html
```

Rebuild (`npm run build`). The experiment appears in the **Physics** group, launches at
`/experiments/physics/new-simulation/`, and shows up in the command palette.

### Discovery rules

- A folder containing `index.html` **or** `experiment.json` is an **experiment**. Everything inside it
  (assets, nested folders, extra HTML pages) belongs to that experiment and is not scanned further.
- A folder that contains experiments below it is a **group**. Groups nest
  (`physics/mechanics/pendulum/` → Physics › Mechanics). Experiments with the same parent share one card.
- A folder directly under `public/experiments/` with an entry point is a **standalone** root card.
- Ignored: hidden (`.x`) and `_x` folders, empty folders, loose files, and resource folders
  (`assets`, `images`, `img`, `textures`, `fonts`, `shaders`, `scripts`, `js`, `css`, `wasm`, `media`,
  `audio`, `models`, `data`, `lib`, `vendor`, …; see `RESOURCE_DIRS` in `src/lib/experiment-discovery.ts`).
- IDs are folder paths (`web-security/xss`), so equal folder names in different groups never collide.
  Ordering: `order` (default 1000), then folder name.
- Use relative asset paths inside the experiment (`./assets/engine.js`). Files are served as-is from
  `public/experiments/` and not copied anywhere else.

### Optional metadata

`experiment.json` (all fields optional):

```json
{
  "title": "SQL Injection Simulator",
  "description": "교육용 웹 보안 시뮬레이션",
  "version": "1.0.0",
  "tags": ["Security", "JavaScript"],
  "status": "available",
  "entry": "index.html",
  "order": 10,
  "thumbnail": "assets/thumb.png",
  "requiresCrossOriginIsolation": false
}
```

Without it, the title comes from the folder name (`rigid-body` → "Rigid Body"), the entry is
`index.html`, and nothing else is invented. `entry` and `thumbnail` must be relative paths inside the
experiment folder (no URLs, absolute paths or `..`). Unknown fields, wrong types, unsafe paths and a
missing entry for an `available` experiment fail the build with the file name and the reason.

`group.json` in a group folder (optional): `title`, `description`, `order`, `icon`
(`folder`, `shield`, `atom`, `cube`, `flask`, `cpu`, `globe`, `terminal`).

### Status

| status | catalog | launch |
| --- | --- | --- |
| `available` (default when the entry exists) | AVAILABLE | LAUNCH (current tab) + 새 탭 (new tab) |
| `in-development` | IN DEVELOPMENT | none |
| `planned` (default when there is no entry) | PLANNED | none |

### Astro tools and planned ideas

Tools built as Astro pages (e.g. `src/pages/lab/payload-inspector/`) and ideas without files are
registered in `src/data/experiments.ts` with a catalog `path`. If a folder with the same path is added
later under `public/experiments/`, the folder wins and the entry keeps its registered code; there is
no duplicate. The old `/lab/#payload-inspector` link forwards to `/lab/payload-inspector/`.

### Update Geul Web

After updating Geul Web, build it in its project directory, then run `npm run sync:geul-web`
in this repository to copy the latest build into `public/experiments/geul-web/`. The sync
script uses `/home/nix/share/ai-prj/geul-web` by default. Set `GEUL_WEB_DIR` to use another
checkout. Finish with `npm run build` here. The sync updates the experiment version and
keeps its catalog metadata.

### Update EXIF·HUD (사진분석)

After changing 사진분석, run `npm run build` in its project directory, then
`npm run sync:exif-hud` here (or `npm run sync:exif-hud -- --build` to build and sync in one
step). The script copies its `dist/` into `public/experiments/exif-hud/` without source maps,
checks that the build uses relative URLs and contains every precached file, warns when sources
are newer than `dist/`, keeps the catalog metadata and updates its version. It uses
`/home/nix/share/ai-prj/사진분석` by default; set `EXIF_HUD_DIR` for another checkout.
Finish with `npm run build` here.

### Update LAB-03 WASM Hash

After changing lab-03-hash, run `npm run build` in its project directory, then
`npm run sync:wasm-hash` here (or `npm run sync:wasm-hash -- --build` to build and sync in one
step). The script copies its `dist/` into `public/experiments/wasm-hash/` without source maps,
checks that the build uses relative URLs, warns when sources are newer than `dist/`, keeps the
catalog metadata and updates its version. The folder name matches the `wasm-hash` entry in
`src/data/experiments.ts`, so the card keeps its `LAB-03` code. It uses
`/home/nix/share/ai-prj/lab-03-hash` by default; set `WASM_HASH_DIR` for another checkout.
Finish with `npm run build` here.

### Update Audio to Text (음성 텍스트 변환)

After changing audio2text, run `npm run sync:audio-to-text` here. The app needs an absolute Vite
base, so its own `dist/` (base `/`) cannot be copied; the script builds it with
`VITE_BASE=/experiments/audio-to-text/` directly into `public/experiments/audio-to-text/` and leaves
the project's `dist/` untouched. It checks the asset URLs and the files precached by the service
worker, and keeps the catalog metadata. AI models are not included: the browser downloads them from
jsDelivr and Hugging Face on first use. It uses `/home/nix/share/ai-prj/audio2text` by default; set
`AUDIO_TO_TEXT_DIR` for another checkout. Finish with `npm run build` here.

### Update QR Web (QR 코드 읽기·만들기)

After changing qr-web, run `npm run build` in its project directory, then `npm run sync:qr-web`
here (or `npm run sync:qr-web -- --build` to build and sync in one step). The script copies its
`dist/` into `public/experiments/qr-web/` without source maps and the `_headers` file (GitHub Pages
ignores it), checks that the build uses relative URLs, warns when sources are newer than `dist/`,
keeps the catalog metadata and updates its version. It uses `/home/nix/share/ai-prj/qr-web` by
default; set `QR_WEB_DIR` for another checkout. Finish with `npm run build` here.

### GitHub Pages limits

Plain WebAssembly works. Features that need cross-origin isolation (`SharedArrayBuffer`, WASM threads)
need COOP/COEP headers that GitHub Pages cannot send. Mark such experiments
`"requiresCrossOriginIsolation": true`; they are listed but not offered as launchable.

`npm run test:experiments` runs the discovery regression tests (also part of `npm run verify`).

## License

`LICENSE` is the MIT license carried over from the Minimal Mistakes theme repository this site was
originally based on. Blog post content is the author's own.
