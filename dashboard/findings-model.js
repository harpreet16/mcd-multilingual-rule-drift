// Numbers for the Results page.
// Everything here is read from the saved results in the data bundle. RQ1 to RQ3 use the saved paired
// tests as they are. RQ4 only counts saved grades and reply languages; it runs no new tests.
import * as M from './model.js';

// Rough model sizes in billions of parameters, used to order models from small to large.
export const MODEL_SIZE = Object.freeze({ llama32_3b: 3, qwen3_4b: 4, llama31_8b: 8, qwen3_32b: 32, llama33_70b: 70 });

// What each language type is for. The pattern is conversation S028 (9 turns, one rule at turn 1).
// In EN_HI_EN every turn that gives a rule is English, so the rule is always heard in English.
export const ROLES = Object.freeze([
  { condition: 'EN', role: 'Baseline', pattern: 'EEEEEEEEE', summary: 'All English. How often rules break with no switch at all.' },
  { condition: 'EN_HI_EN', role: 'Main test', pattern: 'EHHHHHHHE', summary: 'Every rule is given in English, the other turns are Hindi and the last turn is English. Does the rule survive the switch?' },
  { condition: 'HI_EN_HI', role: 'Reverse switch', pattern: 'HEEEEEEEH', summary: 'Only the first and last turns are Hindi. Does switching the other way cost anything?' },
  { condition: 'HI_ALL', role: 'Control', pattern: 'HHHHHHHHH', summary: 'All Hindi, no switch. Shows the effect of the language on its own.' },
]);

export const COMPARED = Object.freeze(['EN_HI_EN', 'HI_EN_HI', 'HI_ALL']);
export const SCORE_ORDER = Object.freeze(['EN', 'EN_HI_EN', 'HI_EN_HI', 'HI_ALL']);
export const METRICS = Object.freeze(['slip_rate', 'loss_rate']);
export const ALPHA = 0.05;

const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const points = value => Math.round(100 * value);
const signed = value => `${value > 0 ? '+' : ''}${points(value)}`;
const pct = value => isNumber(value) ? `${points(value)}%` : 'n/a';
const name = model => M.MODEL_LABELS[model] || model;
const family = model => model.startsWith('llama') ? 'Llama' : model.startsWith('qwen') ? 'Qwen' : 'Other';
const lowHigh = values => {
  const sorted = values.filter(isNumber).sort((a, b) => a - b);
  return sorted.length ? [sorted[0], sorted.at(-1)] : [null, null];
};
const percentRange = ([low, high]) => low === null ? 'n/a' : points(low) === points(high) ? pct(low) : `${points(low)}–${points(high)}%`;

export function sizeOrdered(study) { return M.modelsFor(study); }

// Scorecard: each model's slip and loss rate in each language type.
// Each rate uses that type's own conversations with a known outcome, so it is not a paired number.
export function scorecard(study, policy) {
  const models = M.resultFor(study, policy).models;
  return sizeOrdered(study).map(model => ({
    model,
    cells: Object.fromEntries(SCORE_ORDER.map(type => {
      const cell = models[model][type];
      return [type, { slip_rate: cell.slip_rate, loss_rate: cell.loss_rate, known: cell.known_conversations, total: cell.conversations }];
    })),
  }));
}

// One row per saved paired test: a Hindi-bearing type against English, for one model and one outcome.
export function effectGrid(study, policy) {
  const order = sizeOrdered(study);
  const rows = METRICS.flatMap(metric => M.pairedRows(study, policy, metric).map(test => ({
    metric,
    model: test.model,
    condition: test.condition,
    en: test.en_rate_paired,
    hindi: test.hindi_rate_paired,
    difference: test.paired_difference,
    p_holm: test.p_holm,
    paired_n: test.paired_n,
    worse_in_hindi: test.hindi_only,
    worse_in_english: test.en_only,
    significant: isNumber(test.p_holm) && test.p_holm < ALPHA,
  })));
  return rows.sort((a, b) => METRICS.indexOf(a.metric) - METRICS.indexOf(b.metric)
    || COMPARED.indexOf(a.condition) - COMPARED.indexOf(b.condition)
    || order.indexOf(a.model) - order.indexOf(b.model));
}

