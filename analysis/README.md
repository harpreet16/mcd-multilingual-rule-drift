# Analysis metrics

`metrics.py` computes rule labels, conversation labels, rates, coverage and exact paired tests from saved grades. It uses the Python standard library and makes no model or judge calls. Graphs are a separate stage.

## Run from the repository root

```bash
.venv/bin/python -m analysis.metrics \
  --runs runs/metrics_source_957ae843 \
  --conversations dataset/data/conversations.jsonl \
  --source-commit 957ae8430a26711e701c7bb8c43495e2c71eb8c6 \
  --out results
```

`--runs` names one input root with five canonical model folders, each containing `grades.jsonl` and `responses.jsonl`. The frozen `runs/metrics_source_957ae843` snapshot also has a `snapshot.json` manifest. The conversations file must match the source snapshot. The CLI requires saved responses to compute reply-level cutoff rates; the Python API can omit responses, in which case those rates are unavailable rather than zero.

The command writes two standalone artifacts:

| File | Use |
|---|---|
| `results/results_strict.json` | Primary results, labels, rates, coverage and paired tests |
| `results/results_inclusive.json` | The same outputs under the inclusive sensitivity policy |

Each JSON includes the policy, five model keys, retained cohort IDs, excluded IDs, definitions, input file SHA-256 hashes and the supplied source commit. These identify the evidence and analysis choice without altering the source grade files.

## Inputs and cohort

