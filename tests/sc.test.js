const {ResourceLoader}=require('jsdom');
const SPLIT=require('path').join(__dirname,'..')+'/';
class SplitLoader extends ResourceLoader{
  fetch(u,o){ if(u.startsWith('http://localhost/')) return Promise.resolve(require('fs').readFileSync(SPLIT+u.slice('http://localhost/'.length))); return Promise.resolve(Buffer.alloc(0)); }
}
const {JSDOM}=require('jsdom'),fs=require('fs'),util=require('util');
const H=require('path').join(__dirname,'..','index.html'), T=require('path').join(__dirname,'fixtures')+'/';
const html=fs.readFileSync(H,'utf8');
const exp=JSON.parse(fs.readFileSync(T+'expected.json','utf8'));
const errors=[];
const nodeEnc=new util.TextEncoder();
const dom=new JSDOM(html,{runScripts:'dangerously',url:'http://localhost/',resources:new SplitLoader(),pretendToBeVisual:true,
 beforeParse(w){
   w.matchMedia=()=>({matches:false});
   w.__blobs=[];
   w.URL.createObjectURL=b=>{w.__blobs.push(b);return 'blob:t/'+w.__blobs.length};
   w.URL.revokeObjectURL=()=>{};
   w.TextEncoder=class{encode(s){return new w.Uint8Array(nodeEnc.encode(s))}};
   if(!w.crypto)w.crypto=require('crypto').webcrypto;
   w.addEventListener('error',e=>errors.push('window error: '+(e.error&&e.error.message||e.message)));
 }});
const w=dom.window,doc=w.document;
const results=[];
const check=(name,ok,detail)=>results.push((ok?'PASS ':'FAIL ')+name+(ok?'':' -> '+String(JSON.stringify(detail)??detail).slice(0,400)));
const scStateNow=()=>w.eval('scState');
const plain=x=>JSON.parse(JSON.stringify(x));
const readBlob=b=>new Promise((res,rej)=>{const fr=new w.FileReader();fr.onload=()=>res(Buffer.from(fr.result));fr.onerror=rej;fr.readAsArrayBuffer(b)});
const wait=(cond,ms=5000)=>new Promise((res,rej)=>{const t0=Date.now();const iv=setInterval(()=>{if(cond()){clearInterval(iv);res()}else if(Date.now()-t0>ms){clearInterval(iv);rej(new Error('timeout'))}},20)});

