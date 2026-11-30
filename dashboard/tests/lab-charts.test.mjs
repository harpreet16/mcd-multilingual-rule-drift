import test from 'node:test';
import assert from 'node:assert/strict';
import { pairedFlow, policyFlow, coverageScatter } from '../lab-charts.js';

const paired = (extra = {}) => ({ model: 'qwen3_4b', condition: 'HI_ALL', metric: 'loss_rate', policy: 'strict',
  cohort_n: 87, paired_n: 71, excluded_n: 16, cells: ['neither', 'en_only', 'hindi_only', 'both']
    .map((id, i) => ({ id, count: [23, 5, 21, 22][i], rows: [] })), test: {}, ...extra });
const policy = (extra = {}) => ({ labels: ['KEPT', 'UNKNOWN'], flows: [
  { id: 'KEPT|KEPT', from: 'KEPT', to: 'KEPT', count: 4 }, { id: 'KEPT|UNKNOWN', from: 'KEPT', to: 'UNKNOWN', count: 0 },
  { id: 'UNKNOWN|KEPT', from: 'UNKNOWN', to: 'KEPT', count: 2 }, { id: 'UNKNOWN|UNKNOWN', from: 'UNKNOWN', to: 'UNKNOWN', count: 4 }],
  total: 10, changed: 2, level: 'rule', ...extra });
const point = (extra = {}) => ({ model: 'qwen3_4b', condition: 'HI_ALL', metric: 'loss_rate',
  rate: .6, known: 74, total: 87, unknown: 13, coverage: .75, unknown_share: 13 / 87,
  graded: 650, expected: 851, ...extra });

