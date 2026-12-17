// Apache-2.0. Volatile draft state. The exported report excludes user inputs.
import {planPrefixes, selectContext} from './prompt.mjs';
import {packLengths} from './pack.mjs';
import {certifyPacking} from './packing-proof.mjs';
import {planLanes} from './lanes.mjs';
import {packingSample} from './packing-sample.mjs';

const get = id => document.getElementById(id);
const text = (id, value) => { get(id).textContent = value; };
const fmt = n => n.toLocaleString('en-US');
const percent = r => (100*r).toFixed(1).replace(/\.0$/, '') + '%';
const tabs = [...document.querySelectorAll('[role=tab]')];
const methods = {
  prefix: {
    rows: '8 9 2 4 5 6\n2 3 4 6 7\n8 9 2 4 7 8\n2 3 4 6 9\n8 9 2 4 5 3\n2 3 4 6 3 2',
    limit: 2, min: 1, max: 1000000, label: 'Prompt tokens',
    help: 'Enter one prompt per line using synthetic integer token IDs separated by spaces, or paste a JSON array of arrays.',
    parameter: 'Cache block size',
    units: 'Tokens per block. A shared beginning counts only in complete blocks.',
    title: 'Prompt order', views: ['Original', 'Planned'],
    assumptions: 'Each prompt can reuse only the beginning of the previous one. Reorder independent prompts within one trusted cache partition. The tokenizer, model and cache settings must match.',
    calculate: prefixes
  },
  pack: {
    rows: '11 10 9 7 6 5 4 4 3 2 2', limit: 16, min: 1, max: 1000000,
    label: 'Example lengths',
    help: 'Enter one positive token count per example. Separate counts with spaces or commas, or paste a flat JSON array.',
    parameter: 'Window capacity',
    units: 'Usable tokens in each window. Include separators in the example lengths.',
    title: 'Window fill', views: ['Next fit', 'Packed'],
    assumptions: 'Next fit fills a window in arrival order and opens a new one when the next example will not fit. Best-fit decreasing keeps examples intact but can change their order. Verify attention masks and example boundaries in your runtime.',
    calculate: packing
  },
  context: {
    rows: '4 0 1\n6 8 0\n5 7 0\n5 7 0\n3 1 0', limit: 14, min: 0, max: 65536,
    label: 'Context blocks',
    help: 'Use three numbers per line for tokens, utility points and a required flag (1 or 0). JSON arrays of triples also work.',
    parameter: 'Token budget',
    units: 'Available tokens after reserving space for the response and other overhead.',
    title: 'Block selection', views: ['Utility', 'Tokens'],
    assumptions: 'The planner maximizes your utility scores while preserving required blocks. Ties favor fewer tokens. Review any omitted content before using a plan. Scores do not predict answer quality.',
    calculate: context
  }
};

