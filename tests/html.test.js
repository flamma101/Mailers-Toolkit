const {JSDOM,ResourceLoader}=require('jsdom'),fs=require('fs');
const SPLIT=require('path').join(__dirname,'..')+'/';
class L extends ResourceLoader{fetch(u){return u.startsWith('http://localhost/')?Promise.resolve(fs.readFileSync(SPLIT+u.slice(17))):Promise.resolve(Buffer.alloc(0))}}
const dom=new JSDOM(fs.readFileSync(require('path').join(__dirname,'..','index.html'),'utf8'),{runScripts:'dangerously',url:'http://localhost/',resources:new L(),beforeParse(w){w.matchMedia=()=>({matches:false});w.TextDecoder=require('util').TextDecoder;w.TextEncoder=require('util').TextEncoder;w.URL.createObjectURL=()=>'blob:x';w.URL.revokeObjectURL=()=>{}}});
const errs=[];dom.window.addEventListener('error',e=>errs.push(e.message));
const r=[];const ok=(n,c,d)=>r.push((c?'PASS ':'FAIL ')+n+(c?'':' -> '+JSON.stringify(d)));
(async()=>{
  for(let i=0;i<200&&typeof dom.window.renderTool!=='function';i++)await new Promise(x=>setTimeout(x,10));
  const w=dom.window,d=w.document;
  const ids=w.eval('TOOLS').map(t=>t.id).join();
  ok('sidebar order unchanged',ids==='password,prefix,dedupe,emptylines,shuffle,replace,decode,links,speed,headers,seedcsv,readiness',ids);
  const run=(tool,input,setup)=>{w.renderTool(tool);d.getElementById(tool==='headers'?'hp-in':'in').value=input;if(setup)setup(d);d.getElementById('go').click();return d.getElementById('out').value};
  ok('decode: base64',run('decode','aGVsbG8=')==='hello',run('decode','aGVsbG8='));
  ok('decode: quoted-printable',run('decode','h=C3=A9llo',d=>d.getElementById('m').value='qp')==='héllo');
  ok('decode: bad base64 reported',d.getElementById('msg').className==='err'||run('decode','@@@')===''&&d.getElementById('msg').className==='err');
  const lk=run('links','<a href="https://example.com" target="_blank" class="x">Click</a><a href="/c">C</a>');
  ok('links: href emptied, attributes kept',lk.includes('<a href="" target="_blank" class="x">Click</a>')&&lk.includes('<a href="">C</a>'),lk);
  w.renderTool('speed');
  ok('speed: default 500 over 1 day shows 172,800 ms',d.getElementById('sp-big').textContent.includes('172,800'),d.getElementById('sp-big').textContent);
  ok('no runtime errors',errs.length===0,errs);
  console.log(r.join('\n'));console.log('FAILS: '+r.filter(x=>x.startsWith('FAIL')).length+' of '+r.length);
})();
