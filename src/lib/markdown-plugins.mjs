/**
 * Sätteri hast plugins for post rendering.
 * - lazyImages: native lazy loading for post images.
 * - callouts: GitHub-style alerts (`> [!NOTE]`, TIP, IMPORTANT, WARNING, CAUTION; optional
 *   custom title after the marker) become styled callout boxes.
 * Raw HTML images inside posts (e.g. pre-rendered mermaid.ink diagrams) are left
 * untouched by design: trusted Markdown HTML is passed through as authored.
 */
export const lazyImages = {
  name: 'arc-lab-lazy-images',
  element: {
    filter: ['img'],
    visit(node, ctx) {
      if (node.properties?.loading == null) ctx.setProperty(node, 'loading', 'lazy');
      if (node.properties?.decoding == null) ctx.setProperty(node, 'decoding', 'async');
    },
  },
};

const CALLOUT_TITLES = { note: '참고', tip: '팁', important: '중요', warning: '주의', caution: '경고' };
const CALLOUT_MARKER = /^\[!(note|tip|important|warning|caution)\][ \t]*([^\n]*)\n?/i;

export const callouts = {
  name: 'arc-lab-callouts',
  element: {
    filter: ['blockquote'],
    visit(node, ctx) {
      const p = node.children.find((c) => c.type === 'element');
      if (!p || p.tagName !== 'p') return;
      const first = p.children[0];
      if (!first || first.type !== 'text') return;
      const m = CALLOUT_MARKER.exec(first.value);
      if (!m) return;
      const kind = m[1].toLowerCase();
      const rest = first.value.slice(m[0].length);
      ctx.setProperty(node, 'className', ['callout', `callout-${kind}`]);
      ctx.setProperty(node, 'dataCallout', kind);
      if (rest) ctx.setField(first, 'value', rest);
      else if (p.children.length === 1) ctx.removeNode(p);
      else ctx.removeNode(first);
      ctx.prependChild(node, {
        type: 'element',
        tagName: 'p',
        properties: { className: ['callout-title'] },
        children: [{ type: 'text', value: m[2].trim() || CALLOUT_TITLES[kind] }],
      });
    },
  },
};
