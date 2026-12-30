# Token Worldcup

[![Quarto CI](https://github.com/trvny/trvny/actions/workflows/quarto.yml/badge.svg?branch=main)](https://github.com/trvny/trvny/actions/workflows/quarto.yml) [![Quarto](https://img.shields.io/badge/Quarto-39729E?style=flat-square&logo=quarto&logoColor=white)](https://quarto.org/) [![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=flat-square&logo=javascript&logoColor=white)](https://developer.mozilla.org/en-US/docs/Web/JavaScript)

[Token Worldcup](https://bartek.lol/teksty/token-worldcup/) measures tokens for **the same facts in 27 languages**. English = 100 per tokenizer. Tokenizer overhead, **not** a language-quality or model ranking.

## Source of truth

| File | Role |
| --- | --- |
| `token-worldcup.qmd` | **Only maintained corpus** and report source |
| `effort-matrix.qmd` | Model/effort cost matrix |
| `*.html` | Generated Quarto output, checked by CI |
| `recount-openai-tokens.mjs` | `gpt-tokenizer` counts |
| `recount-open-tokenizers.py` | DeepSeek, Kimi, GLM, Qwen, MiniMax, Mistral: official tokenizers, pinned + SHA-256; `--check` also verifies the API snapshot |
| `recount-api-tokens.py` + `api-token-counts.json` | What current API models count on this corpus (`usage.prompt_tokens`, framing subtracted) |
| `recount-claude-tokens.py` + `claude-*-token-counts.json` | Anthropic `count_tokens` measurement and audited snapshots |

## Recount / verify

```sh
cd pages/token-worldcup
set -e
npm ci
npm run check:openai
python -m pip install -r requirements.txt
python recount-open-tokenizers.py --check
python recount-claude-tokens.py --dry-run
```

- [Quarto CI](../../.github/workflows/quarto.yml): deterministic counts; push/PR CI also rejects stale rendered HTML, but manually dispatched `check` skips the HTML drift gate.
- Quarto version: [`Dockerfile`](Dockerfile), bumped by Dependabot. The PR stays red until both reports are re-rendered with that version. `iconify`: weekly extension updater, needs `source` in `_extension.yml`.
- Claude `--dry-run` validates inputs only: after corpus changes, run a real Anthropic recount, audit/update `claude-*-token-counts.json` and rerender the report.
- A model name goes on a column only with a measurement behind it: `api-token-counts.json`, or the model's own open tokenizer. `--check` holds the measured counts to the columns (`API_COLUMNS`); labels are on you.
- New API model: `python recount-api-tokens.py <id> ...` (`ORCAROUTER_API_KEY`, or `--base-url`/`--key-env`). Gateways jitter by a token or two, so every sample needs three equal readings. Gemini and MiniMax M4 do not frame consistently through OrcaRouter and are left out; the MiniMax column is the open M3.1 Flash tokenizer.
- Prompt/chat-template counts are a future benchmark, not measured here.
