"""Analysis of the benchmark. python analyse.py <results folder> <out.json> [repetitions] [section ...]"""
import json, sys, warnings, multiprocessing as mp, numpy as np
from pathlib import Path
from scipy.optimize import linprog
from score_range import *

R = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("."); OUT = Path(sys.argv[2]) if len(sys.argv) > 2 else Path("out.json"); SPLITS = int(sys.argv[3]) if len(sys.argv) > 3 else 200
ALPHA = 0.10; PM, PC = 0.10, 0.05 # default loss rates: module, single criterion
warnings.filterwarnings("ignore", message="Mean of empty slice"); warnings.filterwarnings("ignore", message="All-NaN")
MODULES = [[0, 1, 2, 3, 4], [5, 7], [6], [8, 9]]  # accessibility, Lighthouse, mobile layout, security


def rows_of(name):
    rows = {}
    for f in sorted(R.glob(name + "_[0-9].jsonl")):
        for l in open(f): x = json.loads(l); rows[(x["k"], x.get("rep", 0))] = x
    return [rows[k] for k in sorted(rows)]


def load(name):
    rows = rows_of(name)
    obs = np.array([[r["obs"][c]["score"] if r["obs"][c]["status"] == "scored" else (NA if r["obs"][c]["status"] == "not-applicable" else NM) for c in CRITERIA] for r in rows])
    return rows, obs, np.array([[NA if r["ts"][c] is None else r["ts"][c] for c in CRITERIA] for r in rows]), np.array([r["seed"] for r in rows])


def band(p): return np.select([p >= 100 - 1e-9, p >= 90, p >= 70, p >= 40, p >= 10], [5, 4, 3, 2, 1], 0)


def second_engine(name, rows, obs):
    """Observed levels when HTML_CodeSniffer replaces axe-core for images, contrast and control names."""
    o = obs.copy(); hc = rows_of("hc_" + name)
    for i, (r, h) in enumerate(zip(rows, hc)):
        assert (r["k"], r["seed"]) == (h["k"], h["seed"]); m = r["obs"]; n = dict(h["hc"]); n["A1"] += sum(v for c, v in n["codes"].items() if c.endswith("1_1_1.H30.2"))
        tot = {"A1": m["A1"]["total"], "A2": m["A2"]["total"] + (m["A2"]["review"] or 0), "A5": m["A5"]["total"]}
        for c in tot: o[i, CRITERIA.index(c)] = int(band(100 * (1 - min(n[c], tot[c]) / tot[c])))
    return o


def drop(obs, p_module, p_criterion, rng):
    o = obs.copy(); n = len(o)
    for m in MODULES: o[np.ix_(rng.random(n) < p_module, m)] = NM
    o[rng.random(o.shape) < p_criterion] = NM
    return o


def rating(x): return np.digitize(np.round(x, 2), RATINGS)


def quantile_fit(X, y, tau, penalty=0.5):
    """Linear quantile regression with an L1 penalty, solved as a linear program."""
    n, k = X.shape; cost = np.r_[0, 0, np.full(2 * k, penalty), np.full(n, tau), np.full(n, 1 - tau)]
    r = linprog(cost, A_eq=np.c_[np.ones(n), -np.ones(n), X, -X, np.eye(n), -np.eye(n)], b_eq=y, bounds=(0, None), method="highs").x
    return lambda Z: r[0] - r[1] + Z @ (r[2:2 + k] - r[2 + k:2 + 2 * k])


def ridge_fit(X, y, lam=10): m = X.mean(0); w = np.linalg.solve((X - m).T @ (X - m) + lam * np.eye(X.shape[1]), (X - m).T @ (y - y.mean())); return lambda Z: y.mean() + (Z - m) @ w


