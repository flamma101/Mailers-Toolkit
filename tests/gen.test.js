const {JSDOM,ResourceLoader}=require('jsdom'),fs=require('fs');
const SPLIT=require('path').join(__dirname,'..')+'/';
class L extends ResourceLoader{fetch(u){return u.startsWith('http://localhost/')?Promise.resolve(fs.readFileSync(SPLIT+u.slice(17))):Promise.resolve(Buffer.alloc(0))}}
const dom=new JSDOM(fs.readFileSync(require('path').join(__dirname,'..','index.html'),'utf8'),{runScripts:'dangerously',url:'http://localhost/',resources:new L(),beforeParse(w){w.matchMedia=()=>({matches:false});w.URL.createObjectURL=()=>'blob:x';w.URL.revokeObjectURL=()=>{}}});
const errs=[];dom.window.addEventListener('error',e=>errs.push(e.message));
const r=[];const ok=(n,c,d)=>r.push((c?'PASS ':'FAIL ')+n+(c?'':' -> '+d));
(async()=>{
  for(let i=0;i<200&&typeof dom.window.renderTool!=='function';i++)await new Promise(x=>setTimeout(x,10));
  const w=dom.window,d=w.document;
  const ids=w.eval('TOOLS').map(t=>t.id).join();
  ok('sidebar order unchanged', ids==='password,prefix,dedupe,emptylines,shuffle,replace,decode,links,speed,headers,seedcsv', ids);
  w.renderTool('password');
  d.getElementById('go').click();
  let out=d.getElementById('out').value.split('\n');
  ok('password: 10 lines by default', out.length===10, out.length);
  ok('password: 16 chars each', out.every(p=>p.length===16), out.map(p=>p.length));
  d.getElementById('len').value='4';d.getElementById('qty').value='3';d.getElementById('amb').checked=true;
  d.getElementById('go').click();out=d.getElementById('out').value.split('\n');
  ok('password: ambiguous excluded', out.every(p=>!/[O0Il1|]/.test(p)), out.join(' '));
  w.renderTool('prefix');
  d.getElementById('qty').value='20';d.getElementById('go').click();
  out=d.getElementById('out').value.split('\n');
  ok('prefix: 20 addresses', out.length===20, out.length);
  ok('prefix: default domain', out.every(a=>/^[a-z]+@example\.com$/.test(a)), out[0]);
  ok('prefix: no duplicates', new Set(out).size===out.length);
  ok('no runtime errors', errs.length===0, errs);
  console.log(r.join('\n'));console.log('FAILS: '+r.filter(x=>x.startsWith('FAIL')).length+' of '+r.length);
})();
