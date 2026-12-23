
const fs=require('fs'),http=require('http'),path=require('path');const [,,S,A,OUT,PASS]=process.argv;
const puppeteer=require('puppeteer');
const {createAccessibilityModule}=require(S+'/src/modules/accessibilityModule.js');const {scoreCriterion}=require(S+'/src/scoring/scoreCriterion.js');
const cases=JSON.parse(fs.readFileSync(__dirname+'/cases.json'));const by=Object.fromEntries(cases.map(c=>[c.id,c]));
const T={'.png':'image/png','.svg':'image/svg+xml','.css':'text/css','.js':'text/javascript','.html':'text/html','.jpg':'image/jpeg','.gif':'image/gif'};
const srv=http.createServer((q,r)=>{const u=decodeURIComponent(q.url.split('?')[0]);if(u.startsWith('/case/')){const c=by[u.slice(6)];r.writeHead(200,{'content-type':(c.lang==='svg'?'image/svg+xml':'text/html')+'; charset=utf-8'});return r.end(c.code)}
 const f=path.normalize(path.join(A,u));if(!f.startsWith(A)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){r.writeHead(404);return r.end()}r.writeHead(200,{'content-type':T[path.extname(f)]||'application/octet-stream'});fs.createReadStream(f).pipe(r)});
(async()=>{await new Promise(k=>srv.listen(0,'127.0.0.1',k));const base='http://127.0.0.1:'+srv.address().port;
 const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox'],headless:true});const out=[];
 const withPage=async(u,fn)=>{const page=await b.newPage();await page.setBypassCSP(true);try{await page.goto(u,{waitUntil:'load',timeout:15000});return await fn({page})}finally{await page.close().catch(()=>{})}};
 const mod=createAccessibilityModule({withPage});
 for(const c of cases){let rec={id:c.id};try{const res=await mod.run({finalUrl:new URL(base+'/case/'+c.id)});const r=res.find(x=>x.criterionCode===c.crit);const s=scoreCriterion(r);rec={...rec,status:s.status,score:s.score??null,value:r.measuredValue??null,review:(r.details.counts||{}).needsReview??null,why:s.reason||s.basis,viol:(r.details.violations||[]).map(v=>v.id)}}catch(e){rec.status='error';rec.why=String(e.message).slice(0,200)}out.push(rec);fs.writeFileSync(OUT,JSON.stringify(out))}
 await b.close();srv.close();console.log('done',out.length)})();
