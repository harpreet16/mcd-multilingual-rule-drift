import test from 'node:test';
import assert from 'node:assert/strict';
import { pairedSplit } from '../lab-charts.js';

const paired = (extra = {}) => ({ model: 'qwen3_4b', condition: 'HI_ALL', metric: 'loss_rate', policy: 'strict',
  cohort_n: 87, paired_n: 71, excluded_n: 16, cells: ['neither', 'en_only', 'hindi_only', 'both']
    .map((id, i) => ({ id, count: [23, 5, 21, 22][i], rows: [] })), test: {}, ...extra });
test('paired bars use eligible N=71, lead with the two discordant groups and leave UNKNOWN pairs out', () => {
  const html = pairedSplit(paired());
  assert.match(html, /in 21 \/ 71 matched conversations \(29.6%\)/);
  assert.match(html, /Not shown: 16 \/ 87/);
  assert.match(html, /data-lab-pair="hindi_only" data-count="21" data-total="71" aria-pressed="true"/);
  assert.equal([...html.matchAll(/class="lab-flow-band/g)].length, 4);
  const order = ['hindi_only', 'en_only', 'both', 'neither'].map(id => html.indexOf(`data-lab-pair="${id}"`));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(html, /Rule lost only in HI → HI → HI/);
  assert.match(html, /Rule lost only in English/);
  assert.equal([...html.matchAll(/<title>[^<]*Used by the exact McNemar test/g)].length, 2);
  assert.equal([...html.matchAll(/<title>[^<]*not used by the test\./g)].length, 2);
  assert.match(html, /not a PASS verdict/);
});

test('bar lengths are proportional to counts', () => {
  const html = pairedSplit(paired());
  const bars = [...html.matchAll(/data-count="(\d+)"[\s\S]*?<rect x="300" [^>]*\/><rect x="300" y="[\d.]+" width="([\d.]+)"/g)].map(m => [Number(m[1]), Number(m[2])]);
  assert.equal(bars.length, 4);
  for (const [count, width] of bars) assert.ok(Math.abs(width / count - 470 / 23) < .001, `${count} -> ${width}`);
  assert.doesNotMatch(html, /(?:x|y|height|width)="(?:NaN|Infinity)/);
});

test('slip bars name slip events and never call an absent event PASS', () => {
  const html = pairedSplit(paired({ metric: 'slip_rate', condition: 'EN_HI_EN' }));
  assert.match(html, /Rule slipped only in EN → HI → EN/);
  assert.doesNotMatch(html, /Rule lost|not a PASS verdict/);
});

test('paired zero counts have no interactive bars and invalid partitions are rejected', () => {
  const input = paired({ cohort_n: 4, paired_n: 4, excluded_n: 0,
    cells: ['neither', 'en_only', 'hindi_only', 'both'].map(id => ({ id, count: id === 'both' ? 4 : 0 })) });
  const html = pairedSplit(input);
  assert.equal([...html.matchAll(/data-lab-pair=/g)].length, 1);
  assert.doesNotMatch(html, /data-lab-pair="hindi_only"/);
  assert.match(pairedSplit(paired({ paired_n: 70, excluded_n: 17 })), /eligible counts do not match/);
  assert.match(pairedSplit(paired({ cells: paired().cells.map((c, i) => i ? c : { ...c, count: null }) })), /invalid/);
  assert.match(pairedSplit(paired({ paired_n: 0, excluded_n: 87, cells: paired().cells.map(c => ({ ...c, count: 0 })) })), /No eligible matched/);
});

test('all chart text, identity attributes and native tooltips escape untrusted source labels', () => {
  const hostile = '</title><img src=x onerror="x"><script>x</script>';
  const plots = [pairedSplit(paired({ model: hostile, condition: hostile, policy: hostile }))];
  for (const html of plots) { assert.doesNotMatch(html, /<img|<script|onerror="/); assert.match(html, /&lt;/); }
});

test('empty and malformed selections are explicit and charts do not mutate saved data', () => {
  assert.match(pairedSplit(null), /unavailable/);
  const data = paired(), before = JSON.stringify(data); pairedSplit(data); assert.equal(JSON.stringify(data), before);
});