def forest_fit(X, y, C, Z, taus, rng, trees=100, leaf=5):
    """Quantile regression forest (Meinshausen): weights of the training pages from shared leaves, then weighted quantiles."""
    from sklearn.ensemble import RandomForestRegressor
    f = RandomForestRegressor(trees, min_samples_leaf=leaf, max_features=0.5, random_state=int(rng.integers(1 << 31)), n_jobs=1).fit(X, y); L = f.apply(X); o = np.argsort(y); out = []
    for D in (C, Z):
        W = np.zeros((len(D), len(X))); A = f.apply(D)
        for t in range(trees): m = A[:, t][:, None] == L[:, t][None]; W += m / m.sum(1, keepdims=True)
        c = np.cumsum(W[:, o] / trees, 1); out += [f.predict(D), *[y[o][np.minimum((c < q - 1e-9).sum(1), len(y) - 1)] for q in taus]]
    return out


def features(o, mu): return np.c_[np.where(o < 6, o, mu), o >= 6].astype(float)


def clip(l, h): return np.clip(np.minimum(l, h), 0, 5), np.clip(np.maximum(l, h), 0, 5)


def regression(of, yf, oc, yc, on, kind, alpha, matched, rng=None, lam=10, groups=None):
    """Conformal regression on the criteria. matched: one model and one margin for every pattern of missing criteria."""
    mu = np.array([c[c < 6].mean() if (c < 6).any() else 2.5 for c in of.T]); p, lo, hi = (np.empty(len(on)) for _ in range(3)); M = on == NM
    for m in (np.unique(M, axis=0) if matched else [None]):
        r = np.arange(len(on)) if m is None else np.flatnonzero((M == m).all(1)); keep = slice(None) if m is None else np.r_[~m, ~m]; F = lambda o: features(o, mu)[:, keep]; X, C, Z = F(of), F(oc), F(on[r])
        if kind == "ridge": f = ridge_fit(X, yf, lam); q = conformal_q(np.abs(yc - f(C)), alpha, groups); p[r] = f(Z); lo[r], hi[r] = clip(f(Z) - q, f(Z) + q)
        elif kind == "forest":
            _, a, b, z, u, v = forest_fit(X, yf, C, Z, (alpha / 2, 1 - alpha / 2), rng); q = conformal_q(np.maximum(a - yc, yc - b), alpha); p[r] = z; lo[r], hi[r] = clip(np.minimum(u - q, z), np.maximum(v + q, z))
        else: a, b = quantile_fit(X, yf, alpha / 2), quantile_fit(X, yf, 1 - alpha / 2); q = conformal_q(np.maximum(a(C) - yc, yc - b(C)), alpha, groups); lo[r], hi[r] = clip(a(Z) - q, b(Z) + q); p[r] = (lo[r] + hi[r]) / 2
    return p, lo, hi


def judge(p, l, h, y, miss, alpha):
    ins = (y >= l - 1e-9) & (y <= h + 1e-9); g = lambda v, m: v[m].mean() if m.any() else np.nan
    i, j = np.triu_indices(len(y), 1); dif = np.abs(y[i] - y[j]) > 1e-9; sep = (l[i] > h[j]) | (l[j] > h[i]); bad = np.sign(p[i] - p[j]) * np.sign(y[i] - y[j]) < 0
    cls = rating(h) - rating(l) + 1; good, pa, la = y >= 3, p >= 3, l >= 3
    return dict(classes=cls.mean(), one_class=(cls == 1).mean(), accept=pa.mean(), accept_bad=g(~good, pa), accept_low=la.mean(), accept_low_bad=g(~good, la), good_accept=g(pa, good), good_accept_low=g(la, good), good_reject_low=g(h < 3, good), bad_accept=g(pa, ~good), bad_accept_low=g(la, ~good), reject_low=g(good, h < 3), undecided=((l < 3) & (h >= 3)).mean(), coverage=ins.mean(), width=(h - l).mean(), score=interval_score(l, h, y, alpha).mean(), mae=np.abs(p - y).mean(), bias=(p - y).mean(), rating=(rating(p) == rating(y)).mean(), high=(rating(p) > rating(y)).mean(),
                cov0=g(ins, miss == 0), cov1=g(ins, (miss > 0) & (miss < 3)), cov3=g(ins, miss > 2), w0=g(h - l, miss == 0), w3=g(h - l, miss > 2), low=g(ins, y < 2.5), mid=g(ins, (y >= 2.5) & (y < 3.5)), top=g(ins, y >= 3.5),
                blow=g(p - y, y < 2.5), btop=g(p - y, y >= 3.5), separated=sep[dif].mean(), wrong_sep=bad[sep & dif].mean() if (sep & dif).any() else 0.0, wrong_all=bad[dif].mean())