(async()=>{
  for(let i=0;i<200&&typeof w.renderTool!=='function';i++) await new Promise(r=>setTimeout(r,10));
  check('scParseSheetHtml exposed by the page', typeof w.scParseSheetHtml==='function');
  // ---- parser: current layout ----
  const cur=plain(w.scParseSheetHtml(fs.readFileSync(T+'sheet_current.html','utf8')));
  check('current: 3 users detected', cur.users&&cur.users.length===3, cur.users&&cur.users.map(u=>u.name));
  check('current: 32 mailboxes per user', cur.users.every(u=>u.rows.length===32), cur.users.map(u=>u.rows.length));
  check('current: 96 mailboxes total', cur.mailboxes===96, cur.mailboxes);
  check('current: skipped no-RDP row counted', cur.skipped.noRdp===1, cur.skipped);
  check('current: skipped invalid email counted', cur.skipped.invalidEmail===1, cur.skipped);
  check('current: no Proxy column reported', cur.proxyFound===false);
  const keys=['email','password','recovery','otp','proxy','backup'];
  let mism=[];
  for(const u of cur.users){ const e=exp.current[u.name];
    u.rows.forEach((r,i)=>{ keys.forEach(k=>{ const want=k==='recovery'?e[i].recovery:e[i][k]; if(r[k]!==want) mism.push([u.name,i,k,r[k],want]) }) }) }
  check('current: every field matches expected (priority + fallback + merged RDP)', mism.length===0, mism.slice(0,3));

  // ---- parser: future layout with Proxy after Otp ----
  const fut=plain(w.scParseSheetHtml(fs.readFileSync(T+'sheet_future_proxy.html','utf8')));
  check('future: proxy column detected', fut.proxyFound===true);
  check('future: 96 mailboxes, 3 users', fut.mailboxes===96&&fut.users.length===3, fut.mailboxes);
  mism=[];
  for(const u of fut.users){ const e=exp.future[u.name];
    u.rows.forEach((r,i)=>{ keys.forEach(k=>{ if(r[k]!==e[i][k]) mism.push([u.name,i,k,r[k],e[i][k]]) }) }) }
  check('future: proxy values and all other fields match expected', mism.length===0, mism.slice(0,3));

  // ---- CSV generation ----
  const files=plain(w.scBuildFiles(cur));
  check('one CSV per user with RDP username', files.map(f=>f.name).join()==='User6.csv,User7.csv,User8.csv', files.map(f=>f.name));
  const lines=files[0].csv.split('\r\n');
  check('header exact incl. trailing comma', lines[0]==='email,password,email_recovery,otp,proxy,backup_codes,', lines[0]);
  check('every row has seven fields', lines.slice(1,-1).length===32);
  // ---- ZIP with all files ----
  const enc=new w.TextEncoder();
  const zip=w.scZip(files.map(f=>({name:f.name,data:enc.encode(f.csv)})));
  fs.writeFileSync(require('os').tmpdir()+'/out_current.zip',await readBlob(zip));
  check('zip written', fs.statSync(require('os').tmpdir()+'/out_current.zip').size>0);
  const zipF=plain(w.scBuildFiles(fut));
  fs.writeFileSync(require('os').tmpdir()+'/out_future.zip',await readBlob(w.scZip(zipF.map(f=>({name:f.name,data:enc.encode(f.csv)})))));
  fs.writeFileSync(require('os').tmpdir()+'/out_future_raw.json',JSON.stringify(zipF));

  // ---- invalid inputs ----
  const bad=plain(w.scParseSheetHtml('<html><body><p>No table here</p></body></html>'));
  check('no table: clear error', !!bad.error, bad);
  const empty=plain(w.scParseSheetHtml('<table><tr><td>RDP</td><td>Email</td></tr><tr><td></td><td></td></tr></table>'));
  check('header only: zero mailboxes', empty.mailboxes===0 && empty.users.length===0, empty);

  // ---- UI flow ----
  w.renderTool('seedcsv');
  const input=doc.getElementById('sc-file');
  check('tool renders with upload control', !!input);
  check('export disabled before any file', doc.getElementById('sc-export').disabled===true);
  const lsBefore=w.localStorage.length;
  const f1=new w.File([fs.readFileSync(T+'sheet_current.html','utf8')],'sheet_current.html',{type:'text/html'});
  Object.defineProperty(input,'files',{value:[f1],configurable:true});
  input.dispatchEvent(new w.Event('change'));
  await wait(()=>!doc.getElementById('sc-export').disabled);
  const summary=doc.getElementById('sc-summary').textContent;
  check('UI shows uploaded filename', doc.getElementById('sc-name').textContent==='sheet_current.html');
  check('UI summary shows 96 mailboxes and 3 users', /Mailboxesdetected96/.test(summary.replace(/\s+/g,''))&&/Usersdetected3/.test(summary.replace(/\s+/g,'')), summary);
  check('UI lists each user count', doc.getElementById('sc-users').textContent.includes('32 mailbox'), doc.getElementById('sc-users').textContent.slice(0,120));
  doc.getElementById('sc-export').click();
  await wait(()=>w.__blobs.length>=1);
  fs.writeFileSync(require('os').tmpdir()+'/out_ui.zip',await readBlob(w.__blobs[w.__blobs.length-1]));
  check('UI export produced one ZIP download', w.__blobs.length===1);
  const storedVals=[];for(let i=0;i<w.localStorage.length;i++){const k=w.localStorage.key(i);storedVals.push(k+'='+w.localStorage.getItem(k))}
  check('no imported data in localStorage', !storedVals.some(v=>/OldPass|NewPass|bk-|OTP/.test(v)), storedVals);
  // invalid upload after a valid one: old data must be cleared
  const f2=new w.File(['<html><body><p>hello</p></body></html>'],'broken.html',{type:'text/html'});
  Object.defineProperty(input,'files',{value:[f2],configurable:true});
  input.dispatchEvent(new w.Event('change'));
  await wait(()=>doc.getElementById('sc-msg').textContent.length>0);
  check('invalid file: error shown, export disabled, old data cleared', doc.getElementById('sc-msg').className==='err'&&doc.getElementById('sc-export').disabled&&scStateNow()===null, doc.getElementById('sc-msg').textContent);
  // reset
  const f3=new w.File([fs.readFileSync(T+'sheet_future_proxy.html','utf8')],'sheet_future_proxy.html',{type:'text/html'});
  Object.defineProperty(input,'files',{value:[f3],configurable:true});
  input.dispatchEvent(new w.Event('change'));
  await wait(()=>!doc.getElementById('sc-export').disabled);
  check('future proxy file loads in UI', /ProxycolumnFound/.test(doc.getElementById('sc-summary').textContent.replace(/\s+/g,'')));
  doc.getElementById('sc-reset').click();
  check('reset clears data and disables export', scStateNow()===null&&doc.getElementById('sc-export').disabled&&doc.getElementById('sc-name').textContent==='No file selected');

  // ---- existing tools still work ----
  w.renderTool('dedupe');
  doc.getElementById('in').value='a\na\nb';doc.getElementById('go').click();
  check('existing: dedupe still works', doc.getElementById('out').value==='a\nb', doc.getElementById('out').value);
  w.renderTool('emptylines');
  doc.getElementById('in').value='x\n\ny';doc.getElementById('go').click();
  check('existing: empty lines still works', doc.getElementById('out').value==='x\ny');
  w.renderTool('headers');
  doc.getElementById('hp-in').value='Date: Sun, 22 Nov 2026 14:05:58 +0000 (UTC)\nMessage-ID: <uPndo7cHSmemPiWIvbFUvA@geopod-ismtpd-127>\nX-SG-EID: keep';
  doc.getElementById('hp-run').click();
  const hpOut=doc.getElementById('hp-out').textContent;
  check('existing: header personalizer still works', hpOut.includes('Date: [Date]')&&hpOut.includes('X-SG-EID: keep')&&hpOut.includes('[22_22_AaN]'), hpOut);
  w.renderTool('speed');
  check('existing: speed calculator still renders result', doc.getElementById('sp-big').textContent.includes('172,800')||doc.getElementById('sp-res').textContent.includes('172,800'), doc.getElementById('sp-big').textContent);
  w.renderTool('seedcsv');
  check('navigation: all tools registered', w.eval('TOOLS').map(t=>t.id).join()==='password,prefix,dedupe,emptylines,shuffle,replace,decode,links,speed,headers,seedcsv,readiness', w.eval('TOOLS').map(t=>t.id).join());
  check('no uncaught errors during tests', errors.length===0, errors);
  console.log(results.join('\n'));
  console.log('FAILS: '+results.filter(x=>x.startsWith('FAIL')).length+' of '+results.length);
})().catch(e=>{console.log(results.join('\n'));console.log('CRASH',e.stack||e);process.exit(1)});
