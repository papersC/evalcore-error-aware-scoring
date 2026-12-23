"""Numerical simulation of fault tables. It was used to fix the number of page conditions and the smoothing weights
before the complete benchmark was analysed. python simulate_faults.py"""
import sys; sys.argv = ["x", ".", "x.json", "60"]
from analyse import *
def pct(v): return np.select([v>=100-1e-9,v>=90,v>=70,v>=40,v>=10],[5,4,3,2,1],0)
def emulate(n,seed,blind=(.1,.5)):
    r=np.random.default_rng(seed); u=r.random(n); S=lambda:r.random(n)<.25+.5*u; H=lambda:r.random(n)<blind[0]+blind[1]*u; R=lambda:np.minimum(r.beta(1,3,n),.95)
    T=np.zeros((n,10),int);O=np.zeros((n,10),int)
    for c,(lo,hi) in {0:(6,20),1:(20,110),2:(10,40),4:(10,40)}.items():
        N=r.integers(lo,hi,n);s=np.round(S()*R()*N);b=np.minimum(np.round(H()*R()*N),N-s);T[:,c]=pct(100-100*(s+b)/N);O[:,c]=pct(100-100*s/N)
    N=r.integers(35,80,n);s=S();pg=r.random(n)<.35;ss=np.where(s,np.where(pg,r.integers(5,25,n),r.integers(1,13,n)),0);b=H();bb=np.where(b,np.where((r.random(n)<.35)&~(s&pg),r.integers(5,25,n),r.integers(1,7,n)),0);T[:,3]=pct(100-100*(ss+bb)/N);O[:,3]=pct(100-100*ss/N)
    cls=lambda v:np.select([v<.10,v<.11,v<.16,v<.21,v<.26],[5,4,3,2,1],0);a=S()*(30+r.random(n)*260)/823;b=H()*(30+r.random(n)*260)/823;T[:,5]=cls(np.maximum(a,b));O[:,5]=cls(a)
    k=sum((S()&(r.random(n)<.6)).astype(int) for _ in range(1));vis=[S()&(r.random(n)<.6) for _ in range(4)];h=H();O[:,6]=5-sum(x.astype(int) for x in vis);T[:,6]=5-(vis[0].astype(int)+(vis[1]|h)+vis[2]+vis[3])
    w=lambda v:np.select([v<.5,v<1,v<1.5,v<2,v<5.001],[5,4,3,2,1],0);base=r.uniform(.1,1.2,n);z=lambda:np.exp(np.log(.05)+r.random(n)*np.log(120));a=S()*z();b=H()*z();T[:,7]=w(base+a+b);O[:,7]=w(base+a)
    m=np.array([0,1,2,3,4,4,5]);ab=r.random((n,6))<(.15+.7*u)[:,None];wk=np.stack([H(),H()],1)&~ab[:,[0,5]];O[:,8]=m[6-ab.sum(1)];T[:,8]=m[6-ab.sum(1)-wk.sum(1)]
    nh=r.integers(0,5,n);good=r.binomial(nh,1-(.15+.7*u));sc=H()*r.integers(1,4,n);ck=lambda v:np.select([v>=100,v>=70,v>=40,v>=10,v>0],[5,4,3,2,1],0)
    O[:,9]=np.where(nh==0,6,ck(100*good/np.maximum(nh,1)));T[:,9]=np.where(nh+sc==0,6,ck(100*good/np.maximum(nh+sc,1)));return O,T
if __name__ == "__main__":
    O, T = emulate(20000, 1); seeds = np.arange(384) // 8
    for groups, lam2 in ((3, np.inf), (3, 5), (3, 10), (3, 20), (2, 10), (4, 10)):
        def run(rng):
            i = rng.integers(0, 20000, 384); o, t = O[i], T[i]; n = drop(o, .10, .05, rng); u = rng.permutation(np.unique(seeds)); f, c, s = [np.isin(seeds, x) for x in (u[:19], u[19:33], u[33:])]
            e = error_aware(o[f], t[f], o[c], t[c], n[s], ALPHA, seed=1, lam2=lam2, conditions=groups); y = composite(t[s])[0]
            return {"Proposed": dict(score=interval_score(e["lo"], e["hi"], y, ALPHA).mean(), width=(e["hi"] - e["lo"]).mean(), coverage=((y >= e["lo"]) & (y <= e["hi"])).mean())}
        r = repeat(run, 60, seed=5)["Proposed"]; print(groups, lam2, {k: round(v[0], 3) for k, v in r.items()})
