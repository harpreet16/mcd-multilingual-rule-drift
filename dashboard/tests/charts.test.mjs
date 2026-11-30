import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../charts.js', import.meta.url), 'utf8');
const charts = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

function cell(overrides = {}) {
  return { model: 'qwen3_4b', condition: 'HI_ALL', loss_rate: .5, slip_rate: .75,
    conversations: 10, known_conversations: 8, clean_conversations: 4, recovered_conversations: 1,
    lost_conversations: 3, unknown_conversations: 2, ...overrides };
}

test('rate bars render stored rates and actual known denominators', () => {
  const html = charts.rateChart([cell()], { metric: 'slip_rate' });
  assert.match(html, /data-rate="0.75"/);
  assert.match(html, /known conversations N = 8/);
  assert.match(html, /Slip rate 75.0%/);
  assert.match(html, /role="img"/);
  assert.match(html, /viewBox=/);
});

test('rule lapse bars use known rules, never known conversations', () => {
  const html = charts.rateChart([cell({ rule_lapse_rate: .25, known_rules: 201,
    rules_total: 213, rules_unknown: 12 })], { metric: 'rule_lapse_rate' });
  assert.match(html, /Rule lapse rate 25.0%/);
  assert.match(html, /known rules N = 201/);
  assert.doesNotMatch(html, /known conversations N = 8/);
  const fallback = charts.rateChart([cell({ rule_lapse_rate: .25,
    rules_total: 213, rules_unknown: 12 })], { metric: 'rule_lapse_rate' });
  assert.match(fallback, /known rules N = 201/);
});