const drafts = {};
let active, report;
const rows = get('rows'), limit = get('limit'), proof = get('proof');
function example(id) {
  const source = methods[id];
  return {rows: source.rows, limit: String(source.limit), planned: true};
}
function parse(raw) {
  if (!raw.trim()) throw Error('Add at least one row to begin.');
  if (raw.length > 160000) throw Error('Use a smaller sample of up to 160,000 characters.');
  let data;
  if (raw.trimStart().startsWith('[')) {
    try { data = JSON.parse(raw); }
    catch { throw Error('Check the JSON brackets and commas.'); }
  } else {
    const chunks = active === 'pack' ? [raw.trim()] : raw.trim().split(/\r?\n/).filter(s => s.trim());
    data = chunks.map((s, i) => {
      const parts = s.trim().split(/\s*,\s*|\s+/);
      if (!parts.every(v => /^\d+$/.test(v))) throw Error('Use nonnegative whole numbers on row ' + (i + 1) + '.');
      return parts.map(Number);
    });
    if (active === 'pack') data = data[0];
  }
  const max = active === 'pack' ? 4096 : 128;
  if (!Array.isArray(data) || !data.length || data.length > max)
    throw Error('Enter 1 to ' + fmt(max) + (active === 'pack' ? ' lengths.' : ' rows.'));
  return data;
}
function prefixes(input, size, planned) {
  if (input.some(row => !Array.isArray(row) || !row.length || row.length > 512))
    throw Error('Use 1 to 512 integer token IDs in each prompt.');
  const result = planPrefixes(input, size);
  const workers = Number(get('workers').value);
  const pool = planLanes(input, {workers, blockSize:size});
  result.pool = pool;
  const view = planned ? result.planned : result.original;
  const before = result.original.prefillTokens, after = result.planned.prefillTokens;
  const max = Math.max(...input.map(row => row.length));
  const order = planned ? result.order : input.map((_, i) => i);
  return {
    result, number: result.fewerPrefillTokens, unit: result.fewerPrefillTokens === 1 ? 'fewer prefill token' : 'fewer prefill tokens',
    detail: fmt(before) + ' originally, ' + fmt(after) + ' planned on one worker · ' + percent((before - after) / before) + ' reduction',
    legend: [['gold', 'Reused'], ['blue', 'New tokens']],
    bars: order.map((i, pos) => {
      const hit = view.reuse[pos], n = input[i].length;
      return ['P' + (i + 1), max, [[hit, 'gold'], [n - hit, 'blue']], hit + ' / ' + n, 'tokens reused'];
    }),
    note: fmt(view.reused) + ' of ' + fmt(result.totalTokens) + ' tokens reused in this order with one worker. ' +
      fmt(result.fewerAttentionPairs) + ' fewer modeled attention pairs in the single-worker plan.'
  };
}
function packing(input, capacity, planned) {
  const result = packLengths(input, capacity);
  const raw = proof.value.trim();
  let certificate = null;
  try {
    if (raw) {
      if (raw.length > 160000) throw Error('The weight certificate is too long.');
      try { certificate = JSON.parse(raw); } catch { throw Error('Check the weight certificate JSON.'); }
      if (!certificate) throw Error('Enter a certificate object or clear the field.');
    }
    result.bounds = certifyPacking(input, capacity, result, certificate);
  } catch (error) {
    get('weights').open = true;
    proof.setAttribute('aria-invalid', 'true');
    throw error;
  }
  if (certificate) {
    // Do not export arbitrary extra metadata from pasted JSON.
    result.certificate = {capacity, steps: certificate.steps};
  }
  const bounds = result.bounds;
  const verdict = bounds.optimal
    ? 'Minimum proven at ' + fmt(bounds.windows) + (bounds.windows === 1 ? ' window.' : ' windows.')
    : 'At least ' + fmt(bounds.lowerBound) + (bounds.lowerBound === 1 ? ' window is' : ' windows are') +
      ' necessary. Optimality remains open.';
  const weight = bounds.weight ? ' Total weight ' + fmt(bounds.weight.total) +
    ' at ' + fmt(bounds.weight.limit) + ' per window.' : '';
  const n = input.length, count = result.binCount;
  const baseline = [];
  let free = 0;
  for (let i = 0; i < n; i++) {
    if (input[i] > free) { baseline.push([]); free = capacity; }
    baseline.at(-1).push(i);
    free -= input[i];
  }
  const windows = planned ? result.bins : baseline;
  const before = capacity * baseline.length;
  const delta = baseline.length - count;
  result.nextFit = {binCount:baseline.length, paddingTokens:before-result.totalTokens};
  return {
    result, number: Math.abs(delta), unit: (delta < 0 ? 'more' : 'fewer') + (Math.abs(delta) === 1 ? ' window' : ' windows'),
    detail: fmt(baseline.length) + ' by next fit, ' + fmt(count) + ' packed · ' + percent(result.utilization) + ' utilization',
    legend: [['gold','Example'],['blue','Next example'],['ghost','Padding']],
    bars: windows.map((ids, i) => {
      const used = ids.reduce((sum, id) => sum + input[id], 0);
      const segments = ids.map((id, j) => [input[id], j % 2 ? 'blue' : 'gold']);
      segments.push([capacity - used, 'ghost']);
      return ['W' + (i + 1), capacity, segments, fmt(used), 'tokens from rows ' + ids.map(n => n + 1).join(', ')];
    }),
    note: fmt(before - result.totalTokens) + ' padding tokens by next fit, ' + fmt(result.paddingTokens) +
      ' packed. Assignment verified. ' + verdict + weight
  };
}
function context(input, budget, byTokens) {
  const blocks = input.map((row, i) => {
    if (!Array.isArray(row) || row.length !== 3 || ![0, 1].includes(row[2]))
      throw Error('Check row ' + (i + 1) + '. Enter tokens, utility and a required flag of 1 or 0.');
    return {tokens:row[0], utility:row[1], required:row[2] === 1};
  });
  const result = selectContext(blocks, budget);
  const selected = new Set(result.selected);
  const metric = byTokens ? 'tokens' : 'utility';
  const max = Math.max(1, ...blocks.map(b => b[metric]));
  return {
    result, number: result.used, unit: 'of ' + fmt(budget) + ' tokens used',
    detail: fmt(result.selected.length) + ' of ' + fmt(blocks.length) + ' blocks kept · ' +
      fmt(result.utility) + ' utility points · ' + fmt(result.available) + ' tokens left',
    legend: [['gold','Required'], ['blue','Kept'], ['rose','Omitted']],
    bars: blocks.map((b, i) => {
      const keep = selected.has(i);
      const name = b.required ? 'required' : keep ? 'kept' : 'omitted';
      return ['B' + (i + 1), max, [[b[metric], b.required ? 'gold' : keep ? 'blue' : 'rose']],
        fmt(b[metric]), metric + ', ' + name];
    }),
    note: result.reviewRequired ? 'Review omitted blocks ' + result.omitted.map(i => i + 1).join(', ') +
      '. The full input has ' + fmt(result.totalTokens) + ' tokens.' : 'All blocks are included.'
  };
}

