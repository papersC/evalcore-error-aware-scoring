"""Error-aware scoring: turns the scores of an automatic website checker into a score with a range.

Criterion states: 0..5 = level, 6 = the criterion does not apply (true side only).
Observed states: 0..5 = level, 6 = not applicable, 7 = not measured.
"""
import numpy as np

CRITERIA = ["A1", "A2", "A3", "A4", "A5", "A12", "A14", "A15", "A17", "A19"]
DIMENSIONS = {"accessibility": [0, 1, 2, 3, 4], "performance": [5, 6, 7], "security": [8, 9]}
NA, NM = 6, 7
RATINGS = np.array([2.0, 3.0, 3.5, 4.5])  # Poor < 2 <= Needs Improvement < 3 <= Acceptable < 3.5 <= Good < 4.5 <= Excellent


def composite(levels):
    """Mean of the dimension means, levels that are not 0..5 are left out (the rule that EvalCore uses)."""
    x = np.asarray(levels, float)
    ok = x < 5.5
    total = np.zeros(x.shape[:-1]); n = np.zeros(x.shape[:-1]); dims = []
    for idx in DIMENSIONS.values():
        k = ok[..., idx].sum(-1)
        s = np.where(ok[..., idx], x[..., idx], 0).sum(-1)
        m = np.divide(s, k, out=np.full(k.shape, np.nan), where=k > 0)
        dims.append(m); total += np.where(k > 0, s / np.maximum(k, 1), 0); n += k > 0
    return np.divide(total, n, out=np.full(n.shape, np.nan), where=n > 0), np.stack(dims, -1)