def groups(seeds, rng, sizes=(0.4, 0.3)):
    u = rng.permutation(np.unique(seeds)); a, b = int(sizes[0] * len(u)), int((sizes[0] + sizes[1]) * len(u)); return u[:a], u[a:b], u[b:]


def one_split(obs, true, seeds, rng, loss=(PM, PC), alpha=ALPHA, test=None, n_lab=None, methods="all", fit_obs=None):
    """Fit, calibration and test pages never share a template. Labelled pages are complete; the test pages and, for the
    unmatched methods, also the labelled pages lose criteria at the same rates."""
    a, b, c = groups(seeds, rng); fit, cal = np.flatnonzero(np.isin(seeds, a)), np.flatnonzero(np.isin(seeds, b))
    if n_lab: fit, cal = rng.permutation(fit)[: round(n_lab * 4 / 7)], rng.permutation(cal)[: round(n_lab * 3 / 7)]
    to, tt, ts = (obs, true, seeds) if test is None else test; k = np.isin(ts, c); lab = obs if fit_obs is None else fit_obs; lost = drop(lab, *loss, rng)
    on, tn = drop(to, *loss, rng)[k], tt[k]; y, plain = composite(tn)[0], composite(on)[0]; ok = ~np.isnan(plain); page = np.flatnonzero(k)[ok]; on, y, plain = on[ok], y[ok], plain[ok]; miss = (on == NM).sum(1)
    yt = composite(true)[0]; yf, yc = yt[fit], yt[cal]; sd = int(rng.integers(1 << 30)); res = {}
    e = error_aware(lab[fit], true[fit], lab[cal], true[cal], on, alpha, seed=sd); res["Proposed"] = (e["point"], e["lo"], e["hi"])
    if methods == "proposed": return {m: judge(*v, y, miss, alpha) for m, v in res.items()}
    lo, hi = best_to_worst(on); res["Best to worst"] = (plain, lo, hi)
    pf, pc = composite(lost[fit])[0], composite(lost[cal])[0]; f1, c1 = ~np.isnan(pf), ~np.isnan(pc); h = np.polynomial.polynomial.Polynomial.fit(pf[f1], yf[f1], 1); q = conformal_q(np.abs(yc[c1] - h(pc[c1])), alpha); res["Corrected margin"] = (h(plain), *clip(h(plain) - q, h(plain) + q))
    res["Criterion regression"] = regression(lost[fit], yf, lost[cal], yc, on, "ridge", alpha, False); res["Matched regression"] = regression(lab[fit], yf, lab[cal], yc, on, "ridge", alpha, True)
    res["Without calibration"] = (e["point"], e["lo0"], e["hi0"])
    if methods in ("all", "pages"):
        if methods == "all": res["Matched random forest"] = regression(lab[fit], yf, lab[cal], yc, on, "forest", alpha, True, rng)
        v = error_aware(lab[fit], true[fit], lab[cal], true[cal], on, alpha, seed=sd, groups=seeds[cal]); res["Template calibration"] = (v["point"], v["lo"], v["hi"])
        if methods == "all": res["Matched regression, template calibration"] = regression(lab[fit], yf, lab[cal], yc, on, "ridge", alpha, True, groups=seeds[cal]); res["Matched quantile regression, template calibration"] = regression(lab[fit], yf, lab[cal], yc, on, "quantile", alpha, True, groups=seeds[cal])
        a0, b0 = np.quantile(yf, [alpha / 2, 1 - alpha / 2]); q = conformal_q(np.maximum(a0 - yc, yc - b0), alpha); res["No scan"] = (np.full(len(y), yf.mean()), np.full(len(y), max(a0 - q, 0)), np.full(len(y), min(b0 + q, 5)))
        res["Quantile regression"] = regression(lost[fit], yf, lost[cal], yc, on, "quantile", alpha, False); res["Matched quantile regression"] = regression(lab[fit], yf, lab[cal], yc, on, "quantile", alpha, True)
        v = error_aware(lab[fit], true[fit], lab[cal], true[cal], on, alpha, seed=sd, lam2=np.inf); res["Without page condition"] = (v["point"], v["lo"], v["hi"])
        g = ~(lost[cal] == NM).all(1); v = error_aware(lost[fit], true[fit], lost[cal][g], true[cal][g], on, alpha, seed=sd, matched=False); res["Without matched patterns"] = (v["point"], v["lo"], v["hi"])
    if methods in ("raw", "pages"): return (res, y, miss) if methods == "raw" else (res, y, on, page)
    return {m: judge(*v, y, miss, alpha) for m, v in res.items()}


