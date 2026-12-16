/**
 * MCP App (extension `io.modelcontextprotocol/ui`) for the `search` tool: hosts such as Open WebUI, Claude, ChatGPT
 * and VS Code show the hits as cards in the chat instead of only the text in the tool call block. The model keeps
 * getting the Markdown; the app reads `structuredContent` (format.ts). One self-contained HTML page without external
 * resources, so the host's default CSP is enough. Talks to the host with JSON-RPC over postMessage: `ui/initialize`,
 * `ui/notifications/initialized`, then `ui/notifications/tool-result`; links go through `ui/open-link`.
 */
export const SEARCH_APP_URI = 'ui://yacrag/search-results.html';
export const MCP_APP_MIME = 'text/html;profile=mcp-app';
/** Protocol version of the MCP Apps extension the page speaks. */
const APPS_PROTOCOL = '2026-01-26';

export const SEARCH_APP_HTML = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Treffer</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: var(--color-background-primary, #ffffff);
    --card: var(--color-background-secondary, #f6f8f8);
    --ink: var(--color-text-primary, #1b2423);
    --mute: var(--color-text-secondary, #5b6866);
    --line: var(--color-border-primary, #dde3e2);
    --accent: #00767a;
    --chip: #e3f1f1;
    --radius: var(--border-radius-md, 8px);
    --font: var(--font-sans, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif);
  }
  /* The scheme of the host's theme, so the frame gets no backdrop of the other scheme. */
  :root[data-theme="light"] { color-scheme: light; }
  :root[data-theme="dark"] {
    color-scheme: dark;
    --bg: var(--color-background-primary, #151c1b);
    --card: var(--color-background-secondary, #1d2625);
    --ink: var(--color-text-primary, #e7eeed);
    --mute: var(--color-text-secondary, #9fb0ae);
    --line: var(--color-border-primary, #2f3b3a);
    --accent: #5cc9c9;
    --chip: #233635;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; background: transparent; }
  body { font: 13px/1.45 var(--font); color: var(--ink); padding: 2px; }
  .head { color: var(--mute); margin: 0 0 8px; }
  .head b { color: var(--ink); font-weight: 600; }
  .hits { display: grid; gap: 8px; }
  .hit { background: var(--card); border: 1px solid var(--line); border-radius: var(--radius); padding: 10px 12px; }
  .top { display: flex; gap: 8px; align-items: baseline; }
  .n { flex: none; min-width: 22px; height: 20px; padding: 0 5px; border-radius: 10px; background: var(--chip);
       color: var(--accent); font-weight: 600; font-size: 12px; display: inline-grid; place-items: center; }
  .title { font-weight: 600; color: var(--accent); text-decoration: none; overflow-wrap: anywhere; }
  .title:hover, .orig:hover, .more:hover { text-decoration: underline; }
  .meta { color: var(--mute); font-size: 12px; margin: 3px 0 0 30px; overflow-wrap: anywhere; }
  .tags { display: flex; flex-wrap: wrap; gap: 4px; margin: 6px 0 0 30px; }
  .tag { background: var(--chip); color: var(--ink); border-radius: 999px; padding: 1px 8px; font-size: 11px; }
  .text { margin: 6px 0 0 30px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .text.clamp { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
  .foot { display: flex; gap: 12px; margin: 4px 0 0 30px; font-size: 12px; }
  .more, .orig { color: var(--accent); background: none; border: 0; padding: 0; font: inherit; cursor: pointer; text-decoration: none; }
  .empty, .err { color: var(--mute); padding: 6px 0; }
  .err { color: #b3261e; }
</style>
</head>
<body>
<div id="root" class="empty">…</div>
<script>
(function () {
  var L = {
    de: { hits: function (n, q) { return [n + ' Treffer für ', q]; },
          none: function (q) { return 'Keine Treffer für „' + q + '“.'; }, more: 'mehr', less: 'weniger',
          original: 'Original öffnen', asOf: 'Stand ' },
    en: { hits: function (n, q) { return [n + (n === 1 ? ' hit' : ' hits') + ' for ', q]; },
          none: function (q) { return 'No hits for “' + q + '”.'; }, more: 'more', less: 'less',
          original: 'Open original', asOf: 'as of ' }
  };
  var t = L.de;
  var root = document.getElementById('root');
  var seq = 0;
  var pending = {};
  var ready = false;

  function send(msg) { window.parent.postMessage(Object.assign({ jsonrpc: '2.0' }, msg), '*'); }
  /** A request to the host; \`timeoutMs\` = 0 waits as long as it takes. */
  function request(method, params, timeoutMs) {
    var id = ++seq;
    send({ id: id, method: method, params: params });
    return new Promise(function (resolve, reject) {
      pending[id] = { resolve: resolve, reject: reject };
      if (timeoutMs) setTimeout(function () { if (pending[id]) { delete pending[id]; reject(new Error('timeout')); } }, timeoutMs);
    });
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  var isHttp = function (u) { return typeof u === 'string' && /^https?:\\/\\//i.test(u); };

  /** Opens a link through the host; a host without ui/open-link gets a normal new tab. */
  function open(url) {
    if (!isHttp(url)) return;
    var fallback = function () { window.open(url, '_blank', 'noopener'); };
    if (!ready) return fallback();
    request('ui/open-link', { url: url }, 3000).catch(fallback);
  }
  function link(cls, text, url) {
    var a = el('a', cls, text);
    a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.addEventListener('click', function (e) { e.preventDefault(); open(url); });
    return a;
  }

  function render(result) {
    root.className = '';
    root.textContent = '';
    if (!result) return;
    var data = result.structuredContent;
    if (result.isError || !data || !Array.isArray(data.hits)) {
      var msg = (result.content || []).filter(function (c) { return c && c.type === 'text'; }).map(function (c) { return c.text; }).join('\\n');
      root.appendChild(el('div', result.isError ? 'err' : 'empty', msg || '–'));
      return resize();
    }
    if (!data.hits.length) {
      root.appendChild(el('div', 'empty', t.none(data.query || '')));
      return resize();
    }
    var head = el('p', 'head');
    var parts = t.hits(data.hits.length, data.query || '');
    head.appendChild(document.createTextNode(parts[0]));
    head.appendChild(el('b', null, '„' + parts[1] + '“'));
    root.appendChild(head);
    var list = el('div', 'hits');
    data.hits.forEach(function (h) {
      var card = el('div', 'hit');
      var top = el('div', 'top');
      top.appendChild(el('span', 'n', String(h.n)));
      top.appendChild(isHttp(h.link) ? link('title', h.title, h.link) : el('span', 'title', h.title));
      card.appendChild(top);
      var meta = [h.where, h.timestamp ? t.asOf + String(h.timestamp).slice(0, 10) : null].filter(Boolean).join(' · ');
      if (meta) card.appendChild(el('div', 'meta', meta));
      if (h.tags && h.tags.length) {
        var tags = el('div', 'tags');
        h.tags.slice(0, 8).forEach(function (x) { tags.appendChild(el('span', 'tag', x)); });
        card.appendChild(tags);
      }
      var text = el('div', 'text clamp', h.text || '');
      card.appendChild(text);
      var foot = el('div', 'foot');
      var more = el('button', 'more', t.more);
      more.type = 'button';
      more.addEventListener('click', function () {
        var open_ = text.classList.toggle('clamp');
        more.textContent = open_ ? t.more : t.less;
        resize();
      });
      foot.appendChild(more);
      if (isHttp(h.uri)) foot.appendChild(link('orig', t.original, h.uri));
      card.appendChild(foot);
      list.appendChild(card);
      // "more" only where the text is cut.
      requestAnimationFrame(function () { if (text.scrollHeight <= text.clientHeight + 1) more.style.display = 'none'; resize(); });
    });
    root.appendChild(list);
    resize();
  }

  var last = { w: 0, h: 0 };
  function resize() {
    requestAnimationFrame(function () {
      var html = document.documentElement;
      var prev = html.style.height;
      html.style.height = 'max-content';
      var h = Math.ceil(html.getBoundingClientRect().height);
      html.style.height = prev;
      var w = Math.ceil(window.innerWidth);
      if (w === last.w && h === last.h) return;
      last = { w: w, h: h };
      send({ method: 'ui/notifications/size-changed', params: { width: w, height: h } });
    });
  }
  if (window.ResizeObserver) new ResizeObserver(resize).observe(document.documentElement);

  function applyContext(ctx) {
    if (!ctx) return;
    if (ctx.theme === 'dark' || ctx.theme === 'light') document.documentElement.setAttribute('data-theme', ctx.theme);
    if (typeof ctx.locale === 'string') {
      t = /^en/i.test(ctx.locale) ? L.en : L.de;
      document.documentElement.lang = /^en/i.test(ctx.locale) ? 'en' : 'de';
    }
    var vars = ctx.styles && ctx.styles.variables;
    if (vars) Object.keys(vars).forEach(function (k) {
      if (/^--[a-z0-9-]+$/i.test(k) && typeof vars[k] === 'string') document.documentElement.style.setProperty(k, vars[k]);
    });
  }
  // Without host context, follow the system.
  if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)
    document.documentElement.setAttribute('data-theme', 'dark');

  var lastResult = null;
  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent) return;
    var m = ev.data;
    if (!m || m.jsonrpc !== '2.0') return;
    if (m.id != null && !m.method && pending[m.id]) {
      var p = pending[m.id];
      delete pending[m.id];
      return m.error ? p.reject(m.error) : p.resolve(m.result);
    }
    if (m.method === 'ui/notifications/tool-result') { lastResult = m.params; render(m.params); }
    else if (m.method === 'ui/notifications/host-context-changed') { applyContext(m.params); if (lastResult) render(lastResult); }
    else if (m.method === 'ui/resource-teardown' && m.id != null) send({ id: m.id, result: {} });
    else if (m.method === 'ping' && m.id != null) send({ id: m.id, result: {} });
  });

  request('ui/initialize', {
    appInfo: { name: 'yacrag-search', version: '1' },
    appCapabilities: {},
    protocolVersion: '${APPS_PROTOCOL}'
  }, 0).then(function (r) {
    applyContext(r && r.hostContext);
    ready = true;
    send({ method: 'ui/notifications/initialized', params: {} });
    if (lastResult) render(lastResult);
    resize();
  }).catch(function () { resize(); });
})();
</script>
</body>
</html>
`;