def page_condition(obs, cuts=None, groups=3):
    """General condition of the page as seen by every criterion: the mean observed level of the OTHER criteria, cut into groups."""
    ok = obs < 5.5; x = np.where(ok, obs, 0).astype(float)
    n = ok.sum(1, keepdims=True) - ok; s = x.sum(1, keepdims=True) - x
    m = np.divide(s, n, out=np.full(s.shape, np.nan), where=n > 0)
    if cuts is None: cuts = np.nanquantile(m, np.arange(1, groups) / groups)
    return np.where(np.isnan(m), groups // 2, np.digitize(m, cuts)), cuts


def fit_error_model(obs, true, lam1=1.0, lam2=5.0, groups=3):
    """P(true state | observed state, page condition) for every criterion, from pages whose true level is known.
    Rare cases are smoothed in two steps: by the share of every true state, then by the model without page condition.
    'Not measured' uses all labelled pages of the same page condition. lam2 = inf switches the page condition off."""
    g, cuts = page_condition(obs, groups=groups); n_c = obs.shape[1]; P = np.zeros((n_c, 8, groups, 7))
    for c in range(n_c):
        marg = np.bincount(true[:, c], minlength=7) + 1 / 7
        marg = marg / marg.sum()
        for o in range(8):
            rows = np.ones(len(obs), bool) if o == NM else obs[:, c] == o
            n = np.bincount(true[rows, c], minlength=7); base = (n + lam1 * marg) / (n.sum() + lam1)
            for k in range(groups):
                m = np.bincount(true[rows & (g[:, c] == k), c], minlength=7)
                P[c, o, k] = base if np.isinf(lam2) else (m + lam2 * base) / (m.sum() + lam2)
    return P, cuts


def simulate(model, obs, draws=2000, seed=0):
    """Draws possible true states for every page and returns the composite of every draw (pages x draws) and of every dimension."""
    P, cuts = model; g, _ = page_condition(obs, cuts, P.shape[2])
    rng = np.random.default_rng(seed); n, n_c = obs.shape; x = np.empty((n, draws, n_c), np.int8)
    for c in range(n_c):
        q = np.cumsum(P[c][obs[:, c], g[:, c]], -1); u = np.sort(rng.random((n, draws)), 1)
        for i in range(n): x[i, :, c] = rng.permutation(np.minimum(np.searchsorted(q[i], u[i]), 6))
    return composite(x)


def conformal_q(scores, alpha, groups=None):
    """Finite-sample quantile of split conformal prediction (infinite when there are too few calibration scores).
    groups (one label per score, e.g. the template of the page): every group has the same total weight, therefore the
    quantile is valid for a page of a new group when the groups are exchangeable, also if pages of one group are alike."""
    if groups is None:
        n = len(scores); k = int(np.ceil((n + 1) * (1 - alpha) - 1e-9)); return np.inf if k > n else np.sort(scores)[k - 1]
    _, g, n = np.unique(groups, return_inverse=True, return_counts=True); o = np.argsort(scores)
    w = np.cumsum(1 / n[g][o] / (len(n) + 1)); k = np.searchsorted(w, 1 - alpha - 1e-9); return np.inf if k >= len(w) else scores[o][k]


def interval_score(lo, hi, y, alpha):
    return (hi - lo) + 2 / alpha * np.maximum(lo - y, 0) + 2 / alpha * np.maximum(y - hi, 0)


def best_to_worst(obs):
    """Measured levels are taken as correct, a criterion that was not measured may take any level from 0 to 5."""
    lo = np.where(obs == NM, 0, obs); hi = np.where(obs == NM, 5, obs)
    return composite(lo)[0], composite(hi)[0]


def draw_table(model, obs, draws, rng):
    """Draws of the true state for every criterion, for both cases (measured, not measured) and for every page condition."""
    P, cuts = model; n, n_c = obs.shape; G = P.shape[2]; t = np.empty((n_c, 2, G, n, draws), np.int8)
    for c in range(n_c):
        for k in range(2):
            o = obs[:, c] if k == 0 else np.full(n, NM)
            for g in range(G):
                q = np.cumsum(P[c, o, g], -1); u = rng.random((n, draws), np.float32)
                t[c, k, g] = np.minimum((u[:, :, None] > q[:, None, :]).sum(-1), 6)
    return t


def composite_draws(model, table, obs, mask):
    """Composite scores of the draws when the criteria in mask are not measured."""
    P, cuts = model; o = obs.copy(); o[:, mask] = NM; g, _ = page_condition(o, cuts, P.shape[2]); n = len(o); r = np.arange(n)
    x = np.stack([table[c, int(mask[c]), g[:, c], r] for c in range(o.shape[1])], -1)
    return composite(x)


def error_aware(obs_fit, true_fit, obs_cal, true_cal, obs_new, alpha=0.1, draws=1000, seed=0, matched=True, groups=None, conditions=3, **kw):
    """Error-aware score with pattern-matched calibration.

    The labelled pages are completely measured. Every pattern of missing criteria that occurs in obs_new is copied to all
    calibration pages, therefore every pattern has a margin of its own. matched=False uses the labelled pages as they are
    (one margin for all pages; they should then contain missing criteria like the new pages).
    groups: template of every calibration page, see conformal_q."""
    rng = np.random.default_rng(seed); model = fit_error_model(obs_fit, true_fit, groups=conditions, **kw); y = composite(true_cal)[0]; a = [alpha / 2, 1 - alpha / 2]
    new = obs_new.copy(); M = new == NM; tn = draw_table(model, np.where(M, NA, new), draws, rng); n = len(new)
    out = {k: np.empty(n) for k in ("point", "lo", "hi", "lo0", "hi0", "q")}; out["ratings"] = np.zeros((n, 5))
    if matched: tc = draw_table(model, obs_cal, draws, rng)
    else:
        mc = obs_cal == NM; tc = draw_table(model, np.where(mc, NA, obs_cal), draws, rng); e = np.empty(len(obs_cal))
        for m in np.unique(mc, axis=0):
            r = np.flatnonzero((mc == m).all(1)); s = composite_draws(model, tc[:, :, :, r], obs_cal[r], m)[0]; l, u = np.nanquantile(s, a, axis=1); e[r] = np.maximum(l - y[r], y[r] - u)
        q0 = conformal_q(e[~np.isnan(e)], alpha)
    for m in np.unique(M, axis=0):
        r = np.flatnonzero((M == m).all(1)); s = composite_draws(model, tn[:, :, :, r], new[r], m)[0]; ln, un = np.nanquantile(s, a, axis=1)
        if matched:
            c = composite_draws(model, tc, obs_cal, m)[0]; l, u = np.nanquantile(c, a, axis=1); q = conformal_q(np.maximum(l - y, y - u), alpha, groups)
        else: q = q0
        out["point"][r], out["lo0"][r], out["hi0"][r], out["q"][r] = np.nanmean(s, 1), ln, un, q
        p = out["point"][r]; out["lo"][r], out["hi"][r] = np.clip(np.minimum(ln - q, p), 0, 5), np.clip(np.maximum(un + q, p), 0, 5)
        for j in range(5): out["ratings"][r, j] = (np.digitize(np.round(s, 2), RATINGS) == j).mean(1)
    return out