def pages(obs, true, seeds, n=None, seed=7, loss=(PM, PC)):
    """Per page: mean interval score of every method over the repetitions; coverage by failed module; bootstrap over templates."""
    def f(g):
        r, y, on, page = one_split(obs, true, seeds, g, loss=loss, methods="pages"); W = {m: interval_score(l, h, y, ALPHA) for m, (p, l, h) in r.items()}; p, l, h = r["Proposed"]
        return page, W, np.abs(r["Proposed"][0] - y), np.abs(r["Matched regression"][0] - y), (y >= l - 1e-9) & (y <= h + 1e-9), np.stack([(on[:, m] == NM).all(1) for m in MODULES], 1), (on == NM).sum(1)
    global _fn; _fn = f
    with mp.get_context("fork").Pool(2) as pool: rs = pool.map(_one, [[seed, i] for i in range(n or SPLITS)], chunksize=5)
    N = len(obs); pg = np.concatenate([r[0] for r in rs]); cnt = np.maximum(np.bincount(pg, minlength=N), 1); u, t = np.unique(seeds, return_inverse=True); out = {"diff": {}}
    avg = lambda v: np.bincount(pg, np.concatenate(v), N) / cnt; tm = lambda v: np.bincount(t, v) / np.bincount(t); b = np.random.default_rng(3).integers(0, len(u), (10000, len(u))); P = tm(avg([r[1]["Proposed"] for r in rs]))
    for m in rs[0][1]:
        if m != "Proposed": q = tm(avg([r[1][m] for r in rs])); rel = 1 - P[b].mean(1) / q[b].mean(1); out["diff"][m] = dict(rel=float(1 - P.mean() / q.mean()), ci=np.percentile(rel, [2.5, 97.5]).tolist(), better=float((P < q).mean()))
    ins = np.concatenate([r[4] for r in rs]); mod = np.concatenate([r[5] for r in rs]); one = mod.sum(1) == 1; out["module"] = {k: [float(ins[mod[:, j] & one].mean()), int((mod[:, j] & one).sum())] for j, k in enumerate(("accessibility", "Lighthouse", "mobile", "security"))}; out["module"]["none"] = [float(ins[~mod.any(1)].mean()), int((~mod.any(1)).sum())]; out["module"]["several"] = [float(ins[mod.sum(1) > 1].mean()), int((mod.sum(1) > 1).sum())]
    return out


_fn = None
def _one(a): return _fn(np.random.default_rng(a))


