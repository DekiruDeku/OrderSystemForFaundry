// Собирает карточку для просмотрщика из шаблонов генератора карт (папка рулбука, cards/src).
// В папке рулбука ничего не меняется: шаблон открывается в безголовом Edge, слои снимаются по одному.
//
//   node make-card.mjs npc kirishima            обычная карта: одна картинка
//   node make-card.mjs npc andreas:pop          объёмная: фон, рамка, огоньки, персонаж, плашки отдельно
//   node make-card.mjs villain demons:pop       объёмная карта противника
//   node make-card.mjs weapon exp121            оружие и условности — только обычные
//   ... --out "C:/.../Data/order-cards"         куда положить (по умолчанию cards/ в модуле)
//   ... --src "D:/OrderRuleBookAndETC/cards/src"  где лежат шаблоны
//
// Нужны: Node 24, Edge или Chrome, Python с Pillow и numpy.
// Результат: <out>/<id>/meta.json и слои .webp. Эту папку и подхватывает модуль в Foundry.
//
// Персонаж в объёмной карте — один слой, вся фигура. В шаблоне он разрезан на две части (верх поверх рамки,
// низ под рамкой); здесь они собраны в одну, обрезанную по внутреннему краю рамки, с мягким краем.
// Особые настройки отдельных карт лежат в overrides.json (ключ «вид/id»).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : def; };
const positional = argv.filter((a, i) => !a.startsWith('--') && !(argv[i - 1] || '').startsWith('--'));
const [kind, ...items] = positional;
const PAGES = { npc: 'npc.html', villain: 'villain.html', weapon: 'item.html', cond: 'item.html' };
if (!PAGES[kind] || !items.length) {
  console.error('Использование: node make-card.mjs <npc|villain|weapon|cond> <id[:pop|:flat]> [...] [--out папка] [--src папка шаблонов]');
  process.exit(1);
}
const SRC = resolve(opt('src', process.env.ORDER_CARDS_SRC || 'D:/OrderRuleBookAndETC/cards/src'));
const OUT = resolve(opt('out', resolve(here, '..', '..', 'cards')));
const RAW = resolve(opt('raw', process.env.CARD_RAW_DIR || resolve(tmpdir(), 'order-card-layers')));
const PY = process.env.PYTHON || 'python';
const OVERRIDES = JSON.parse(readFileSync(resolve(here, 'overrides.json'), 'utf8'));
if (!existsSync(resolve(SRC, PAGES[kind]))) { console.error('Не найден шаблон', resolve(SRC, PAGES[kind])); process.exit(1); }

const bin = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find(existsSync);
if (!bin) { console.error('Нет Edge или Chrome'); process.exit(1); }

