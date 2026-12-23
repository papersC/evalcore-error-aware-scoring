"""Scores the saved reports of four real websites. python real_sites.py <results folder> <out.json>"""
import json, sys
from analyse import *
SITES = {"Al Jalila Foundation": [5, 4, 4, 4, 4, 4, 4, 1, 3, 0], "Wikipedia": [5, 5, 5, 5, 5, 5, 4, 5, 1, 0], "Sharaf DG": [3, 4, 3, 4, 4, 5, NM, 0, 0, 0], "UAE government portal": [5, 5, 3, 4, 5, 5, NM, 0, 1, 0]}
if __name__ == "__main__":
    rows, obs, true, seeds = load("main"); o = np.array(list(SITES.values())); rec = {k: [] for k in SITES}
    for i in range(SPLITS):
        rng = np.random.default_rng([11, i]); u = rng.permutation(np.unique(seeds)); fit = np.isin(seeds, u[: round(len(u) * 4 / 7)])
        e = error_aware(obs[fit], true[fit], obs[~fit], true[~fit], o, ALPHA, seed=i)
        for k, n in enumerate(SITES): rec[n].append([e["point"][k], e["lo"][k], e["hi"][k], *e["ratings"][k]])
    out = {n: dict(plain=float(composite(o[k : k + 1])[0][0]), dims=composite(o[k : k + 1])[1][0].tolist(), point=float(np.mean(rec[n], 0)[0]), lo=float(np.mean(rec[n], 0)[1]), hi=float(np.mean(rec[n], 0)[2]), ratings=np.mean(rec[n], 0)[3:].tolist()) for k, n in enumerate(SITES)}
    Path(OUT).write_text(json.dumps(out, indent=1)); print(json.dumps(out))
