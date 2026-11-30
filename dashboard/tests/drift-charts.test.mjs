import test from 'node:test';
import assert from 'node:assert/strict';
import { renderDriftChart } from '../drift-charts.js';

const point = (check, value, extra = {}) => ({ check, value, pass_rate: .65, baseline_rate: .8,
  graded: 45, expected: 60, conv_n: 20, models_n: 5, model_count: 5,
  baseline_graded: 55, baseline_expected: 60, baseline_conv_n: 20, ...extra });
const series = points => [{ condition: 'HI_ALL', points }];

test('relative chart keeps percentage-point units, signs and the baseline reference explicit', () => {
  const html = renderDriftChart(series([point(1, 15), point(2, -20), point(3, 0)]), { selectedCheck: 2 });
  assert.match(html, /data-y-min="-20" data-y-max="20"/);
  assert.match(html, /\+15.0 percentage points versus EN/);
  assert.match(html, /-20.0 percentage points versus EN/);
  assert.match(html, /class="drift-baseline-reference"/);
  assert.match(html, /data-selected-check="2"/);
  assert.match(html, /class="drift-selected-point"/);
  assert.match(html, /Scheduled rule check · NA and UNGRADED keep their positions/);
  assert.match(html, /role="img"/);
  assert.match(html, /viewBox="0 0 940 466"/);
});

test('absolute values are precomputed percentages and always use a zero-to-100 scale', () => {
  const html = renderDriftChart(series([point(1, 65), point(2, 0), point(3, 100)]), { mode: 'absolute' });
  assert.match(html, /data-y-min="0" data-y-max="100"/);
  assert.match(html, /Pass share 65.0%/);
  assert.match(html, /data-value="0"/);
  assert.doesNotMatch(html, /percentage points versus|drift-positive-zone|drift-baseline-reference/);
});

