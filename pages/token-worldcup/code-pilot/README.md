# Code pilot

Same small program ([`spec.md`](spec.md)) in 14 languages, standard library only. Measures **static token weight** of one
source file. Results: [`RESULTS.md`](RESULTS.md).

```sh
./run.sh                 # all versions must print expected.txt (CI: code-pilot.yml)
python measure.py        # needs ../requirements.txt; ORCAROUTER_API_KEY for the Claude column
```

## Reading it

- Ratios between languages are close across tokenizers, unlike the natural-language report. Exception: Claude puts C#
  and Java well above the rest (149 vs ~126, 200 vs ~170).
- One task, one author (Claude wrote all 14), no formatter gate, no project files: treat gaps of ~20% as noise.
- Static size is **not** agent cost. Published agent runs put the weight elsewhere: compile/test loops, familiarity,
  type systems ([Wu, Anderson, Guha](https://arxiv.org/abs/2607.22807),
  [mame/ai-coding-lang-bench](https://github.com/mame/ai-coding-lang-bench)).

## Next, if worth it

1. **Project weight**: manifests, config, boilerplate per language, and per framework (same UI component in
   React/Vue/Svelte/Angular; same JSON endpoint in Express/FastAPI/Spring/ASP.NET/Gin). Frameworks differ mostly here.
2. **Agent load**: same change request on an existing project per language; record input/output tokens, turns, failed
   builds, pass rate. Needs repeated runs (10+ per cell) and a fixed agent + model, so it costs real quota.
3. More tasks of different shape (HTTP + JSON, concurrency, refactor), ideally not written by the model being measured.
