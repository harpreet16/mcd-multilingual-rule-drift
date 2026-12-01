import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as M from '../model.js';
import { claims, conclusion, caveats, effectGrid, languageDrift, failureByReplyLanguage, scorecard, sizeOrdered, ROLES, COMPARED, MODEL_SIZE, SCORE_ORDER } from '../findings-model.js';
import { cellColour } from '../findings.js';

const read = path => JSON.parse(gunzipSync(fs.readFileSync(new URL(path, import.meta.url))));
const saved = read('../data/study.json.gz');
const fixture = () => structuredClone(saved);
const byId = list => Object.fromEntries(list.map(item => [item.id, item]));
const payloads = () => saved.strict.metadata.cohort_ids.map(id => read(`../data/conversations/${id}.json.gz`));
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

test('models are ordered smallest to largest and every Hindi-bearing type is compared', () => {
  const study = fixture();
  assert.deepEqual(sizeOrdered(study), ['llama32_3b', 'qwen3_4b', 'llama31_8b', 'qwen3_32b', 'llama33_70b']);
  assert.deepEqual(sizeOrdered(study).map(m => MODEL_SIZE[m]), [3, 4, 8, 32, 70]);
  assert.deepEqual(ROLES.map(r => r.condition), ['EN', 'EN_HI_EN', 'HI_EN_HI', 'HI_ALL']);
  assert.deepEqual([...COMPARED].sort(), Object.keys(M.CONDITION_LABELS).slice(1).sort());
});

test('the effect grid is the saved paired tests, unchanged, with significance at Holm p < .05', () => {
  const study = fixture(), grid = effectGrid(study, 'strict');
  assert.equal(grid.length, 2 * 5 * 3);
  for (const row of grid) {
    const saved = M.pairedRows(study, 'strict', row.metric, row.model, row.condition)[0];
    assert.equal(row.difference, saved.paired_difference); assert.equal(row.p_holm, saved.p_holm); assert.equal(row.paired_n, saved.paired_n);
    assert.equal(row.worse_in_hindi, saved.hindi_only); assert.equal(row.worse_in_english, saved.en_only);
    assert.equal(row.significant, saved.p_holm < .05);
  }
  const significant = grid.filter(r => r.significant).map(r => `${r.metric}|${r.model}|${r.condition}`).sort();
  assert.deepEqual(significant, ['loss_rate|llama32_3b|HI_EN_HI', 'loss_rate|qwen3_4b|HI_ALL', 'slip_rate|llama32_3b|HI_ALL']);
});

test('language drift counts only English user turns of HI_EN_HI and skips unknown reply languages', () => {
  const drift = byId(languageDrift(fixture(), 'strict').map(r => ({ id: r.model, ...r })));
  assert.equal(drift.llama32_3b.total, 291); assert.equal(Math.round(100 * drift.llama32_3b.share), 96);
  assert.equal(Math.round(100 * drift.llama31_8b.share), 98);
  assert.equal(Math.round(100 * drift.qwen3_4b.share), 17);
  assert.equal(Math.round(100 * drift.qwen3_32b.share), 42);
});

test('failure by reply language uses graded PASS/FAIL checks only, per model', () => {
  const rows = byId(failureByReplyLanguage(payloads(), sizeOrdered(saved), 'EN_HI_EN').map(r => ({ id: r.model, ...r })));
  assert.equal(rows.llama31_8b.en_checks, 111); assert.equal(rows.llama31_8b.hindi_checks, 590);
  assert.equal(Math.round(100 * rows.llama31_8b.en_rate), 14); assert.equal(Math.round(100 * rows.llama31_8b.hindi_rate), 31);
  assert.ok(Object.values(rows).every(r => r.hindi_rate > r.en_rate));
  const none = failureByReplyLanguage([], ['qwen3_4b']);
  assert.equal(none[0].en_rate, null); assert.equal(none[0].hindi_rate, null);
});