test('nulls, missing ordinal slots and invalid values break paths instead of becoming zero', () => {
  const html = renderDriftChart(series([point(1, -10), point(2, -15), point(3, null), point(4, -20), point(5, -5), point(7, 5), point(8, NaN)]));
  const paths = [...html.matchAll(/class="drift-series-path[^>]+data-checks="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(paths, ['1,2', '4,5']);
  assert.match(html, /data-drift-check="3"[^>]+data-value="NA"/);
  assert.match(html, /Value unavailable; no line is interpolated/);
  assert.doesNotMatch(html, /data-value="NaN"|(?:cx|cy|width|height)="(?:NaN|Infinity)/);
  assert.doesNotMatch(html, /d="[^"]*[CQ]/);
});

test('out-of-range values and zero graded support remain unavailable', () => {
  for (const [mode, values] of [['relative', [-101, 101, Infinity]], ['absolute', [-1, 101, Infinity]]]) {
    const html = renderDriftChart(series(values.map((v, i) => point(i + 1, v))), { mode });
    assert.doesNotMatch(html, /class="drift-series-path/);
    assert.equal([...html.matchAll(/data-value="NA"/g)].length, values.length);
  }
  assert.match(renderDriftChart(series([point(1, 0, { baseline_graded: 0 })])), /data-value="NA"/);
  assert.match(renderDriftChart(series([point(1, 50, { graded: 0 })]), { mode: 'absolute' }), /data-value="NA"/);
});

test('tooltips distinguish scheduled rows, contributing conversations, models and baseline support', () => {
  const html = renderDriftChart(series([point(1, -15)]));
  assert.match(html, /Effective graded check rows: 45; scheduled check rows: 60/);
  assert.match(html, /Conversations with scheduled checks: 20/);
  assert.match(html, /Models with graded support: 5 of 5/);
  assert.match(html, /Baseline effective graded check rows: 55/);
  assert.match(html, /not paired-test N or a pooled denominator for an equal-model mean/);
  assert.match(html, /role="button" tabindex="0" data-drift-check="1" data-drift-condition="HI_ALL"/);
});

test('small support is hollow and adjacent segments are dashed without claiming confidence', () => {
  const html = renderDriftChart(series([point(1, -5), point(2, -15, { graded: 12 }), point(3, -10)]));
  assert.match(html, /class="drift-series-path drift-sparse"/);
  assert.match(html, /class="drift-point-dot drift-sparse"[^>]+fill="white"/);
  assert.match(html, /This display cue is not a confidence interval or significance test/);
});

test('a unique shared reveal clip encloses data while axes, guide, playhead and end labels stay outside', () => {
  const input = series([point(1, -5), point(2, -15, { graded: 12 })]);
  const html = renderDriftChart(input), other = renderDriftChart(input);
  const id = html.match(/<clipPath id="([^"]+)" clipPathUnits="userSpaceOnUse">/)[1];
  assert.notEqual(id, other.match(/<clipPath id="([^"]+)"/)[1]);
  const start = html.indexOf(`<g class="drift-data-layer" clip-path="url(#${id})">`);
  const end = html.indexOf('</g><line class="drift-playhead"', start);
  assert.ok(start > 0 && end > start);
  const layer = html.slice(start, end);
  assert.match(layer, /class="drift-series-path drift-sparse"/);
  assert.match(layer, /class="drift-point/);
  assert.match(layer, /stroke-dasharray="\.035 \.025"/);
  assert.doesNotMatch(layer, /drift-selected-guide|drift-baseline-reference|drift-end-label|drift-playhead/);
  assert.ok(html.indexOf('class="drift-selected-guide"') < start);
  assert.ok(html.indexOf('class="drift-end-label"') > end);
  assert.match(html, /class="drift-reveal-window" x="64" y="32" width="698" height="388" style="--drift-reveal-width:698px"/);
  assert.match(html, /class="drift-playhead" x1="76" x2="76" y1="44" y2="336"[^>]+opacity="0"[^>]+--drift-travel:674px/);
});

test('reveal bounds contain the complete first/last r11 targets and the bottom unavailable marker', () => {
  const input = ['EN', 'HI_ALL', 'EN_HI_EN', 'HI_EN_HI'].map(condition => ({ condition,
    points: [point(1, null), point(2, null)] }));
  const html = renderDriftChart(input);
  const [, x, y, width, height] = html.match(/class="drift-reveal-window" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/).map((v, i) => i ? Number(v) : v);
  const targets = [...html.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="11" fill="transparent"/g)]
    .map(match => ({ x: Number(match[1]), y: Number(match[2]) }));
  assert.equal(targets.length, 8);
  assert.equal(Math.max(...targets.map(target => target.y + 11)), 407);
  assert.ok(targets.every(target => target.x - 11 >= x && target.x + 11 <= x + width
    && target.y - 11 >= y && target.y + 11 <= y + height));
  assert.doesNotMatch(html, /(?:x|y|width|height)="(?:NaN|Infinity)/);
});

test('hidden conditions keep a stable domain and are omitted from line, point and endpoint output', () => {
  const input = [{ condition: 'EN', points: [point(1, 0), point(2, 0)] },
    { condition: 'HI_ALL', points: [point(1, -60), point(2, -70)] }];
  const html = renderDriftChart(input, { hiddenConditions: ['HI_ALL'] });
  assert.match(html, /data-y-min="-70" data-y-max="70"/);
  assert.doesNotMatch(html, /data-condition="HI_ALL"|data-drift-condition="HI_ALL"/);
  assert.match(html, /stroke="#173144"/);
  assert.match(renderDriftChart(input, { hiddenConditions: ['EN', 'HI_ALL'] }), /All conditions are hidden/);
});

test('end labels retain exact last-check identity and spread coincident endpoints', () => {
  const input = ['EN', 'HI_ALL', 'EN_HI_EN', 'HI_EN_HI'].map(condition => ({ condition,
    points: [point(1, 0), point(2, 0), point(3, null)] }));
  const html = renderDriftChart(input);
  assert.equal([...html.matchAll(/class="drift-end-label"/g)].length, 4);
  assert.match(html, /last available value 0.0 pp, scheduled check 2/);
  const labelYs = [...html.matchAll(/font-size="12.5" font-weight="600">/g)];
  assert.equal(labelYs.length, 4);
  const ys = [...html.matchAll(/<text x="770" y="([\d.-]+)"[^>]+font-size="12.5"/g)].map(match => Number(match[1]));
  assert.equal(ys.length, 4);
  assert.ok(ys.every((value, index) => index === 0 || value - ys[index - 1] >= 42));
  assert.doesNotMatch(html, /last available value[^<]+scheduled check 3/);
});

test('all condition and baseline labels are escaped in text, attributes and native SVG titles', () => {
  const hostile = '</title><img src=x onerror="alert(1)"><script>x</script>';
  const html = renderDriftChart([{ condition: hostile, points: [point(1, -10), point(2, -5)] }], { baseline: hostile });
  assert.doesNotMatch(html, /<img|<script|onerror="/);
  assert.match(html, /&lt;\/title&gt;/);
  assert.match(html, /data-drift-condition="&lt;/);
});

test('empty, malformed and duplicate input is explicit and rendering does not mutate its source', () => {
  for (const input of [[], null, [null], [{ condition: 'EN', points: [] }]]) assert.match(renderDriftChart(input), /chart-empty/);
  assert.match(renderDriftChart([{ condition: 'EN', points: [point(1, 0)] }, { condition: 'EN', points: [] }]), /duplicated/);
  assert.match(renderDriftChart(series([point(1, 0)]), { mode: 'other' }), /mode is unavailable/);
  const input = series([point(2, -1), point(1, -5)]), before = JSON.stringify(input);
  renderDriftChart(input); assert.equal(JSON.stringify(input), before);
});
