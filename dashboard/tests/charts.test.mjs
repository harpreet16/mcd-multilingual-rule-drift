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

test('all renderer labels and attribute tooltips escape hostile text', () => {
  const hostile = '</title><img src=x onerror="alert(1)"><script>alert(2)</script>';
  const rows = [cell({ model: hostile, condition: hostile })];
  const outputs = [charts.outcomeBars(rows)];
  for (const html of outputs) {
    assert.doesNotMatch(html, /<img|<script|onerror="/);
    assert.match(html, /&lt;/);
  }
});

test('empty selections are explicit across charts', () => {
  for (const render of [charts.outcomeBars]) {
    assert.match(render([]), /class="chart-empty"/);
    assert.match(render([null, undefined]), /class="chart-empty"/);
  }
});
