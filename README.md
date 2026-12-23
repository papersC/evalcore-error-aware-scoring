# EvalCore: error-aware scoring for automated website quality assessment

Code, benchmark and results needed to reproduce the error-aware website quality scores.

| Folder | Content |
|---|---|
| `evalcore/` | Source of the EvalCore framework (Node.js): measurement modules, scoring, web interface and tests |
| `code/` | Benchmark generator (template repair, fault injection, measurement), the error-aware score and the analysis scripts |
| `results/` | Raw measurements of all benchmark pages and the analysis output |

## Code

| File | Purpose |
|---|---|
| `code/normalise.js`, `code/run_seeds.sh` | Repair of the website templates |
| `code/bench.js`, `code/lib.js`, `code/run_bench.sh` | Fault injection and measurement with EvalCore |
| `code/bench_hc.js` | Second measurement with HTML_CodeSniffer (needs `HTMLCS=path/to/HTMLCS.js`) |
| `code/score_range.py` | The error-aware score with pattern-matched and template-level calibration |
| `code/analyse.py`, `code/real_sites.py`, `code/figures.py` | Analysis and figures |
| `code/simulate_faults.py` | Simulation that fixed the smoothing weight and the number of page conditions |
| `code/w3c_run.js` | Run on the W3C ACT test cases |

## Reproduce the results

    cd code
    python real_sites.py ../results ../results/real_sites.json 200
    python analyse.py ../results ../results/analysis.json 200
    python figures.py ../results ../results/analysis.json ../results/real_sites.json ../figures

`analyse.py` needs about one hour on two processor cores. Section names (e.g., `main shift`) after the number of
repetitions restrict the run. Python 3.13 with NumPy, SciPy, scikit-learn and Matplotlib.

New measurements also need Node.js 22, Chrome and the EvalCore source (`EVALCORE=../evalcore`). Run `npm install`
in `evalcore/` and copy `.env.example` to `.env` first.

The website templates have no licence file in their source repository and are therefore not included.
`results/accepted_templates.txt` lists the 49 templates that were used.