def repeat(fn, n=None, seed=7, raw=False):
    """Mean and 5th and 95th percentile over n repetitions, computed by two forked processes."""
    global _fn; _fn = fn
    with mp.get_context("fork").Pool(2) as pool: rs = pool.map(_one, [[seed, i] for i in range(n or SPLITS)], chunksize=5)
    out = {m: {k: [float(np.nanmean([r[m][k] for r in rs])), float(np.nanpercentile([r[m][k] for r in rs], 5)), float(np.nanpercentile([r[m][k] for r in rs], 95))] for k in rs[0][m]} for m in rs[0]}
    if raw: OUT.with_name("repetitions.json").write_text(json.dumps([{m: {k: float(v) for k, v in r[m].items()} for m in r} for r in rs]))
    if raw: OUT.with_name("repetitions.json").write_text(json.dumps([{m: {k: float(v) for k, v in r[m].items()} for m in r} for r in rs]))
    if raw: out["_wins"] = {m: {k: float(np.mean([r["Proposed"][k] < r[m][k] for r in rs])) for k in ("score", "width")} for m in rs[0] if m != "Proposed"}
    return out


def sensitivity(obs, true, seeds, rng):
    """Interval score of the two strongest methods for other smoothing weights, page conditions and ridge penalties."""
    a, b, c = groups(seeds, rng); f, k = np.isin(seeds, a), np.isin(seeds, b); on = drop(obs, PM, PC, rng)[np.isin(seeds, c)]; y = composite(true[np.isin(seeds, c)])[0]; ok = ~(on == NM).all(1); on, y = on[ok], y[ok]; miss = (on == NM).sum(1); Y = composite(true)[0]; out = {}; sd = int(rng.integers(1 << 30))
    for g, l2 in [(3, 1), (3, 2), (3, 5), (3, 10), (3, 20), (2, 5), (4, 5)]: e = error_aware(obs[f], true[f], obs[k], true[k], on, ALPHA, seed=sd, lam2=l2, groups=None, conditions=g); out[f"Proposed {g} {l2}"] = judge(e["point"], e["lo"], e["hi"], y, miss, ALPHA)
    for lam in (0.1, 1, 3, 10, 30, 100): out[f"Ridge {lam}"] = judge(*regression(obs[f], Y[f], obs[k], Y[k], on, "ridge", ALPHA, True, lam=lam), y, miss, ALPHA)
    return out


