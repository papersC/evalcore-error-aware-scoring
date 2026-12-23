"""Draws the result figures. python figures.py <results folder> <analysis.json> <real_sites.json> <output folder>"""
import json, sys
import numpy as np, matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt
_argv = list(sys.argv); sys.argv = [_argv[0], _argv[1], "unused.json", "200"]
from analyse import *
RES, OUTDIR = json.load(open(_argv[2])), Path(_argv[4]); REAL = json.load(open(_argv[3]))
plt.rcParams.update({"font.family": "serif", "font.serif": ["STIXGeneral", "DejaVu Serif"], "mathtext.fontset": "stix", "font.size": 8, "axes.titlesize": 8, "axes.labelsize": 8, "legend.fontsize": 7, "xtick.labelsize": 7, "ytick.labelsize": 7, "axes.spines.top": False, "axes.spines.right": False, "axes.titlelocation": "left", "legend.frameon": False, "pdf.fonttype": 42, "axes.linewidth": 0.7, "savefig.bbox": "tight", "savefig.pad_inches": 0.02})
BLUE, RED, GREY, GREEN, AMBER = "#1f4e9c", "#b5382a", "#6b6b6b", "#2e7d4f", "#b87a14"
STY = {"Proposed": (BLUE, "o", "-"), "Criterion regression": (AMBER, "s", "--"), "Corrected margin": (GREEN, "^", ":"), "Best to worst": (RED, "v", "-."), "Matched regression": (GREY, "D", "--"), "Without matched patterns": (GREY, "D", "--")}


def fig_scatter():
    rows, obs, true, seeds = load("main"); res, y, miss = one_split(obs, true, seeds, np.random.default_rng([8, 0]), methods="raw")
    fig, ax = plt.subplots(1, 2, figsize=(7.0, 2.75), sharex=True, sharey=True)
    for a, m, t in ((ax[0], "Best to worst", "(a) Plain average, best to worst range"), (ax[1], "Proposed", "(b) Error-aware score with 90% range")):
        p, l, h = res[m]; ins = (y >= l - 1e-9) & (y <= h + 1e-9)
        for s, c, mk, lab in ((ins, BLUE, "o", "True score inside"), (~ins, RED, "x", "True score outside")):
            a.vlines(y[s], l[s], h[s], color=c, lw=0.8, alpha=0.45); a.plot(y[s], p[s], mk, color=c, ms=3 if mk == "o" else 4, mew=0.9, label=lab, ls="none")
        a.plot([0, 5], [0, 5], color="k", lw=0.7, ls="--"); a.set(title=t, xlabel="True composite score", xlim=(0.4, 5.1), ylim=(-0.1, 5.15)); a.set_aspect("auto")
    ax[0].set_ylabel("Reported score and range"); ax[0].legend(loc="lower right", handletextpad=0.3); fig.tight_layout(w_pad=1.2); fig.savefig(OUTDIR / "scores.pdf"); return fig, [float(((y >= l - 1e-9) & (y <= h + 1e-9)).mean()) for _, l, h in (res["Best to worst"], res["Proposed"])], len(y)


def line(a, xs, data, key, names, leg=False):
    for n in names:
        c, m, ls = STY[n]; v = np.array([data[x][n][key] for x in data]); a.plot(xs, v[:, 0], color=c, marker=m, ls=ls, ms=3.5, lw=1.2, label=n)