test('paired ribbons use eligible N=71 and leave all 16 UNKNOWN pairs outside', () => {
  const html = pairedFlow(paired());
  assert.match(html, /21 \/ 71 eligible paired conversations \(29.6%\)/);
  assert.match(html, /Outside these bands: 16 \/ 87/);
  assert.match(html, /data-lab-pair="hindi_only" data-count="21" data-total="71"/);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /No terminal loss/);
  assert.match(html, /not a PASS verdict/);
  assert.equal([...html.matchAll(/class="lab-flow-band/g)].length, 4);
  assert.match(html, /data-side="left" data-node="no" data-count="44"/);
  assert.match(html, /data-side="right" data-node="yes" data-count="43"/);
});

test('slip flow uses slip events and no-slip, never calls an absent event PASS', () => {
  const html = pairedFlow(paired({ metric: 'slip_rate' }));
  assert.match(html, />Any slip<|EN Any slip/);
  assert.match(html, />No slip</);
  assert.doesNotMatch(html, />PASS<|>No terminal loss</);
});

test('paired zero counts have no interactive ribbons and invalid partitions are rejected', () => {
  const input = paired({ cohort_n: 4, paired_n: 4, excluded_n: 0,
    cells: ['neither', 'en_only', 'hindi_only', 'both'].map(id => ({ id, count: id === 'both' ? 4 : 0 })) });
  const html = pairedFlow(input);
  assert.equal([...html.matchAll(/class="lab-flow-band/g)].length, 1);
  assert.doesNotMatch(html, /data-lab-pair="hindi_only"/);
  assert.match(html, /Selected flow: 0 trajectories/);
  assert.match(pairedFlow(paired({ paired_n: 70, excluded_n: 17 })), /eligible counts do not match/);
  assert.match(pairedFlow(paired({ cells: paired().cells.map((c, i) => i ? c : { ...c, count: null }) })), /invalid/);
  assert.match(pairedFlow(paired({ paired_n: 0, excluded_n: 87, cells: paired().cells.map(c => ({ ...c, count: 0 })) })), /No eligible matched/);
});

test('policy bands retain diagonal and UNKNOWN counts and conserve both node partitions', () => {
  const html = policyFlow(policy(), { selected: 'UNKNOWN|KEPT' });
  assert.match(html, /data-lab-flow="UNKNOWN\|KEPT" data-count="2" data-total="10"/);
  assert.match(html, /data-side="left" data-node="KEPT" data-count="4"/);
  assert.match(html, /data-side="right" data-node="KEPT" data-count="6"/);
  assert.match(html, /data-side="right" data-node="UNKNOWN" data-count="4"/);
  assert.match(html, /2 \/ 10 labels change; 8 remain unchanged/);
  assert.match(html, /same identities under two scoring policies/);
  assert.equal([...html.matchAll(/class="lab-flow-band/g)].length, 3);
  assert.match(policyFlow(policy({ changed: 3 })), /complete partition/);
  assert.match(policyFlow(policy({ total: 11 })), /complete partition/);
  assert.match(policyFlow(policy({ flows: [...policy().flows, policy().flows[0]] })), /duplicate/);
});

test('flow node heights and nonzero band thickness are proportional to counts', () => {
  const html = policyFlow(policy());
  const left = [...html.matchAll(/data-side="left"[^>]+data-count="(\d+)" data-height="([\d.]+)"/g)].map(m => [Number(m[1]), Number(m[2])]);
  assert.equal(left.length, 2);
  assert.ok(Math.abs(left[0][1] / left[0][0] - left[1][1] / left[1][0]) < .001);
  const ribbons = [...html.matchAll(/class="lab-flow-band[^>]+data-count="(\d+)"[^>]*>[\s\S]*?<path class="lab-flow-shape" d="([^"]+)"/g)];
  assert.equal(ribbons.length, 3);
  for (const ribbon of ribbons) {
    const count = Number(ribbon[1]), values = ribbon[2].match(/-?\d+(?:\.\d+)?/g).map(Number);
    assert.ok(Math.abs((values[15] - values[1]) / count - left[0][1] / left[0][0]) < .001);
    assert.ok(Math.abs((values[9] - values[7]) / count - left[0][1] / left[0][0]) < .001);
  }
  assert.doesNotMatch(html, /(?:x|y|height|width)="(?:NaN|Infinity)/);
});

test('scatter axes keep full 0-to-100 ranges and labels distinguish rule-turn and conversation Ns', () => {
  const html = coverageScatter([point()], { selected: 'qwen3_4b|HI_ALL' });
  assert.match(html, /data-lab-point="qwen3_4b\|HI_ALL" data-x="0.75" data-y="0.6" data-known="74" data-total="87"/);
  assert.match(html, /known conversation N = 74 \/ 87/);
  assert.match(html, /650 effective PASS\/FAIL rule-turns \/ 851 expected rule-turns/);
  assert.match(html, /class="lab-selected-ring"/);
  assert.equal([...html.matchAll(/>100%<\/text>/g)].length, 2);
  assert.match(html, /Effective grading coverage · rule-turns/);
  assert.match(coverageScatter([point()], { axis: 'unknown_share' }), /UNKNOWN conversation share/);
});

test('missing, nonfinite, out-of-range or zero-known scatter values are counted and omitted, while real zero remains', () => {
  for (const value of [null, undefined, NaN, Infinity, -1, 1.1]) {
    const html = coverageScatter([point({ rate: value })]);
    assert.match(html, /1 \/ 1 cells unavailable/);
    assert.doesNotMatch(html, /data-lab-point=/);
  }
  assert.match(coverageScatter([point({ coverage: null })]), /1 \/ 1 cells unavailable/);
  assert.match(coverageScatter([point({ known: 0, unknown: 87 })]), /1 \/ 1 cells unavailable/);
  assert.match(coverageScatter([point({ rate: 0, coverage: 0 })]), /data-x="0" data-y="0"/);
});

test('rule lapse scatter uses known-rule and unknown-rule units, not conversation denominators', () => {
  const html = coverageScatter([point({ metric: 'rule_lapse_rate', unit: 'rules', known: 201, total: 213,
    unknown: 12, unknown_share: 12 / 213 })], { axis: 'unknown_share' });
  assert.match(html, /Rule lapse rate · known rules/);
  assert.match(html, /known rule N = 201 \/ 213/);
  assert.match(html, /UNKNOWN rule share · all rule trajectories/);
  assert.doesNotMatch(html, /known conversation N|UNKNOWN conversation share/);
});

test('all chart text, identity attributes and native tooltips escape untrusted source labels', () => {
  const hostile = '</title><img src=x onerror="x"><script>x</script>';
  const plots = [pairedFlow(paired({ model: hostile, condition: hostile, policy: hostile })),
    policyFlow({ labels: [hostile], flows: [{ id: `${hostile}|${hostile}`, from: hostile, to: hostile, count: 2 }], total: 2, changed: 0, level: 'rule' }),
    coverageScatter([point({ model: hostile, condition: hostile })])];
  for (const html of plots) { assert.doesNotMatch(html, /<img|<script|onerror="/); assert.match(html, /&lt;/); }
});

test('empty and malformed selections are explicit and charts do not mutate saved data', () => {
  assert.match(pairedFlow(null), /unavailable/); assert.match(policyFlow(null), /unavailable/);
  assert.match(coverageScatter([]), /No model-condition/);
  assert.match(coverageScatter([point(), point()]), /duplicated/);
  const data = policy(), before = JSON.stringify(data); policyFlow(data); assert.equal(JSON.stringify(data), before);
  const values = [point()], snapshot = JSON.stringify(values); coverageScatter(values); assert.equal(JSON.stringify(values), snapshot);
});