function el(tag, words, cls) {
  const item = document.createElement(tag);
  if (words != null) item.textContent = words;
  if (cls) item.className = cls;
  return item;
}
function strip(segments, max) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 480 18');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  let offset = 0;
  function rect(width, cls) {
    const box = document.createElementNS(ns, 'rect');
    box.setAttribute('width', String(width));
    box.setAttribute('height', '18');
    box.setAttribute('x', String(offset));
    box.setAttribute('rx', String(Math.min(4, width / 2)));
    if (cls) box.setAttribute('class', cls);
    svg.append(box);
  }
  rect(480);
  // Aggregate only the drawing for extremely fragmented windows.
  if (segments.length > 129) {
    const last = segments.at(-1);
    segments = [[max - last[0], 'gold'], last];
  }
  for (const [n, cls] of segments) {
    if (!n) continue;
    const w = 480 * n / max;
    rect(w, cls);
    offset += w;
  }
  return svg;
}
function render() {
  const spec = methods[active], draft = drafts[active];
  draft.rows = rows.value;
  draft.limit = limit.value;
  get('planned').setAttribute('aria-pressed', String(draft.planned));
  get('baseline').setAttribute('aria-pressed', String(!draft.planned));
  get('less').disabled = limit.valueAsNumber <= spec.min;
  get('more').disabled = limit.valueAsNumber >= spec.max;
  report = null;
  get('save').disabled = true;
  get('parallel').hidden = true;
  text('worker-detail','');
  get('bars').replaceChildren();
  get('legend').replaceChildren();
  for (const id of ['headline','unit','detail','json','note','error']) text(id, '');
  rows.removeAttribute('aria-invalid');
  limit.removeAttribute('aria-invalid');
  proof.removeAttribute('aria-invalid');
  try {
    const amount = limit.valueAsNumber;
    if (!Number.isSafeInteger(amount) || amount < spec.min || amount > spec.max) {
      limit.setAttribute('aria-invalid', 'true');
      throw Error('Choose a whole number from ' + fmt(spec.min) + ' to ' + fmt(spec.max) + '.');
    }
    const view = spec.calculate(parse(rows.value), amount, draft.planned);
    if (active === 'prefix' && view.result.pool.workers > 1) {
      const {lanes, peak, total, extra} = view.result.pool;
      get('parallel').hidden = false;
      text('worker-detail', fmt(lanes.length) + (lanes.length === 1 ? ' worker used. ' : ' workers used. ') +
        'Busiest worker ' + fmt(peak.prefillTokens) + ' prefill tokens. Total ' + fmt(total.prefillTokens) +
        ', including ' + fmt(extra.prefillTokens) + ' repeated across workers. No timing estimate.');
    }
    text('headline', fmt(view.number));
    text('unit', view.unit);
    text('detail', view.detail);
    for (const [color, label] of view.legend) {
      const group = el('span', null, 'key');
      group.append(el('i', null, color), label);
      get('legend').append(group);
    }
    const wide = view.bars.some(row => row[3].length > 7);
    for (const [label, max, parts, value, hint] of view.bars.slice(0,8)) {
      const line = el('li');
      const number = el('span', value, wide ? 'long' : '');
      number.append(el('span', ' ' + hint, 'sr'));
      line.title = label + ' · ' + value + ' ' + hint;
      line.append(el('span', label), strip(parts, max), number);
      get('bars').append(line);
    }
    const more = view.bars.length > 8 ? 'Showing 8 of ' + fmt(view.bars.length) + '. ' : '';
    text('note', more + view.note);
    report = {format:'darby-plan/1', method:active, modeled:true, rowBase:0, assumption:spec.assumptions, plan:view.result};
    text('json', JSON.stringify(report, null, 2));
    get('save').disabled = false;
  } catch (e) {
    if (!limit.hasAttribute('aria-invalid') && !proof.hasAttribute('aria-invalid')) rows.setAttribute('aria-invalid', 'true');
    text('headline', '—');
    text('unit', 'Check the inputs');
    text('error', e.message);
  }
}
function activate(id) {
  active = id;
  get('certification').hidden = id !== 'pack';
  get('pool').hidden = id !== 'prefix';
  for (const tab of tabs) {
    tab.setAttribute('aria-selected', String(tab.id === id));
    tab.tabIndex = tab.id === id ? 0 : -1;
  }
  get('desk').setAttribute('aria-labelledby', id);
  const spec = methods[id], draft = drafts[id] ??= example(id);
  text('rows-label', spec.label);
  text('help', spec.help);
  text('limit-label', spec.parameter);
  text('units', spec.units);
  text('plot-title', spec.title);
  text('baseline', spec.views[0]);
  text('planned', spec.views[1]);
  text('assumption', spec.assumptions);
  rows.value = draft.rows;
  limit.min = String(spec.min);
  limit.max = String(spec.max);
  limit.value = draft.limit;
  render();
}
for (const [i, tab] of tabs.entries()) {
  tab.addEventListener('click', () => activate(tab.id));
  tab.addEventListener('keydown', event => {
    const target = {ArrowRight:(i + 1) % tabs.length, ArrowLeft:(i + tabs.length - 1) % tabs.length,
      Home:0, End:tabs.length - 1}[event.key];
    if (!Number.isInteger(target)) return;
    event.preventDefault();
    tabs[target].focus();
    activate(tabs[target].id);
  });
}
get('workers').addEventListener('change', render);
for (const item of [rows, limit, proof]) item.addEventListener('input', render);
for (const [id, delta] of [['less', -1], ['more', 1]]) {
  get(id).addEventListener('click', () => {
    const spec=methods[active], n=limit.valueAsNumber;
    limit.value = String(Number.isSafeInteger(n) ? Math.min(spec.max, Math.max(spec.min, n + delta)) : spec.limit);
    render();
  });
}
get('reset').addEventListener('click', () => {
  if (active === 'prefix') get('workers').value = '1';
  if (active === 'pack') {
    proof.value = '';
    get('weights').open = false;
  }
  drafts[active] = example(active);
  activate(active);
});
get('sample').addEventListener('click', () => {
  const sample = packingSample();
  drafts.pack = {rows: sample.lengths.join(' '), limit: String(sample.capacity), planned: true};
  proof.value = JSON.stringify(sample.certificate);
  get('weights').open = true;
  activate('pack');
});
get('clear').addEventListener('click', () => { proof.value = ''; render(); });
for (const id of ['baseline', 'planned']) {
  get(id).addEventListener('click', () => {drafts[active].planned = id === 'planned'; render();});
}
get('save').addEventListener('click', () => {
  if (!report) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)+'\n'], {type:'application/json'}));
  const a = el('a');
  a.href = url;
  a.download = 'darby-' + report.method + '-plan.json';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
});
activate('prefix');
get('boot').hidden = true;
get('lab').hidden = false;