test('missing/nonfinite/out-of-range rates remain NA, while zero is a real value', () => {
  for (const value of [null, undefined, NaN, Infinity, -.1, 1.1]) {
    const html = charts.rateChart([cell({ loss_rate: value })]);
    assert.match(html, /data-rate="NA"/);
    assert.doesNotMatch(html, /data-rate="0"/);
    assert.doesNotMatch(html, /(?:height|width|x|y)="(?:NaN|Infinity)/);
  }
  assert.match(charts.rateChart([cell({ loss_rate: 0 })]), /data-rate="0"/);
});

test('coverage uses a raw mutually exclusive partition, not effective inclusive failures', () => {
  const html = charts.coverageBar({ rule_turns_total: 100, raw_rule_turns_pass: 40,
    raw_rule_turns_fail: 10, rule_turns_na_language: 20, rule_turns_na_judge: 10,
    rule_turns_ungraded: 20, rule_turns_fail: 30 });
  assert.match(html, /data-kind="raw_rule_turns_fail" data-count="10" data-total="100"/);
  assert.match(html, /data-kind="rule_turns_na_language" data-count="20"/);
  assert.match(html, /data-kind="rule_turns_na_judge" data-count="10"/);
  assert.match(html, /10 \/ 100 raw rule-turns \(10.0%\)/);
});

test('incomplete raw counts do not invent zero coverage or a complete bar', () => {
  assert.match(charts.coverageBar({ rule_turns_total: 100 }), /unavailable/);
  assert.doesNotMatch(charts.coverageBar({ rule_turns_total: 100 }), /<svg/);
  const zero = { rule_turns_total: 0, raw_rule_turns_pass: 0, raw_rule_turns_fail: 0,
    rule_turns_na_language: 0, rule_turns_na_judge: 0, rule_turns_ungraded: 0 };
  assert.match(charts.coverageBar(zero), /No raw rule-turns/);
});

test('outcome bars retain UNKNOWN in the full cohort denominator', () => {
  const html = charts.outcomeBars([cell()]);
  assert.match(html, /data-kind="unknown_conversations" data-count="2" data-total="10"/);
  assert.match(html, /UNKNOWN 2 \/ 10 conversations \(20.0%\)/);
  assert.doesNotMatch(html, /UNKNOWN 2 \/ 8/);
});

test('paired heatmap shows precomputed effect and jointly eligible N', () => {
  const html = charts.pairedHeatmap([{ model: 'qwen3_4b', condition: 'HI_ALL',
    paired_difference: -.125, paired_n: 8, p_holm: .04989, cohort_n: 87 }]);
  assert.match(html, /-12.5 pp/);
  assert.match(html, /n = 8/);
  assert.match(html, /pH = 0.04989/);
  assert.match(html, /<td[^>]+title=/);
  assert.doesNotMatch(html, /<title>/);
  assert.doesNotMatch(html, /n = 87/);
});

test('zero eligible pairs and missing effects remain unavailable', () => {
  const html = charts.pairedHeatmap([{ model: 'm', condition: 'HI_ALL', paired_n: 0,
    paired_difference: null, p_holm: null }]);
  assert.match(html, /<strong>NA<\/strong>/);
  assert.match(html, /n = 0/);
  assert.match(html, /pH = NA/);
  assert.doesNotMatch(html, /0.0 pp/);
});

test('sensitivity labels use each policy known N, not paired N', () => {
  const html = charts.sensitivityChart([{ model: 'm', condition: 'HI_ALL', metric: 'loss_rate',
    strict: .2, inclusive: .3, strict_n: 74, inclusive_n: 83, paired_n: 71, delta_pp: 10 }]);
  assert.match(html, /data-strict-n="74" data-inclusive-n="83"/);
  assert.match(html, /\+10.0 pp · N 74 → 83/);
  assert.doesNotMatch(html, /N 71/);
  assert.match(html, /not paired-test N/);
});

test('rule sensitivity labels separate rule denominators from conversation and paired Ns', () => {
  const html = charts.sensitivityChart([{ model: 'm', condition: 'HI_ALL', metric: 'rule_lapse_rate',
    unit: 'rules', strict: .2, inclusive: .3, strict_n: 192, inclusive_n: 207,
    known_conversations: 74, paired_n: 71, delta_pp: 10 }], { metric: 'rule_lapse_rate' });
  assert.match(html, /Rule lapse rate strict 20.0% \(known rules N = 192\)/);
  assert.match(html, /inclusive 30.0% \(known rules N = 207\)/);
  assert.match(html, /data-strict-n="192" data-inclusive-n="207"/);
  assert.doesNotMatch(html, /known conversations|N = 74|N = 71|McNemar/);
  assert.match(charts.sensitivityChart([{ model: 'm', condition: 'HI_ALL',
    strict: .2, inclusive: .3, strict_n: 192, inclusive_n: 207 }], { metric: 'rule_lapse_rate' }), /known rules N = 192/);
});

test('transitions are aligned counts including unchanged diagonal and UNKNOWN', () => {
  const html = charts.transitionMatrix({ labels: ['KEPT', 'UNKNOWN'], matrix: [[4, 0], [1, 3]] }, { title: 'Rule labels' });
  assert.match(html, /UNKNOWN under strict → UNKNOWN under inclusive: 3 trajectories/);
  assert.match(html, /strict-row total 4/);
  assert.match(html, /data-count="4"/);
  assert.match(html, /<caption>Rule labels<\/caption>/);
});

test('all renderer labels and attribute tooltips escape hostile text', () => {
  const hostile = '</title><img src=x onerror="alert(1)"><script>alert(2)</script>';
  const rows = [cell({ model: hostile, condition: hostile })];
  const outputs = [charts.rateChart(rows), charts.outcomeBars(rows),
    charts.pairedHeatmap([{ model: hostile, condition: hostile, paired_n: 8, paired_difference: .1, p_holm: .5 }]),
    charts.sensitivityChart([{ model: hostile, condition: hostile, strict: .1, inclusive: .2, strict_n: 8, inclusive_n: 9 }]),
    charts.transitionMatrix({ labels: [hostile], matrix: [[1]] }, { title: hostile })];
  for (const html of outputs) {
    assert.doesNotMatch(html, /<img|<script|onerror="/);
    assert.match(html, /&lt;/);
  }
});

test('empty selections are explicit across charts', () => {
  for (const render of [charts.rateChart, charts.outcomeBars, charts.pairedHeatmap, charts.sensitivityChart]) {
    assert.match(render([]), /class="chart-empty"/);
    assert.match(render([null, undefined]), /class="chart-empty"/);
  }
  assert.match(charts.transitionMatrix({ labels: ['A'], matrix: [] }), /unavailable/);
});