test('the scorecard is the saved per-type rates, every model and all four types', () => {
  const study = fixture(), card = scorecard(study, 'strict');
  assert.deepEqual(card.map(r => r.model), sizeOrdered(study));
  assert.deepEqual(SCORE_ORDER, ['EN', 'EN_HI_EN', 'HI_EN_HI', 'HI_ALL']);
  for (const row of card) for (const c of SCORE_ORDER) {
    const saved = study.strict.models[row.model][c];
    assert.equal(row.cells[c].slip_rate, saved.slip_rate); assert.equal(row.cells[c].loss_rate, saved.loss_rate);
    assert.equal(row.cells[c].known, saved.known_conversations);
  }
  const llama3 = card.find(r => r.model === 'llama32_3b').cells;
  assert.equal(Math.round(100 * llama3.EN.slip_rate), 66); assert.equal(Math.round(100 * llama3.HI_ALL.slip_rate), 85);
});

test('answers to the four research questions match the saved results', () => {
  const c = byId(claims(fixture(), 'strict'));
  assert.equal(c.rq1.verdict, '0 of 10 tests significant'); assert.equal(c.rq1.value, '-5 to +12');
  assert.equal(c.rq2.verdict, '3 of 20 tests significant'); assert.equal(c.rq2.value, '+23');
  assert.equal(c.rq2.title, 'Starting in Hindi, not switching into it');
  assert.equal(c.rq3.verdict, 'Only 3B and 4B significant'); assert.equal(c.rq3.value, '≤ 5');
  assert.equal(c.rq4.value, '96–98%'); assert.match(c.rq4.detail, /17–42%/);
});

test('answers follow the data rather than fixed text', () => {
  const study = fixture();
  for (const metric of ['slip_rate', 'loss_rate'])
    for (const cond of Object.values(study.strict.tests.per_model[metric])) for (const t of Object.values(cond)) t.p_holm = 1;
  const none = byId(claims(study, 'strict'));
  assert.equal(none.rq2.verdict, '0 of 20 tests significant'); assert.equal(none.rq2.title, 'No effect of starting in Hindi');
  const one = fixture(); one.strict.tests.per_model.loss_rate.EN_HI_EN.llama32_3b.p_holm = .01;
  assert.equal(byId(claims(one, 'strict')).rq1.title, 'Yes, for some models');
});

test('the conclusion answers the question from the data and proposes a statement', () => {
  const study = fixture();
  const replies = failureByReplyLanguage(payloads(), sizeOrdered(study), 'EN_HI_EN');
  const c = conclusion(study, 'strict', replies);
  assert.match(c.answer, /^No, not by itself\. .*none of the 10 tests found a significant drop \(changes from -5 to \+12 points\)/);
  assert.match(c.newFindings[0], /All 3 significant drops are in Hindi-first conversations and in the 3B and 4B models/);
  assert.match(c.newFindings[1], /at most 5 points/);
  assert.match(c.newFindings[2], /96–98%/);
  assert.match(c.newFindings[3], /fails 1\.4 to 2\.3 times as often/);
  assert.match(c.statement, /does not by itself make language models forget rules that were given in English/);
  assert.match(c.statement, /only the 3B and 4B models drop significantly; larger models \(32B and 70B\) stay robust/);
  assert.match(conclusion(study, 'strict').newFindings[3], /loading/);
  const switched = fixture(); switched.strict.tests.per_model.loss_rate.EN_HI_EN.llama32_3b.p_holm = .01;
  assert.match(conclusion(switched, 'strict').answer, /^Partly\./);
});

test('limitations state the real matched-pair range, cohort, scoring and exploratory status', () => {
  const text = caveats(fixture(), 'strict').join(' ');
  assert.match(text, /71–80 matched conversations/); assert.match(text, /87 conversations/);
  assert.match(text, /skipped rather than counted as a failure/); assert.match(text, /RQ4 is exploratory/);
  assert.doesNotMatch(text, /\u2014/);
});

test('cell colours: worse is red, better is blue, missing is neutral', () => {
  assert.equal(cellColour(0).fill, '#f4f6f8');
  assert.equal(cellColour(0.24).fill, '#b8434b'); assert.equal(cellColour(0.24).ink, '#ffffff');
  assert.equal(cellColour(-0.08).fill, '#6fa3c7');
  assert.equal(cellColour(null).fill, '#f1f3f6');
});

test('results never mutate saved data', () => {
  const study = freeze(fixture()), before = JSON.stringify(study);
  claims(study, 'strict'); caveats(study, 'strict'); languageDrift(study, 'strict');
  assert.equal(JSON.stringify(study), before);
});