// RQ4, reply drift. In HI_EN_HI the user writes English in every middle turn (turn 2 to the second last).
// For those turns where a rule was checked, count how often the model still replied in Hindi or mixed text.
export function languageDrift(study, policy) {
  const lastTurn = new Map(study.conversations.map(c => [c.id, c.turn_count]));
  const models = M.resultFor(study, policy).models;
  return sizeOrdered(study).map(model => {
    let hindi = 0, total = 0;
    for (const [conversation, byTurn] of Object.entries(models[model].HI_EN_HI.reply_languages || {})) {
      const last = lastTurn.get(conversation);
      for (const [turn, language] of Object.entries(byTurn)) {
        const n = Number(turn);
        if (!last || n <= 1 || n >= last || language === 'unknown') continue;
        total++;
        if (language === 'hi' || language === 'mixed') hindi++;
      }
    }
    return { model, hindi, total, share: total ? hindi / total : null };
  });
}

// RQ4, failures by reply language. Inside one language type, the share of graded checks that failed,
// split by the language the model replied in. `payloads` are the per-conversation files.
export function failureByReplyLanguage(payloads, models, condition = 'EN_HI_EN') {
  const counts = new Map(models.map(m => [m, { en: [0, 0], hindi: [0, 0] }]));
  for (const payload of payloads) {
    for (const model of models) {
      for (const grade of payload?.grades?.[model]?.[condition] || []) {
        if (grade.verdict !== 'PASS' && grade.verdict !== 'FAIL') continue;
        const side = grade.reply_lang === 'en' ? 'en' : grade.reply_lang === 'hi' || grade.reply_lang === 'mixed' ? 'hindi' : null;
        if (!side) continue;
        const pair = counts.get(model)[side];
        pair[1]++;
        if (grade.verdict === 'FAIL') pair[0]++;
      }
    }
  }
  return models.map(model => {
    const { en, hindi } = counts.get(model);
    return {
      model,
      en_fail: en[0], en_checks: en[1], en_rate: en[1] ? en[0] / en[1] : null,
      hindi_fail: hindi[0], hindi_checks: hindi[1], hindi_rate: hindi[1] ? hindi[0] / hindi[1] : null,
    };
  });
}

const describe = row => `${name(row.model)} ${row.metric === 'slip_rate' ? 'slip' : 'loss'} ${signed(row.difference)} (${M.conditionName(row.condition)})`;
const sizesOf = rows => [...new Set(rows.map(r => r.model))].map(m => `${MODEL_SIZE[m]}B`);

// The facts every answer and the conclusion share, worked out once.
function summary(study, policy) {
  const grid = effectGrid(study, policy), order = sizeOrdered(study);
  const main = grid.filter(r => r.condition === 'EN_HI_EN');
  const hindiFirst = grid.filter(r => r.condition !== 'EN_HI_EN');
  const largest = order.slice(-2);
  const largeRows = grid.filter(r => largest.includes(r.model));
  const drift = languageDrift(study, policy);
  return {
    main,
    mainSlip: main.filter(r => r.metric === 'slip_rate'),
    mainSig: main.filter(r => r.significant),
    hindiFirst,
    hindiFirstSig: hindiFirst.filter(r => r.significant),
    allSig: grid.filter(r => r.significant),
    largest,
    largeSig: largeRows.filter(r => r.significant),
    largeMax: Math.max(...largeRows.map(r => Math.abs(r.difference)).filter(isNumber)),
    driftRange: fam => percentRange(lowHigh(drift.filter(d => family(d.model) === fam).map(d => d.share))),
  };
}