def fig_missing():
    d = RES["default"]; fig, ax = plt.subplots(1, 3, figsize=(7.0, 2.35), gridspec_kw={"width_ratios": [1.05, 1, 1]}); x = np.arange(3)
    names = ["Proposed", "Matched regression", "Criterion regression", "Corrected margin"]
    for n in names:
        c, m, ls = STY[n]; ax[0].plot(x, [d[n][k][0] * 100 for k in ("cov0", "cov1", "cov3")], color=c, marker=m, ls=ls, ms=3.5, lw=1.2, label=n)
    ax[0].set_xticks(x, ["0", "1 or 2", "3 or more"]); ax[0].set(title="(a) Coverage by missing criteria", xlabel="Missing criteria on the page", ylabel="Coverage (%)", ylim=(70, 100)); ax[0].axhline(90, color="k", lw=0.6, ls="--")
    xs = [float(k) * 100 for k in RES["missing"]]
    for a, key, t, yl, f in ((ax[1], "cov3", "(b) Coverage, 3 or more missing", "Coverage (%)", 100), (ax[2], "score", "(c) Interval score", "Interval score", 1)):
        for n in names:
            c, m, ls = STY[n]; ks = [k for k in RES["missing"] if key != "cov3" or float(k) > 0]; a.plot([float(k) * 100 for k in ks], [RES["missing"][k][n][key][0] * f for k in ks], color=c, marker=m, ls=ls, ms=3.5, lw=1.2, label=n)
        a.set(title=t, xlabel="Module failure rate (%)", ylabel=yl, xticks=xs)
    ax[1].axhline(90, color="k", lw=0.6, ls="--"); ax[1].set_ylim(70, 100); ax[2].set_ylim(0); h, l = ax[0].get_legend_handles_labels()
    fig.tight_layout(w_pad=1.2, rect=(0, 0.07, 1, 1)); fig.legend(h, l, loc="lower center", ncol=4, handlelength=2.6); fig.savefig(OUTDIR / "missing.pdf"); return fig


def fig_calibration():
    fig, ax = plt.subplots(1, 3, figsize=(7.0, 2.2)); xs = [int(k) for k in RES["size"]]; s = np.array([[RES["size"][k]["Proposed"]["coverage"], RES["size"][k]["Proposed"]["width"]] for k in RES["size"]])
    ax[0].plot(xs, s[:, 0, 0] * 100, color=BLUE, marker="o", ms=3.5, lw=1.2); ax[0].fill_between(xs, s[:, 0, 1] * 100, s[:, 0, 2] * 100, color=BLUE, alpha=0.15, lw=0); ax[0].axhline(90, color="k", lw=0.6, ls="--")
    ax[0].set(title="(a) Coverage", xlabel="Number of labelled pages", ylabel="Coverage (%)", ylim=(60, 101))
    ax[1].plot(xs, s[:, 1, 0], color=BLUE, marker="o", ms=3.5, lw=1.2); ax[1].fill_between(xs, s[:, 1, 1], s[:, 1, 2], color=BLUE, alpha=0.15, lw=0); ax[1].set(title="(b) Width", xlabel="Number of labelled pages", ylabel="Width of the range", ylim=(0, None))
    q = RES["levels"]; a = [100 * (1 - float(k)) for k in q]
    for n in ("Proposed", "Without calibration"):
        c, m, ls = STY.get(n, (RED, "v", "-.")); ax[2].plot(a, [100 * q[k][n]["coverage"][0] for k in q], color=c, marker=m, ls=ls, ms=3.5, lw=1.2, label=n)
    ax[2].plot([55, 100], [55, 100], color="k", lw=0.6, ls="--"); ax[2].set(title="(c) Stated and reached coverage", xlabel="Stated coverage (%)", ylabel="Reached coverage (%)", xlim=(55, 100), ylim=(45, 101)); ax[2].legend(loc="lower right")
    fig.tight_layout(w_pad=1.2); fig.savefig(OUTDIR / "calibration.pdf"); return fig


def fig_real():
    n = list(REAL); fig, a = plt.subplots(figsize=(3.4, 1.75)); y = np.arange(len(n))[::-1]
    for i, k in zip(y, n):
        r = REAL[k]; a.plot([r["lo"], r["hi"]], [i, i], color=BLUE, lw=5, alpha=0.3, solid_capstyle="butt", label="Range" if i == 0 else None); a.plot(r["point"], i, "o", color=BLUE, ms=4.5, label="Error-aware score" if i == 0 else None); a.plot(r["plain"], i, "|", color=RED, ms=11, mew=1.8, label="Plain average" if i == 0 else None)
    a.set_yticks(y, n); a.set(xlabel="Composite score", xlim=(0, 5), ylim=(-0.6, len(n) - 0.4)); a.legend(loc="lower center", bbox_to_anchor=(0.35, 1.0), ncol=3, columnspacing=1, handletextpad=0.4); fig.savefig(OUTDIR / "real_sites.pdf"); return fig


if __name__ == "__main__":
    OUTDIR.mkdir(exist_ok=True, parents=True); f, c, n = fig_scatter(); print("scatter split: coverage plain, proposed", c, "test pages", n); fig_missing(); fig_calibration(); fig_real()