def relabel(main, shift, rng, n, merge=False):
    """n labelled pages of the shifted kind (half error model, half calibration) are added; tested on other templates."""
    (o1, t1, s1), (o2, t2, s2) = main, shift; u = rng.permutation(np.unique(s2)); held = u[: len(u) // 2]; test = np.isin(s2, held); pool = rng.permutation(np.flatnonzero(~test))[:n]; m = rng.permutation(np.flatnonzero(~np.isin(s1, held)))
    if n == 0: a = (o1[m[::2]], t1[m[::2]], o1[m[1::2]], t1[m[1::2]])
    else: i, j = pool[: n // 2], pool[n // 2:]; a = (np.r_[o1[m[::2]], o2[i]], np.r_[t1[m[::2]], t2[i]], np.r_[o1[m[1::2]], o2[j]], np.r_[t1[m[1::2]], t2[j]]) if merge else (np.r_[o1[m], o2[i]], np.r_[t1[m], t2[i]], o2[j], t2[j])
    on = drop(o2, PM, PC, rng)[test]; y = composite(t2[test])[0]; k = ~(on == NM).all(1); e = error_aware(*a, on[k], ALPHA, seed=int(rng.integers(1 << 30))); return {"Proposed": judge(e["point"], e["lo"], e["hi"], y[k], (on[k] == NM).sum(1), ALPHA)}


if __name__ == "__main__":
    want = sys.argv[4:]; res = json.loads(OUT.read_text()) if OUT.exists() else {}; do = lambda s: not want or s in want; save = lambda: OUT.write_text(json.dumps(res, indent=1))
    rows, obs, true, seeds = load("main"); sr, so, st, ss = load("shift"); h1 = second_engine("main", rows, obs); h2 = second_engine("shift", sr, so)
    if do("main"): res["default"] = repeat(lambda g: one_split(obs, true, seeds, g), raw=True); res["none"] = repeat(lambda g: one_split(obs, true, seeds, g, loss=(0, 0))); save()
    if do("pages"): res["pages"] = pages(obs, true, seeds); save()
    if do("missing"): res["missing"] = {str(p): repeat(lambda g, p=p: one_split(obs, true, seeds, g, loss=(p, PC if p else 0), methods="core")) for p in (0.0, 0.1, 0.2, 0.3, 0.4)}; save()
    if do("levels"): res["levels"] = {str(a): repeat(lambda g, a=a: one_split(obs, true, seeds, g, alpha=a, methods="core")) for a in (0.05, 0.1, 0.2, 0.3, 0.4)}; save()
    if do("size"): res["size"] = {str(n): repeat(lambda g, n=n: one_split(obs, true, seeds, g, n_lab=n, methods="core")) for n in (35, 70, 105, 140, 175, 210, 245)}; save()
    if do("shift"):
        res["shift"] = repeat(lambda g: one_split(obs, true, seeds, g, test=(so, st, ss), methods="core"))
        def blend(g, p): k = g.permutation(len(so))[: round(p * len(so))]; j = g.permutation(len(obs))[: round((1 - p) * len(so))]; return np.r_[so[k], obs[j]], np.r_[st[k], true[j]], np.r_[ss[k], seeds[j]]
        res["blend"] = {str(p): repeat(lambda g, p=p: one_split(obs, true, seeds, g, test=blend(g, p), methods="core")) for p in (0.0, 0.25, 0.5, 0.75, 1.0)}
        res["relabel"] = {str(n): repeat(lambda g, n=n: relabel((obs, true, seeds), (so, st, ss), g, n)) for n in (0, 20, 30, 40)}; res["merge"] = {str(n): repeat(lambda g, n=n: relabel((obs, true, seeds), (so, st, ss), g, n, True)) for n in (20, 40)}; save()
    if do("informative"):
        u = np.array([r["u"] for r in rows]); res["informative"] = {"random": repeat(lambda g: one_split(obs, true, seeds, g, loss=(0.2, PC), methods="core")), "careless": repeat(lambda g: one_split(obs, true, seeds, g, loss=(0.4 * u, PC), methods="core"))}; save()
    if do("extra"):
        res["pages40"] = pages(obs, true, seeds, loss=(0.4, PC)); res["sensitivity"] = repeat(lambda g: sensitivity(obs, true, seeds, g)); save(); old = dict(DIMENSIONS); DIMENSIONS.clear(); DIMENSIONS["all"] = list(range(10)); res["equal_weights"] = repeat(lambda g: one_split(obs, true, seeds, g, methods="core")); DIMENSIONS.clear(); DIMENSIONS.update(old); save()
    if do("engine"):
        yy = composite(true)[0]; res["engine"] = dict(plain_axe=float((composite(obs)[0] - yy).mean()), plain_hcs=float((composite(h1)[0] - yy).mean()), exact_axe={c: float((obs[:, i] == true[:, i]).mean()) for i, c in enumerate(CRITERIA[:5])}, exact_hcs={c: float((h1[:, i] == true[:, i]).mean()) for i, c in enumerate(CRITERIA[:5])}, changed=float((h1[:, [0, 1, 4]] != obs[:, [0, 1, 4]]).mean()), higher=float((h1[:, [0, 1, 4]] > obs[:, [0, 1, 4]]).mean()),
                             own=repeat(lambda g: one_split(h1, true, seeds, g, methods="core")), other=repeat(lambda g: one_split(h1, true, seeds, g, fit_obs=obs, methods="core"))); save()
    print("saved", OUT)