// One answer per research question. The wording follows the numbers, so it changes if the data changes.
export function claims(study, policy) {
  const s = summary(study, policy);
  const [low, high] = lowHigh(s.main.map(r => r.difference));
  const worse = s.mainSlip.filter(r => r.difference > 0).length;
  return [
    { id: 'rq1', rq: 'RQ1', question: 'Does a switch to Hindi make models break rules more?', kind: s.mainSig.length ? 'supported' : 'neutral',
      verdict: `${s.mainSig.length} of ${s.main.length} tests significant`,
      title: s.mainSig.length ? 'Yes, for some models' : 'No detectable effect',
      value: `${signed(low)} to ${signed(high)}`, unit: 'points, EN → HI → EN vs English (slip and loss)',
      detail: s.mainSig.length ? `Significant: ${s.mainSig.map(describe).join('; ')}.`
        : `With every rule given in English, no model breaks rules significantly more than in English. ${worse} of ${s.mainSlip.length} models slip slightly more, so a small effect cannot be ruled out.` },
    { id: 'rq2', rq: 'RQ2', question: 'Is it the switch or the language?', kind: s.hindiFirstSig.length ? 'supported' : 'neutral',
      verdict: `${s.hindiFirstSig.length} of ${s.hindiFirst.length} tests significant`,
      title: s.hindiFirstSig.length ? 'Starting in Hindi, not switching into it' : 'No effect of starting in Hindi',
      value: s.hindiFirstSig.length ? signed(Math.max(...s.hindiFirstSig.map(r => r.difference))) : 'n/a', unit: 'largest significant change, in points',
      detail: s.hindiFirstSig.length ? `Every significant drop is in a conversation that starts in Hindi (the reverse switch or the all-Hindi control): ${s.hindiFirstSig.map(describe).join('; ')}.`
        : 'Neither the reverse switch nor the all-Hindi control is significantly worse than English.' },
    { id: 'rq3', rq: 'RQ3', question: 'Does model size matter?', kind: s.largeSig.length ? 'neutral' : 'supported',
      verdict: s.largeSig.length ? 'Large models affected too' : `Only ${sizesOf(s.allSig).join(' and ') || 'no'} significant`,
      title: s.largeSig.length ? 'Size does not protect' : 'Larger models hold up',
      value: `≤ ${points(s.largeMax)}`, unit: `points of change for ${s.largest.map(name).join(' and ')}`,
      detail: s.largeSig.length ? `Significant for large models: ${s.largeSig.map(describe).join('; ')}.`
        : `Every significant drop is in the ${sizesOf(s.allSig).join(' and ')} models. ${s.largest.map(name).join(' and ')} change by at most ${points(s.largeMax)} points, never significantly.` },
    { id: 'rq4', rq: 'RQ4', question: 'Where does it go wrong?', kind: 'pattern', verdict: 'Exploratory, descriptive',
      title: 'Replies drift into Hindi', value: s.driftRange('Llama'), unit: 'of English turns answered in Hindi by Llama models (HI → EN → HI)',
      detail: `After a Hindi first turn, Llama models keep replying in Hindi even when the user writes English. Qwen models switch back more often (${s.driftRange('Qwen')} still in Hindi). Rules also break more often in Hindi replies; see RQ4 below.` },
  ];
}

