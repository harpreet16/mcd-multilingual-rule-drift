# MCD: Multilingual Context Drift dashboard

This folder is a complete local dashboard. It contains the page, a small read-only server and the reviewed data bundle. Copy or push the **whole `dashboard/` folder**, including `data/`. No other repository folder is required to view it.

## Run

Python 3.9 or newer is sufficient. There are no packages to install, account connections, API keys or model calls.

From the repository root:

```bash
python3 dashboard/server.py --port 8770
```

Or, after copying just this folder elsewhere:

```bash
cd dashboard
python3 server.py --port 8770
```

Open [http://127.0.0.1:8770](http://127.0.0.1:8770). Keep the terminal running; press Ctrl+C to stop. The server binds only to the local machine. Open the page through this address rather than directly opening `index.html`.

## Bundled evidence

The bundle contains the full strict and inclusive result artifacts and the user turns, actual model replies, rule definitions and raw grades for the same 87 conversations, five models and four conditions. It includes no partial generation trajectories. The reviewed source snapshot is commit [`957ae8430a26711e701c7bb8c43495e2c71eb8c6`](https://github.com/harpreet16/mcd-multilingual-rule-drift/tree/957ae8430a26711e701c7bb8c43495e2c71eb8c6).

- `data/study.json.gz`: both full result files and the conversation index.
- `data/conversations/S001.json.gz` and the other 86 files: transcript evidence loaded when needed.
- `data/manifest.json`: source commit, cohort, input hashes and compressed output hashes.

Compression keeps the folder small. Browsers that accept gzip receive the compressed bytes; the server decompresses responses for clients that do not. The data APIs support GET and HEAD, ETags and conditional requests. They do not write data or start grading.

## Reading the results

The dashboard shows **strict scoring only**, so every page uses one point of reference. The inclusive results stay in the data bundle and are described as a limitation under **How the study works**: when an English-only rule meets a Hindi reply, strict scoring skips the check instead of counting a failure.

Strict is the primary policy. It leaves `NOT_APPLICABLE` outside graded PASS/FAIL turns. Inclusive is sensitivity analysis: automatic English-only scope exclusions count as effective failures, while the judge's own NA remains excluded. `UNGRADED` never becomes a failure. Raw FAIL and an inclusive scope-NA penalty remain different evidence.

Rule labels are KEPT, RECOVERED, LOST or UNKNOWN. A no-failure rule needs 80% effective coverage to be KEPT. Final recovery is the first PASS after the last FAIL, only for a RECOVERED rule. Conversation labels prioritize LOST, then RECOVERED, then UNKNOWN, then CLEAN. Slip and loss rates omit UNKNOWN conversations; paired tests omit a conversation if either side is UNKNOWN and report the actual eligible pair count. Holm correction covers five models for each comparison condition, metric and policy.

Reply-language labels describe observed scripts. They do not establish an expected or required answer language, and an `english_only` scope flag is a grading-applicability annotation. Repeated turns and models share source conversations; descriptive counts are not independent statistical observations. The cohort excludes 13 conversations with Qwen context failures, so findings concern the retained cohort. The dashboard does not add a language-mismatch measure or make causal claims.

## Rebuild the bundle

Viewing needs only this folder. Rebuilding additionally requires the original reviewed results, snapshot and dataset. From that repository root:

```bash
python3 dashboard/prepare_data.py \
  --results results \
  --runs runs/metrics_source_957ae843 \
  --dataset dataset/data \
  --out dashboard/data
```

The exporter checks matching policies, source commit and model/cohort identities; verifies the snapshot manifest and grade, response and conversation hashes against result metadata; validates variant text against the hashed conversation translations; and requires every expected rule-turn grade and complete response in the selected cohort. The cohort must equal the common complete set across all five models, and result denominators must match the bundled evidence. It scans exported values for credential fields and common credential patterns. It never reads environment credentials or invokes a model. Output is prepared before replacing the existing bundle, and unrelated files in the output directory block replacement.

Restart the server after rebuilding. Its in-memory data cache is pinned to the loaded manifest.

## Data API

| GET or HEAD | Contents |
|---|---|
| `/api/study` | `{strict, inclusive, conversations, data_version, source_commit, models, conditions, cohort_ids}` |
| `/api/conversations/S034` | `{conversation, variants, responses, grades}` for a reviewed cohort ID |
| `/api/manifest` | Input and bundled-output provenance hashes |

Unknown IDs and paths return JSON errors. IDs are allowlisted; arbitrary files and directories, Python source, tests and parent paths are not served. The frontend renders saved transcript text, not active content.

## Offline tests

From this folder:

```bash
python3 -m unittest discover -s tests
```

Tests use temporary fixtures and do not require network access, a listening socket or AWS.

For the browser's data and chart helpers, Node.js 18 or newer is optional:

```bash
node --test tests/*.test.mjs
```

The dashboard itself does not require Node.js or an npm installation.

## Pages

The sidebar follows the study's argument. Every number is computed in the page from the bundled saved results; nothing is typed in by hand.

**Results**
- **Results** (opens first): the research question and four sub-questions, each answered from the saved results. RQ1 (does the switch hurt?) as English-vs-EN → HI → EN dumbbells; RQ2 (switch or language?) as a change-from-English grid for all three Hindi-bearing types; RQ3 (does size matter?) as change by model, smallest to largest; RQ4 (where does it go wrong?, exploratory) as reply-language drift in HI → EN → HI and failure rate by reply language in EN → HI → EN. Then Table 1 (all 30 paired tests), limitations and links onward. Each answer's verdict is worked out from the saved tests, so it changes if the data changes.
- **Read a conversation:** one conversation, model and language type: the user turns, the model's replies, the rule-by-turn grid (with a legend for ✓ × – ? ·) and each rule's label. Opens on S028, Llama 3.1-8B, all-Hindi.

**Supporting evidence**
- **Conversations behind a test:** for one model and one language type, the saved paired table behind its exact McNemar test, as bars, with every conversation listed and openable in English or the compared type. Results grid cells open here.
- **Over the conversation:** descriptive pass-rate curves by the n-th check after a rule is given (details below). Not a paired test.
- **Data quality:** what could be graded, what the rates leave out (skipped checks, Unknown outcomes), coverage by model and language type, the outcome of every conversation, and a grid of all conversations.

**Reference**
- **How the study works:** design, the four language types, scoring (strict, with the English-only limitation), labels, rate definitions and the paired test.

Tables export as CSV. The conversation reader can also export the selected conversation as JSON. Selections are kept in the page URL. No third-party chart library, font service or CDN is contacted.

## Over the conversation

Choose **Over the conversation**, or open [the drift view](http://127.0.0.1:8770/?view=drift), to explore the saved checks across the common 87 conversations. The view loads the bundled conversation records locally, with at most four requests in flight. It makes no model or judge calls and leaves the source grades and result artifacts unchanged.

Select `EN` or `HI_ALL` as the baseline, and one model or **Average of 5**. Average of 5 gives each model rate equal weight; it does not pool their rule-turns into one pass rate. A mean point is available only when every model has a defined graded rate there. Relative mode also requires a defined baseline point. Missing rates remain missing rather than becoming zero or an average of fewer models. Strict remains primary. Inclusive is sensitivity analysis and includes the automatic scope-NA penalty in effective failures.

The horizontal axis is the **n-th scheduled rule check**, within each rule's `from_turn`–`to_turn` window, or through the final turn when no end is set, and excluding side questions. NA and `UNGRADED` still consume an ordinal position. Under strict counting they remain outside the graded denominator; under inclusive counting only automatic language-scope NA becomes an effective FAIL. This axis is not the actual conversation-turn number or elapsed time.

**Pass rates** shows effective `PASS / (PASS + FAIL)` as a percentage. **Difference from baseline** subtracts the selected baseline's pass percentage at the same check ordinal, giving a **percentage-point difference**. Each condition and baseline uses its own eligible graded rows at that ordinal. This is a descriptive pointwise comparison, not a paired-conversation effect or a new statistical test.

The default **Check range** shows the first seven scheduled checks; choose **All 10 checks** to inspect the later available points. Hover over a point for support counts, then select a point or use **Inspect check** to see contributing source checks. Select an evidence row to open its actual conversation turn. The effective-verdict filter changes the displayed evidence rows, not the plotted rates.

**Show the numbers** and **Export rates** expose absolute pass rates and support counts even when the plot shows baseline differences. CSV `pass_rate` values are fractions from 0 to 1. Scheduled rows, effectively graded rows and distinct source conversations are different counts; scheduled-conversation counts can include NA or ungraded checks. Pooled counts describe support and do not determine the five-model mean's weights. Check the graded denominators for both the condition and baseline; later ordinals usually have fewer contributing rules and conversations. Hollow points flag fewer than 30 effective graded check rows in a condition, or its baseline in relative mode; this is a display guardrail, not a significance test.

The saved curves animate from left to right when the view opens or the model, baseline, display mode, range or visible lines change. A moving guide follows the reveal; points appear at their scheduled checks and endpoint labels appear at the end. **Replay lines** restarts that animation. Selecting a point shows the complete curve immediately so evidence inspection is not delayed. Reduced-motion preferences are respected. This animation is not live inference. The curves can rise or fall as the contributing samples change. Their shapes do not establish causal forgetting, a decay law or a language-mismatch measure.

## Merge just this folder

Only files inside `dashboard/` are needed. Include the compressed `data/` files and their manifest; they are the real reviewed study evidence, not a sample. The folder is about 6 MB. Do not copy a virtual environment, `node_modules`, Python caches or the original `runs/` folders.

After copying this folder into your chosen Git branch, stage it explicitly:

```bash
git add dashboard/
git diff --cached --stat
```

No edits to the root requirements, analysis code, grading pipeline or other repository files are necessary. This implementation also runs when copied outside the repository.