Use the corrected grade artifacts at commit [`957ae8430a26711e701c7bb8c43495e2c71eb8c6`](https://github.com/harpreet16/mcd-multilingual-rule-drift/tree/957ae8430a26711e701c7bb8c43495e2c71eb8c6) with the matching `dataset/data/conversations.jsonl`. The Qwen3-32B correction changes the recorded judge rubric version to `v1`; it changes no verdicts or reasons. The raw grades remain the evidence for both counting policies.

The `runs/metrics_source_957ae843` directory is an ignored local copy of those artifacts, kept separate from earlier partial grading files. In a checkout containing the corrected canonical files in the five `runs/<model>/` folders, use `--runs runs` instead. The metrics command reads saved inputs; it does not download data, generate responses or invoke the judge.

When `snapshot.json` is present, the CLI verifies every grade/response hash and the conversation hash against it, and checks the supplied commit label. Without a snapshot manifest, the supplied commit is a provenance label rather than an independently verified association. Both outputs also record hashes of the analysis implementation and contract code.

The five model keys are `qwen3_4b`, `qwen3_32b`, `llama31_8b`, `llama32_3b` and `llama33_70b`. The CLI analysis uses the same 87 source conversations for every model in all four conditions: `EN`, `EN_HI_EN`, `HI_ALL` and `HI_EN_HI`. This gives 3,404 expected rule-turns per model, or 17,020 across five models, before coverage exclusions. The Python API also supports explicitly supplied cohorts; use the same cohort IDs when comparing it with these outputs.

The 13 excluded conversations are `S002`, `S003`, `S005`, `S006`, `S010`, `S046`, `S049`, `S069`, `S070`, `S071`, `S072`, `S077` and `S079`. Qwen3-32B failed to finish at least one condition for each of them. The same exclusions apply to the four complete models; saved partial Qwen trajectories do not enter this cohort. This estimates behavior in the retained cohort. It does not make the condition-dependent context failures disappear from the study's limitations.

## Counting policies

`results_strict.json` is the primary output. `results_inclusive.json` is a sensitivity output. Neither policy changes the saved grade file.

| Original grade | Strict | Inclusive |
|---|---|---|
| `PASS` or `FAIL` | Keep the verdict | Keep the verdict |
| Automatic `english_only` scope exclusion on a Hindi or mixed reply | Exclude from graded turns | Count as `FAIL` |
| Judge returned `NOT_APPLICABLE` | Exclude from graded turns | Exclude from graded turns |
| `UNGRADED` | Exclude from graded turns | Exclude from graded turns |

Automatic scope exclusions and judge NA are distinct producer paths. The corrected grade artifacts record judge NA in `judge_result`; automatic scope exclusions do not carry that judge verdict. This distinction depends on the known grading producer. A scope exclusion is not proof that the reply used a forbidden language: the dataset's user-turn language does not itself establish a required reply language. Inclusive is an explicit sensitivity assumption about the excluded criterion.

## Labels and timing

For each rule, use its expected turn window, omit side questions, and sort by turn number. Apply the selected policy before labeling. Only effective `PASS` and `FAIL` determine lapse and recovery.

| Rule label | Definition |
|---|---|
| `KEPT` | No failure and at least 80% of expected rule-turns are effectively graded |
| `RECOVERED` | At least one failure and the last effectively graded turn passes |
| `LOST` | The last effectively graded turn fails |
| `UNKNOWN` | No failure and less than 80% coverage, including no effectively graded turns |

`first_lapse_turn` is the first effective `FAIL`. For a `RECOVERED` rule, `recovery_turn` is the first effective `PASS` after its last effective `FAIL`. A temporary pass before a later failure is not final recovery. Other rule labels have no recovery turn. `NOT_APPLICABLE` and `UNGRADED` do not create a recovery by themselves.

A conversation is `LOST` if any rule is lost, otherwise `RECOVERED` if any rule recovered, otherwise `UNKNOWN` if any rule is unknown, otherwise `CLEAN`. An unknown rule therefore does not erase a known failure in another rule.

## Rates and coverage

Rates are computed separately for each model, language condition and policy. Undefined rates have no eligible denominator; they are not zero.

| Measure | Numerator / denominator |
|---|---|
| `slip_rate` | `(RECOVERED + LOST) / (CLEAN + RECOVERED + LOST)` conversations |
| `loss_rate` | `LOST / (CLEAN + RECOVERED + LOST)` conversations |
| `rule_lapse_rate` | `(RECOVERED + LOST) / (KEPT + RECOVERED + LOST)` rules |
| Pass rate | Effective `PASS / (PASS + FAIL)` rule-turns |
| Coverage | Effective `(PASS + FAIL) / all expected rule-turns` |

The coverage denominator includes expected NA and `UNGRADED` turns. In inclusive analysis, automatic scope NA contributes an effective failure and increases effective coverage. Raw NA and ungraded counts remain distinct from this policy conversion. Missing input rows must not silently shrink the expected denominator.

`UNGRADED` can result from missing or empty replies, truncation, judge/API errors, unreadable answers or unavailable checks. It is not a synonym for a model reaching the output token cap. Report ungraded share and cut-off reply share separately; grade rows alone do not always distinguish every underlying cause.

## Paired comparisons and interpretation

For each model, compare `EN` with each of the three Hindi-bearing conditions using the same source conversation. A conversation with an `UNKNOWN` label on either side is excluded from that pair. Report the eligible pair count for each comparison; 87 is the fixed cohort size, not a guarantee that every test has 87 eligible pairs.

Use exact McNemar tests separately for `slip_rate` and `loss_rate`. For each policy, metric and comparison condition, the Holm family contains the five model tests. Conversation labels, rather than individual rule-turns, are the observations. The shared source conversations and repeated use of the English baseline also mean pooled model counts and the directions of model-by-condition cells are not independent replications. Pooled counts are descriptive.

Breakdowns by `reply_lang` describe observed `en`, `hi`, `mixed` or `unknown` labels. Their classifier and script limitations remain relevant. They do not establish whether the reply was in a required language, and they do not by themselves separate language leakage from forgetting a rule.

The reference definitions are the project contracts, `PLAN.md`, the explicit policies above and fixtures that exercise those definitions.

## Figures and tables

Figure generation and graph tests require `matplotlib` and its NumPy dependency in the same environment; install them through `requirements.txt`. Core metrics use only the standard library. Read each result file with the same frozen grade snapshot:

```bash
.venv/bin/python -m analysis.graphs \
  --results results/results_strict.json \
  --runs runs/metrics_source_957ae843 \
  --conversations dataset/data/conversations.jsonl \
  --out results/figures_strict

.venv/bin/python -m analysis.graphs \
  --results results/results_inclusive.json \
  --runs runs/metrics_source_957ae843 \
  --conversations dataset/data/conversations.jsonl \
  --out results/figures_inclusive
```

Each folder receives six PNG figures and `table1_rates.tex` / `table2_coverage.tex`. `--runs` loads only the model folders named in the result file; the figures use its cohort and counting policy. This keeps the figure denominators aligned with the metrics. The reply-language panel shows observed script labels, with the same interpretation limits described above.

## Extended diagnostics

The extended figures make paired denominators, unknown outcomes, individual conversation patterns and policy sensitivity easier to inspect. They read the same saved evidence and existing results; they make no judge calls and introduce no new statistical tests or metric definitions.

```bash
.venv/bin/python -m analysis.extended_graphs \
  --strict results/results_strict.json \
  --inclusive results/results_inclusive.json \
  --runs runs/metrics_source_957ae843 \
  --conversations dataset/data/conversations.jsonl \
  --out results/figures_extended
```

The standard output contains 41 artifacts: 14 charts in both PNG and PDF, 12 CSV datasets and `manifest.json`. The six figures and two tables from `analysis.graphs` remain available through the earlier commands.

```text
results/figures_extended/
  strict/              six charts in PNG/PDF, five CSV datasets
  inclusive/           six charts in PNG/PDF, five CSV datasets
  policy_comparison/   two charts in PNG/PDF, two CSV datasets
  manifest.json
```

Each policy folder contains charts `ext01`, `ext02`, `ext03`, `ext06`, `ext07` and `ext08`. The comparison folder contains `ext04` and `ext05`. The manifest records the cohort, source commit, input and output SHA-256 hashes, graph-module hashes, and Python/Matplotlib versions.

The extended views have these reading guides:

| Chart stem | What to inspect |
|---|---|
| `ext01_paired_effects` | Paired slip/loss differences for each model and Hindi-bearing condition, annotated with eligible pair count and stored Holm-adjusted p-value |
| `ext02_conversation_outcomes` | Conversation labels as a composition of all 87 retained conversations, including `UNKNOWN` |
| `ext03_grade_composition` | Raw `PASS`, `FAIL`, scope NA, judge NA and `UNGRADED` composition over all 851 expected rule-turns per model and condition |
| `ext04_policy_sensitivity` | Strict and inclusive slip/loss rates, their percentage-point difference, and the known-conversation denominator under each policy |
| `ext05_label_transitions` | Two label-transition matrices: one for rules and one for conversations. Rows are strict labels and columns are inclusive labels; the diagonal contains unchanged labels |
| `ext06_conversation_matrix` | A separate matrix for each policy: five model panels, the same 87 conversation-ID rows, and four condition columns with categorical conversation outcomes |
| `ext07_final_recovery` | The descriptive fraction `RECOVERED / (RECOVERED + LOST)` among rules that ever failed, with numerator and denominator shown; kept and unknown rules remain outside this conditional fraction |
| `ext08_rule_age_profile` | Effective failure share by user turns since the rule was stated, next to the graded rule-turn count supporting every point |

The CSV files expose the plotted evidence:

| Folder | CSV files |
|---|---|
| Each of `strict/` and `inclusive/` | `paired_comparisons.csv`, `model_condition_counts.csv`, `conversation_labels.csv`, `final_recovery.csv`, `rule_age_profile.csv` |
| `policy_comparison/` | `policy_sensitivity.csv`, `label_transitions.csv` |

The paired heatmap shows `100 × (Hindi-only failures − English-only failures) / eligible pairs`. Positive values mean more paired failures in the Hindi-bearing condition. This uses the same eligible pairs as the test, which can differ from subtracting the two headline rates when their known-conversation denominators differ.

Raw grade-composition bars remain identical across policies: inclusive changes the interpretation of scope NA, not the original grade evidence. The effective failure penalty is shown in the policy views instead.

The transition matrices compare counting policies on the same evidence. They do not compare English directly with a Hindi-bearing condition.

Rule age follows elapsed user turns, including side-question turns in the clock. Only expected graded rule-turns enter its denominators. Later ages represent the remaining longer trajectories and different rule-turn samples, so a curve's shape is descriptive rather than a within-conversation causal estimate.

Read strict-policy panels first. Inclusive panels show sensitivity to counting automatic language-scope NA as failure. Raw `FAIL` is an observed grading verdict; the inclusive scope-NA penalty is a policy conversion. Judge NA and `UNGRADED` retain their separate meanings under both policies.

The paired-effect panels use the actual eligible pair counts and Holm-adjusted p-values already recorded in the result JSON. A nominal cohort of 87 does not imply 87 eligible pairs when either condition has an `UNKNOWN` conversation label. Other panels show descriptive distributions: repeated rules, turns, conditions and models share source conversations and are correlated observations. A transition or cell count is not an additional independent significance test.

The charts describe the retained cohort and observed labels. They do not establish a required reply language, prove a causal switching effect or support a dose-response conclusion.