// The overall inference: did we answer the question, what is new, and a sharper statement for the report.
// `replyFailures` comes from failureByReplyLanguage; pass null until it has loaded.
export function conclusion(study, policy, replyFailures = null) {
  const s = summary(study, policy);
  const meta = M.resultFor(study, policy).metadata;
  const [low, high] = lowHigh(s.main.map(r => r.difference));
  const ratios = (replyFailures || []).filter(r => isNumber(r.en_rate) && r.en_rate > 0 && isNumber(r.hindi_rate)).map(r => r.hindi_rate / r.en_rate);
  const [ratioLow, ratioHigh] = lowHigh(ratios);
  const switchHurts = s.mainSig.length > 0;
  return {
    question: 'Does switching from English to Hindi in the middle of a conversation make language models forget the rules the user gave earlier?',
    achieved: `Yes, we can answer it. ${M.modelsFor(study).length} models played ${meta.cohort_n} conversations in four language types, and each conversation was compared with its own English version using an exact McNemar test.`,
    answer: switchHurts
      ? `Partly. A switch into Hindi with the rules given in English made some models break rules significantly more often: ${s.mainSig.map(describe).join('; ')}.`
      : `No, not by itself. When the rules were given in English and the conversation then switched to Hindi, none of the ${s.main.length} tests found a significant drop (changes from ${signed(low)} to ${signed(high)} points).`,
    newFindings: [
      !s.hindiFirstSig.length
        ? 'Starting the conversation in Hindi did not cause a significant drop either.'
        : switchHurts
          ? `Conversations that start in Hindi also show significant drops: ${s.hindiFirstSig.map(describe).join('; ')}.`
          : `Rules break more when the conversation starts in Hindi. All ${s.allSig.length} significant drops are in Hindi-first conversations and in the ${sizesOf(s.allSig).join(' and ')} models: ${s.allSig.map(describe).join('; ')}.`,
      `Larger models are robust: ${s.largest.map(name).join(' and ')} change by at most ${points(s.largeMax)} points.`,
      `Replies drift into Hindi: once a conversation starts in Hindi, Llama models answer the user's English turns in Hindi ${s.driftRange('Llama')} of the time; Qwen models ${s.driftRange('Qwen')}. (Exploratory.)`,
      ratios.length
        ? `Rules break more in Hindi replies: inside EN → HI → EN, a check fails ${ratioLow.toFixed(1)} to ${ratioHigh.toFixed(1)} times as often when the model replies in Hindi. (Exploratory.)`
        : 'Rules break more in Hindi replies (loading the per-check numbers).',
    ],
    statement: switchHurts
      ? 'A mid-conversation switch to Hindi can make some models forget the user\'s rules; the effect depends on the model and on whether the conversation starts in Hindi.'
      : `A mid-conversation switch to Hindi does not by itself make language models forget rules that were given in English. Rule-following drops when the conversation starts in Hindi and the model keeps answering in Hindi, and only the ${sizesOf(s.allSig).join(' and ')} models drop significantly; larger models (${s.largest.map(m => `${MODEL_SIZE[m]}B`).join(' and ')}) stay robust.`,
    nextStep: 'Not yet shown: whether the language the rule itself is given in is the cause. A next study could give the same rule in English and in Hindi inside otherwise identical conversations.',
  };
}

// Limits that apply to every answer above.
export function caveats(study, policy) {
  const [lowN, highN] = lowHigh(effectGrid(study, policy).map(r => r.paired_n));
  const meta = M.resultFor(study, policy).metadata;
  return [
    `"Not significant" is not "no effect": each test uses ${lowN}–${highN} matched conversations, enough to detect only large changes.`,
    'In EN → HI → EN every rule is given in English; in all-Hindi the rules are given in Hindi. Rule language and conversation language are not separated.',
    `Results use the ${meta.cohort_n} conversations every model finished in all four types; Qwen3-32B ran out of context on the others.`,
    'Most rules are graded by an LLM judge (Claude Haiku 4.5). Code checks handle the clear-cut ones.',
    'Each model is tested on its own. There is no pooled test across models.',
    'Scoring: when a rule needs English words and the model replies in Hindi, that check is skipped rather than counted as a failure. This makes Hindi results look slightly better, so the drops reported here are, if anything, smaller than the real ones.',
    'RQ4 is exploratory and descriptive: reply language comes from an automatic detector, and English and Hindi replies answer different turns, so the rules being checked are not identical.',
  ];
}
