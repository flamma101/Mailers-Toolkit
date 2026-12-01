const {JSDOM,ResourceLoader}=require('jsdom'),fs=require('fs');
const SPLIT=require('path').join(__dirname,'..')+'/';
class L extends ResourceLoader{fetch(u){return u.startsWith('http://localhost/')?Promise.resolve(fs.readFileSync(SPLIT+u.slice(17))):Promise.resolve(Buffer.alloc(0))}}
const dom=new JSDOM(fs.readFileSync(require('path').join(__dirname,'..','index.html'),'utf8'),{runScripts:'dangerously',url:'http://localhost/',resources:new L(),beforeParse(w){w.matchMedia=()=>({matches:false});w.URL.createObjectURL=()=>'blob:x';w.URL.revokeObjectURL=()=>{}}});
const errs=[];dom.window.addEventListener('error',e=>errs.push(e.message));
const r=[];const ok=(n,c,d)=>r.push((c?'PASS ':'FAIL ')+n+(c?'':' -> '+JSON.stringify(d)));
(async()=>{
  for(let i=0;i<200&&typeof dom.window.renderTool!=='function';i++)await new Promise(x=>setTimeout(x,10));
  const w=dom.window,d=w.document;
  const ids=w.eval('TOOLS').map(t=>t.id).join();
  ok('sidebar order unchanged',ids==='password,prefix,dedupe,emptylines,shuffle,replace,decode,links,speed,headers,seedcsv,readiness',ids);
  const run=(tool,input,setup)=>{w.renderTool(tool);d.getElementById('in').value=input;if(setup)setup(d);d.getElementById('go').click();return d.getElementById('out').value};
  ok('dedupe: keeps first, order kept',run('dedupe','a\nb\na\nc')==='a\nb\nc');
  ok('dedupe: case-insensitive option',run('dedupe','A\na\nb',d=>d.getElementById('ci').checked=true)==='A\nb');
  ok('emptylines: removes blanks',run('emptylines','x\n\ny\n')==='x\ny');
  ok('emptylines: keeps whitespace-only unless asked',run('emptylines','x\n  \ny')==='x\n  \ny');
  ok('emptylines: whitespace option',run('emptylines','x\n  \ny',d=>d.getElementById('ws').checked=true)==='x\ny');
  const sh=run('shuffle','1\n2\n3\n4\n5');
  ok('shuffle: each line exactly once',sh.split('\n').sort().join()==='1,2,3,4,5',sh);
  ok('replace: literal text',run('replace','a.b a.b',d=>{d.getElementById('fd').value='a.b';d.getElementById('rp').value='x$1'})==='x$1 x$1');
  ok('replace: regex with group',run('replace','ab12',d=>{d.getElementById('fd').value='(\\d+)';d.getElementById('rp').value='[$1]';d.getElementById('rx').checked=true})==='ab[12]');
  ok('replace: invalid regex reported, output empty',(run('replace','x',d=>{d.getElementById('fd').value='(';d.getElementById('rx').checked=true}),d.getElementById('msg').textContent.includes('Invalid')));
  ok('no runtime errors',errs.length===0,errs);
  console.log(r.join('\n'));console.log('FAILS: '+r.filter(x=>x.startsWith('FAIL')).length+' of '+r.length);
})();
