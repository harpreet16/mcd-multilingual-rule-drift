# Multilingual Rule Drift dashboard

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

## Interactive views

- **Overview:** model/metric filters, full-cohort conversation matrix, raw grade composition and explicit coverage denominators.
- **Model comparison:** saved per-model paired effects, exact-test results, Holm-adjusted p-values and usable pair counts. Rule-lapse rates remain descriptive and use known-rule denominators.
- **Conversation explorer:** all 87 conversation IDs, five models and four conditions; original user/model text, raw grading reasons, policy-specific rule labels and actual lapse/recovery turn numbers. Select a grid cell to jump to its evidence.
- **Policy sensitivity:** strict/inclusive comparisons, changes in known denominators and identity-aligned rule/conversation transition matrices.
- **Methodology:** metric definitions, source provenance, excluded IDs and interpretation caveats, including the S016 translation difference.

Tables export as CSV. The explorer can also export the selected conversation as JSON. Filters are included in the local page URL. The interface supports desktop and narrow screens, keyboard focus and chart tooltips. No third-party chart library, font service or CDN is contacted.

## Classroom presentation

Choose **Present study** in the top bar, **Presentation demo** in the navigation, or open [presentation mode](http://127.0.0.1:8770/?view=presentation) on the same running local server. The presentation has six untimed, manually selected chapters and ends with limits and next steps. It uses the bundled results and saved model responses, so the demonstration is repeatable and makes no live inference or judge calls.

If the server is already running, keep it running. Otherwise, start it from the repository root:

```bash
python3 dashboard/server.py --port 8770
```

For rehearsal, the [saved-evidence chapter](http://127.0.0.1:8770/?view=presentation&stage=evidence) opens directly.

The chapters cover the research question, study design, saved results, original evidence, deployment implications, and limits and next steps. Advance manually using **Next chapter**, **Previous**, or the chapter buttons. With focus outside interactive controls, **Right/Left arrow** moves next/back.

**Projector view** changes the page to a focused presentation layout; it does not activate browser fullscreen. **Esc** leaves projector view, including when a button has focus. **Full dashboard** returns to the regular interactive views.

The evidence chapter defaults to saved Qwen3-4B responses for `S035`, rule `R3`, actual turn 7. Choose a model, condition or recorded turn, then use **Reveal saved replies & grades**. The default pair illustrates the requirement to wrap the entire reply in double quotation marks, comparing the English control with all-Hindi evidence. **Open the full conversation** shows the surrounding transcript. This is a selected example, not a new inference or proof of the aggregate effect.

Keep the existing server terminal running. Frontend JavaScript and CSS are read from this folder on each request, so presentation-interface updates require only reloading the browser page. The data bundle is unchanged.

## Merge just this folder

Only files inside `dashboard/` are needed. Include the compressed `data/` files and their manifest; they are the real reviewed study evidence, not a sample. The folder is about 6 MB. Do not copy a virtual environment, `node_modules`, Python caches or the original `runs/` folders.

After copying this folder into your chosen Git branch, stage it explicitly:

```bash
git add dashboard/
git diff --cached --stat
```

No edits to the root requirements, analysis code, grading pipeline or other repository files are necessary. This implementation also runs when copied outside the repository.