const py = (args, cwd) => {
  const r = spawnSync(PY, ['-I', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`python ${args[0]}: ${(r.stderr || r.stdout || '').slice(-600)}`);
};

const port = 9750 + Math.floor(Math.random() * 200);
const profile = resolve(RAW, `prof-${port}`);
mkdirSync(RAW, { recursive: true });
const proc = spawn(bin, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
  '--allow-file-access-from-files', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let wsUrl;
for (let i = 0; i < 60 && !wsUrl; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl;
  } catch { /* браузер ещё стартует */ }
  if (!wsUrl) await sleep(250);
}
if (!wsUrl) { console.error('DevTools не ответил'); proc.kill(); process.exit(1); }

const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0; const waiting = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
});
const cmd = (method, params = {}) => new Promise((res) => { const id = ++seq; waiting.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
const evalJs = async (expression) => {
  const r = await cmd('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 700));
  return r.result?.result?.value;
};
await cmd('Emulation.setDeviceMetricsOverride', { width: 2062, height: 2803, deviceScaleFactor: 1, mobile: false });
await cmd('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });

// Что за карта открыта: есть ли сцена и вырезка, где они лежат, цвет огоньков, место арта на холсте.
const PROBE = `(() => {
  const root = document.querySelector('.card');
  const kids = [...root.children];
  const byZ = (z) => kids.find((e) => e.style.zIndex === String(z) && (e.tagName === 'IMG' ? e : e.querySelector('img')));
  const imgOf = (e) => (!e ? null : e.tagName === 'IMG' ? e : e.querySelector('img'));
  const scene = imgOf(byZ(1)), cut = imgOf(byZ(6));
  const arc = root.querySelector('svg path[stroke-width="11"]');
  // сцена — это арт с персонажем из данных карты; фон-чертёж или город сценой не считаются
  const q = new URLSearchParams(location.search);
  const ch = (window.VILLAINS || window.NPC || {})[q.get('c')] || {};
  const A = ch.art && ch.art.pop && q.get('pop') === '1' ? { ...ch.art, ...ch.art.pop } : ch.art || {};
  return { scene: A.scene && scene ? scene.src : null, cut: cut ? cut.src : null, acc: arc ? arc.getAttribute('stroke') : null };
})()`;

// Раскладывает детей .card по группам слоёв (порядок z в шаблонах описан в cards/CLAUDE.md рулбука),
// собирает слой персонажа и слои огоньков. Выполняется в странице; CFG = { pop, feather, clip, hinge, light }.
const CLASSIFY = `(async () => {
  const root = document.querySelector('.card');
  const kind = location.pathname.includes('villain') ? 'villain' : location.pathname.includes('item') ? 'item' : 'npc';
  const q = new URLSearchParams(location.search);
  const ch = kind === 'villain' ? window.VILLAINS[q.get('c')] : kind === 'npc' ? window.NPC[q.get('c')]
    : (q.get('k') === 'cond' ? window.CONDS : window.WEAPONS)[q.get('c')];
  const groups = [];
  for (const el of [...root.children]) {
    const z = parseInt(el.style.zIndex || getComputedStyle(el).zIndex, 10) || 0;
    const src = el.getAttribute('src') || '';
    let g = 'misc';
    if (z === 1 || z === 2) g = 'bg';
    else if (z === 3) g = CFG.pop ? 'drop' : 'char';   // низ фигуры под рамкой: в объёме он входит в общий слой персонажа
    else if (z === 6) g = 'char';
    else if (z === 4) g = 'frame';
    else if (kind === 'npc') {
      if (z === 7) g = src.includes('name-plate') ? 'name' : 'role';
      else if (z === 8) g = el.textContent.trim() === ch.name ? 'name' : 'role';
      else if (z === 9) g = 'medal';
      else if (z === 11) g = 'socket';
    } else if (kind === 'villain') {
      if (z === 5) g = src.includes('plate-top') ? 'tplate' : 'panel';
      else if (z === 8) g = el.classList.contains('lore') ? 'panel' : el.querySelector('image') ? 'org' : 'title';
    }
    if (g === 'drop') { el.remove(); continue; }
    el.dataset.g = g;
    if (!groups.includes(g)) groups.push(g);
  }
  // выделенные слова описания: по ним просмотрщик ставит подсказки
  const terms = [...document.querySelectorAll('.lore b')].map((b) => ({
    text: b.textContent, rects: [...b.getClientRects()].map((r) => [r.x, r.y, r.width, r.height].map((v) => Math.round(v))),
  }));
  const data = kind === 'villain' ? { title: ch.title, lore: ch.lore, org: q.get('org') || ch.org || null }
    : kind === 'npc' ? { name: ch.name, role: ch.role, faction: ch.faction || null, rank: ch.rank, title: ch.title || null }
    : { title: ch.title, type: ch.type || null };
  let hinge = CFG.hinge;

  // Слой персонажа: вся фигура. Контур — зона шаблона над линией split (там фигура лежит поверх рамки
  // и выходит за неё) плюс всё окно рамки ниже. Край размыт внутрь: слой стоит перед рамкой, при наклоне
  // сдвигается, и прямой срез по краю рамки был бы заметен.
  const body = CFG.pop && root.querySelector('[data-g="char"]');
  if (body) {
    const n = (body.style.clipPath.match(/-?[\\d.]+px/g) || []).map(parseFloat);
    let pts = [];
    if (CFG.clip) for (let i = 0; i + 1 < CFG.clip.length; i += 2) pts.push([CFG.clip[i], CFG.clip[i + 1]]);
    else if (kind === 'npc') {
      const x0 = n[0], y0 = n[1], x1 = n[2], split = n[5];           // зона шаблона: x0 y0, x1 y0, x1 split, x0 split
      // внутренний край рамки: 148…1912 по бокам, 2690 снизу, нижние углы скошены. Контур шире на 12 px:
      // после размытия полупрозрачная граница приходится как раз на край рамки.
      pts = [[x0, y0], [x1, y0], [x1, split], [1924, split], [1924, 2633], [1868, 2680], [1770, 2700],
        [292, 2700], [194, 2680], [138, 2633], [138, split], [x0, split]];
    } else {
      // злодей без своей вырезки всей фигуры: контур шаблона как есть, фигура объёмна до линии split
      for (let i = 0; i + 1 < n.length; i += 2) pts.push([n[i], n[i + 1]]);
      hinge = hinge || Math.max(...pts.map((p) => p[1]));
    }
    hinge = hinge || 2700;
    body.style.clipPath = 'polygon(' + pts.map((p) => p[0] + 'px ' + p[1] + 'px').join(', ') + ')';
    if (CFG.feather > 0) {
      const P = pts.map(([x, y]) => [x <= 0 ? -200 : x >= 2062 ? 2262 : x, y <= 0 ? -200 : y]);   // у края холста не размывать
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2062" height="2803" viewBox="0 0 2062 2803"><defs>'
        + '<filter id="f" x="-300" y="-300" width="2662" height="3403" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation="' + CFG.feather + '"/>'
        + '<feComponentTransfer><feFuncA type="linear" slope="2" intercept="-1"/></feComponentTransfer></filter></defs>'
        + '<polygon points="' + P.map((p) => p.join(',')).join(' ') + '" fill="#fff" filter="url(#f)"/></svg>';
      const url = 'url("data:image/svg+xml;utf8,' + encodeURIComponent(svg) + '")';
      body.style.webkitMaskImage = url; body.style.maskImage = url;   // заменяет затухание к split из шаблона злодея
      body.style.webkitMaskRepeat = 'no-repeat'; body.style.maskRepeat = 'no-repeat';
      body.style.webkitMaskSize = '2062px 2803px'; body.style.maskSize = '2062px 2803px';
    } else { body.style.webkitMaskImage = 'none'; body.style.maskImage = 'none'; }
    data.hinge = hinge;
  }

  // Огоньки рамки отдельным слоем: те же пиксели, что шаблон перекрашивает в цвет фракции
  // (голубые вставки исходной рамки). Просмотрщик кладёт их поверх рамки со свечением.
  if (CFG.pop && CFG.light) {
    const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
    const rgb2hsv = (r, g, b) => {
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
      let h = 0;
      if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return [((h / 6) + 1) % 1, mx ? d / mx : 0, mx];
    };
    const hsv2rgb = (h, s, v) => {
      const i = Math.floor(h * 6) % 6, f = h * 6 - Math.floor(h * 6);
      const p = v * (1 - s), qq = v * (1 - f * s), t = v * (1 - (1 - f) * s);
      return [[v, t, p], [qq, v, p], [p, v, t], [p, qq, v], [t, p, v], [v, p, qq]][i];
    };
    const cv = document.createElement('canvas'); cv.width = 2062; cv.height = 2803;
    const cx = cv.getContext('2d');
    for (const f of ['frame-b.png', 'frame-a.png']) { const im = new Image(); im.src = '../psd/parts/' + f; await im.decode(); cx.drawImage(im, 0, 0); }
    const d = cx.getImageData(0, 0, 2062, 2803), a = d.data;
    const [th, ts, tv] = rgb2hsv(...hex2rgb(CFG.light));
    for (let i = 0; i < a.length; i += 4) {
      if (!a[i + 3]) continue;
      const [h, s, v] = rgb2hsv(a[i] / 255, a[i + 1] / 255, a[i + 2] / 255);
      if (h > 0.44 && h < 0.56 && s > 0.25 && v > 0.4) {
        const [r, g, b] = hsv2rgb(th, Math.min(1, s * ts / 0.75), v * (0.55 + 0.45 * tv));
        a[i] = r * 255; a[i + 1] = g * 255; a[i + 2] = b * 255;
      } else a[i + 3] = 0;
    }
    cx.putImageData(d, 0, 0);
    const im = document.createElement('img');
    im.className = 'L'; im.dataset.g = 'lights'; im.style.zIndex = 5; im.src = cv.toDataURL('image/png');
    root.appendChild(im); await im.decode();
    groups.push('lights');
    // огоньки медальона: четыре дуги цвета фракции
    const medal = root.querySelector('[data-g="medal"]');
    if (medal) {
      const m = medal.cloneNode(true);
      m.dataset.g = 'mlights';
      const light = CFG.light.toLowerCase();
      m.querySelectorAll('path, circle, rect, text, image').forEach((el) => {
        const keep = el.tagName === 'path' && (el.getAttribute('stroke') || '').toLowerCase() === light && el.getAttribute('stroke-width') === '11';
        if (!keep) el.remove();
      });
      root.appendChild(m);
      groups.push('mlights');
    }
  }

  const st = document.createElement('style');
  st.textContent = '.card[data-show] > [data-g]{visibility:hidden}' + groups.map((g) => '.card[data-show="' + g + '"] > [data-g="' + g + '"]{visibility:visible}').join('');
  document.head.appendChild(st);
  return { kind, groups, terms, data };
})()`;

const shot = async (file) => {
  const r = await cmd('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 2062, height: 2803, scale: 1 } });
  if (!r.result?.data) throw new Error('нет снимка ' + file);
  writeFileSync(file, Buffer.from(r.result.data, 'base64'));
};
// подмена картинки внутри одного из слоёв шаблона (по z-index) на файл
const swap = (z, file) => evalJs(`(async () => {
  const el = [...document.querySelector('.card').children].find((e) => e.style.zIndex === '${z}' && e.querySelector('img'));
  const im = el.querySelector('img');
  im.src = ${JSON.stringify(pathToFileURL(file).href)};
  await im.decode();
})()`);

const report = {};
let failed = 0;
for (const item of items) {
  const [id, variant] = item.split(':');
  const ov = OVERRIDES[`${kind}/${id}`] || {};
  const wantPop = variant === 'pop' && (kind === 'npc' || kind === 'villain');
  const out = variant === 'flat' && existsSync(resolve(OUT, id, 'meta.json')) ? `${id}-flat` : id;
  const dir = resolve(RAW, out);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  try {
    const q = kind === 'weapon' || kind === 'cond' ? `?k=${kind}&c=${id}&pop=0` : `?c=${id}&pop=${wantPop ? 1 : 0}${ov.query || ''}`;
    await cmd('Page.navigate', { url: pathToFileURL(resolve(SRC, PAGES[kind])).href + q });
    let ready = false;
    for (let i = 0; i < 200 && !ready; i++) { await sleep(150); ready = (await evalJs('document.title')) === 'READY'; }
    if (!ready) throw new Error('шаблон не дошёл до READY (нет такой карты?)');

    const probe = await evalJs(PROBE);
    const pop = wantPop && !!probe.cut;                 // объём возможен только с вырезкой персонажа
    const notes = [];
    if (wantPop && !pop) notes.push('у карты нет вырезки персонажа — собрана обычной');
    if (pop) {
      let cutFile = fileURLToPath(probe.cut);
      // своя вырезка всей фигуры (у злодеев шаблон вырезает только верх)
      if (ov.darkkey) {
        cutFile = resolve(RAW, `${out}-cut.png`);
        py([resolve(SRC, '..', 'tools', 'darkkey.py'), ov.darkkey.art, ...ov.darkkey.args, '--out', cutFile], resolve(SRC, '..'));
        await swap('6', cutFile);
        notes.push('вырезка всей фигуры');
      }
      // фон без персонажа: иначе при наклоне из-под фигуры выглядывает её двойник
      if (probe.scene) {
        const clean = resolve(RAW, `${out}-clean.png`);
        const until = ov.until ? ['--until', ov.until.join(',')] : [];
        py([resolve(here, 'clean_scene.py'), fileURLToPath(probe.scene), cutFile, clean, ...until]);
        await swap('1', clean);
        notes.push('фон без персонажа');
      }
    }
    const light = ov.light || probe.acc || (kind === 'villain' ? '#ff2448' : null);
    const cfg = { pop, feather: ov.feather ?? (kind === 'villain' ? 26 : 14), clip: ov.clip || null, hinge: ov.hinge || 0, light };
    const info = await evalJs(`(() => { const CFG = ${JSON.stringify(cfg)}; return ${CLASSIFY}; })()`);
    await sleep(250);
    await shot(resolve(dir, 'full.png'));
    if (pop) {
      for (const g of info.groups) {
        await evalJs(`document.querySelector('.card').dataset.show = ${JSON.stringify(g)}`);
        await sleep(120);
        await shot(resolve(dir, g + '.png'));
      }
    }
    report[out] = { ...info, kind, mode: pop ? 'pop' : 'flat', canvas: [2062, 2803], accent: light };
    console.log(`OK ${out}: ${pop ? info.groups.join(', ') : 'одна картинка'}${notes.length ? ' [' + notes.join('; ') + ']' : ''} (${Date.now() - t0} ms)`);
  } catch (e) {
    failed++;
    console.error(`ERR ${item}: ${e.message}`);
  }
}
writeFileSync(resolve(RAW, 'report.json'), JSON.stringify(report, null, 1));

ws.close();
// Закрываем только свой безголовый Edge (у него профиль prof-<порт>), браузер пользователя не трогаем.
try {
  const ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const bws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((r) => bws.addEventListener('open', r, { once: true }));
  bws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
  await sleep(1000);
} catch { /* уже закрыт */ }
if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
else proc.kill();
await sleep(1200);
try { rmSync(profile, { recursive: true, force: true }); } catch { /* профиль занят — не страшно */ }

if (Object.keys(report).length) {
  mkdirSync(OUT, { recursive: true });
  const r = spawnSync(PY, ['-I', resolve(here, 'pack_layers.py'), RAW, OUT], { encoding: 'utf8' });
  process.stdout.write(r.stdout || '');
  if (r.status !== 0) { console.error(r.stderr); process.exit(1); }
  console.log('Готово:', OUT);
}
process.exit(failed ? 1 : 0);
