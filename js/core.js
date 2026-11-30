// core.js: shared helpers, generic tool rendering, theme, navigation and routing
// Loaded before the tool code. Tools are defined in index.html and registered in TOOLS.
const $=s=>document.querySelector(s);
const el=id=>document.getElementById(id);
function rint(n){const lim=Math.floor(4294967296/n)*n;let x;do{x=crypto.getRandomValues(new Uint32Array(1))[0]}while(x>=lim);return x%n}
function shuffleArr(a){for(let i=a.length-1;i>0;i--){const j=rint(i+1);[a[i],a[j]]=[a[j],a[i]]}return a}
function lines(t){if(!t)return[];const a=t.split(/\r?\n/);if(a.length&&a[a.length-1]==='')a.pop();return a}
function toast(msg,type){const d=document.createElement('div');d.className='toast '+(type||'');d.textContent=msg;el('toasts').append(d);setTimeout(()=>d.remove(),3200)}
function setMsg(text,type){const m=el('msg');if(!m)return;m.className=type||'';m.textContent=text||''}
function copyText(text){
  if(!text){toast('Nothing to copy yet.','err');return}
  const ok=()=>toast('Copied to clipboard');
  const legacy=()=>{const ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';document.body.append(ta);ta.select();let k=false;try{k=document.execCommand('copy')}catch(e){}ta.remove();k?ok():toast('Copy failed. Select the text and copy it manually.','err')};
  if(navigator.clipboard&&window.isSecureContext)navigator.clipboard.writeText(text).then(ok,legacy);else legacy();
}
function exportAs(ext){
  const text=el('out').value;
  if(!text){toast('Nothing to export yet.','err');return}
  let body=text,type='text/plain;charset=utf-8';
  if(ext==='csv'){body='\uFEFF'+text.split('\n').map(l=>`"${l.replace(/"/g,'""')}"`).join('\r\n');type='text/csv;charset=utf-8'}
  if(ext==='html')type='text/html;charset=utf-8';
  const name=`mailers-${current.id}.${ext}`;
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([body],{type}));a.download=name;
  document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href),2000);
  toast(`Exported ${name}`);
}
function readFile(f){
  if(!f)return;
  const r=new FileReader();
  r.onload=()=>{el('in').value=r.result;toast(`Loaded ${f.name}`)};
  r.onerror=()=>toast('Could not read that file.','err');
  r.readAsText(f);
}
/* ---------- rendering ---------- */
let current=null;
function renderNav(){
  const groups=[...new Set(TOOLS.map(t=>t.group))];
  el('nav').innerHTML=groups.map(g=>`<div><h2>${g}</h2>${TOOLS.filter(t=>t.group===g).map(t=>`<a href="#${t.id}" data-id="${t.id}" data-name="${t.name.toLowerCase()}">${t.name}</a>`).join('')}</div>`).join('');
}
function renderTool(id){
  const t=TOOLS.find(x=>x.id===id)||TOOLS[0];
  current=t;
  document.querySelectorAll('.nav a').forEach(a=>a.classList.toggle('on',a.dataset.id===t.id));
  try{localStorage.setItem('mt-last',t.id)}catch(e){}
  if(t.mount){el('ws').innerHTML='';t.mount(el('ws'));return}
  el('ws').innerHTML=`
  <header class="head"><h1>${t.name}</h1><p>${t.desc}</p>
    <details class="how"><summary>How to use</summary><ol>${t.how.map(h=>`<li>${h}</li>`).join('')}</ol></details></header>
  ${t.controls?`<form class="controls" onsubmit="return false">${t.controls}</form>`:''}
  ${t.input?`<section class="io"><label><span>Input</span><div class="drop" id="drop"><textarea id="in" spellcheck="false" placeholder="Paste text here, or drop a .txt, .csv, or .html file onto this box."></textarea></div></label>
    <div class="row"><input type="file" id="file" accept=".txt,.csv,.html,.htm,text/plain,text/csv,text/html"><span class="hint">or drop a file onto the input box</span></div></section>`:''}
  <div class="row actions"><button class="primary" id="go">${t.action}</button>${t.reshuffle?'<button id="re">Reshuffle</button>':''}<button id="clr">Clear</button></div>
  <div id="msg" role="status"></div>
  <dl class="stats" id="stats"></dl>
  <section class="out"><label><span>Output</span><textarea id="out" readonly spellcheck="false"></textarea></label>
    <div class="row actions"><button id="cp">Copy results</button>${(t.exports||[]).map(e=>`<button data-x="${e}">Export .${e}</button>`).join('')}</div></section>
  ${t.preview?'<details class="preview"><summary>Preview rendered HTML (scripts disabled)</summary><iframe id="pv" sandbox title="Preview"></iframe></details>':''}`;
  bind();
}
function bind(){
  el('go').onclick=execute;
  if(el('re'))el('re').onclick=()=>{el('in').value=el('out').value;execute()};
  el('clr').onclick=()=>{if(el('in'))el('in').value='';el('out').value='';el('stats').innerHTML='';setMsg('');if(el('pv'))el('pv').srcdoc=''};
  el('cp').onclick=()=>copyText(el('out').value);
  document.querySelectorAll('[data-x]').forEach(b=>b.onclick=()=>exportAs(b.dataset.x));
  if(el('file'))el('file').onchange=e=>readFile(e.target.files[0]);
  const d=el('drop');
  if(d){
    ['dragenter','dragover'].forEach(ev=>d.addEventListener(ev,e=>{e.preventDefault();d.classList.add('over')}));
    ['dragleave','drop'].forEach(ev=>d.addEventListener(ev,e=>{e.preventDefault();d.classList.remove('over')}));
    d.addEventListener('drop',e=>readFile(e.dataTransfer.files[0]));
  }
}
function execute(){
  const t=current;
  const inp=el('in')?el('in').value:'';
  if(t.input&&!inp.trim()){setMsg('Paste or import some text first.','err');toast('Nothing to process yet.','err');return}
  let r;
  try{r=t.run(inp,id=>el(id))}catch(e){r={error:'Unexpected error: '+e.message}}
  if(r.error){setMsg(r.error,'err');toast(r.error,'err');el('out').value='';el('stats').innerHTML='';if(el('pv'))el('pv').srcdoc='';return}
  el('out').value=r.out;
  el('stats').innerHTML=Object.entries(r.stats||{}).map(([k,v])=>`<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  if(el('pv'))el('pv').srcdoc=r.out;
  setMsg(r.warn||'',r.warn?'warn':'');
  toast('Done');
}

/* ---------- theme, search, routing ---------- */
function applyTheme(th){document.documentElement.dataset.theme=th;el('theme').textContent=th==='dark'?'Light theme':'Dark theme'}
el('theme').onclick=()=>{
  const n=document.documentElement.dataset.theme==='dark'?'light':'dark';
  applyTheme(n);
  try{localStorage.setItem('mt-theme',n)}catch(e){}
};
el('q').oninput=e=>{
  const q=e.target.value.trim().toLowerCase();
  document.querySelectorAll('.nav a').forEach(a=>a.hidden=!a.dataset.name.includes(q));
  document.querySelectorAll('.nav>div').forEach(g=>g.hidden=![...g.querySelectorAll('a')].some(a=>!a.hidden));
};
function route(){
  let saved=null;try{saved=localStorage.getItem('mt-last')}catch(e){}
  renderTool(location.hash.slice(1)||saved||TOOLS[0].id);
}
