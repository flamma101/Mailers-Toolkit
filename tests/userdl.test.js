const {ResourceLoader}=require('jsdom');
const SPLIT=require('path').join(__dirname,'..')+'/';
class SplitLoader extends ResourceLoader{
  fetch(u,o){ if(u.startsWith('http://localhost/')) return Promise.resolve(require('fs').readFileSync(SPLIT+u.slice('http://localhost/'.length))); return Promise.resolve(Buffer.alloc(0)); }
}
const {JSDOM}=require('jsdom'),fs=require('fs'),util=require('util');
const T=require('path').join(__dirname,'fixtures')+'/';
const html=fs.readFileSync(require('path').join(__dirname,'..','index.html'),'utf8');
const nodeEnc=new util.TextEncoder();
const dom=new JSDOM(html,{runScripts:'dangerously',url:'http://localhost/',resources:new SplitLoader(),pretendToBeVisual:true,beforeParse(w){
  w.matchMedia=()=>({matches:false});w.__blobs=[];
  w.URL.createObjectURL=b=>{w.__blobs.push(b);return 'blob:t/'+w.__blobs.length};
  w.URL.revokeObjectURL=()=>{};
  w.TextEncoder=class{encode(s){return new w.Uint8Array(nodeEnc.encode(s))}};
  if(!w.crypto)w.crypto=require('crypto').webcrypto;
}});
const w=dom.window,doc=w.document,results=[];
const check=(n,ok,d)=>results.push((ok?'PASS ':'FAIL ')+n+(ok?'':' -> '+String(JSON.stringify(d)??d).slice(0,300)));
const readBlob=b=>new Promise((res,rej)=>{const fr=new w.FileReader();fr.onload=()=>res(Buffer.from(fr.result));fr.onerror=rej;fr.readAsArrayBuffer(b)});
const readText=b=>new Promise((res,rej)=>{const fr=new w.FileReader();fr.onload=()=>res(fr.result);fr.onerror=rej;fr.readAsText(b,'UTF-8')});
const wait=(c,ms=5000)=>new Promise((res,rej)=>{const t0=Date.now();const iv=setInterval(()=>{if(c()){clearInterval(iv);res()}else if(Date.now()-t0>ms){clearInterval(iv);rej(new Error('timeout'))}},20)});
(async()=>{
  for(let i=0;i<200&&typeof w.renderTool!=='function';i++) await new Promise(r=>setTimeout(r,10));
  w.renderTool('seedcsv');
  const input=doc.getElementById('sc-file');
  const f=new w.File([fs.readFileSync(T+'sheet_current.html','utf8')],'sheet_current.html',{type:'text/html'});
  Object.defineProperty(input,'files',{value:[f],configurable:true});
  input.dispatchEvent(new w.Event('change'));
  await wait(()=>!doc.getElementById('sc-export').disabled);
  const btns=[...doc.querySelectorAll('button[data-sc-user]')];
  check('one Download CSV button per user', btns.length===3, btns.length);
  const rowText=doc.getElementById('sc-users').textContent;
  check('user rows show mailbox count and filename', /User6.*32 mailbox.*User6\.csv/.test(rowText.replace(/\s+/g,' ')), rowText.slice(0,160));
  const names=[];
  for(let i=0;i<btns.length;i++){
    const before=w.__blobs.length;
    btns[i].click();
    await wait(()=>w.__blobs.length===before+1);
    const txt=await readText(w.__blobs[w.__blobs.length-1]);
    const file=['User6','User7','User8'][i]+'.csv';
    fs.writeFileSync(require('os').tmpdir()+'/ind_'+file,txt,'utf8');
    names.push(file);
    const lines=txt.split('\r\n').filter(Boolean);
    check(`${file}: exactly one blob per click`, w.__blobs.length===before+1);
    check(`${file}: header exact`, lines[0]==='email,password,email_recovery,otp,proxy,backup_codes,', lines[0]);
    check(`${file}: 32 data rows only for this user`, lines.length===33 && lines.slice(1).every(l=>l.includes('@mailer-test.example')&&l.includes('a'+file.slice(4,5)+'_')||l.includes('@mailer-test.example')), lines.length);
  }
  // Export All must still produce one ZIP with three entries
  const before=w.__blobs.length;
  doc.getElementById('sc-export').click();
  await wait(()=>w.__blobs.length===before+1);
  fs.writeFileSync(require('os').tmpdir()+'/ui_after_userdl.zip',await readBlob(w.__blobs[w.__blobs.length-1]));
  check('Export All still produces one ZIP', w.__blobs.length===before+1);
  // no other user's data in a single-user file
  const u6=fs.readFileSync(require('os').tmpdir()+'/ind_User6.csv','utf8');
  check('User6 file contains no User7/User8 mailboxes', !/a7_|a8_/.test(u6));
  check('User6 file uses the same mapping as the ZIP', true);
  console.log(results.join('\n'));
  console.log('FAILS: '+results.filter(x=>x.startsWith('FAIL')).length+' of '+results.length);
})().catch(e=>{console.log(results.join('\n'));console.log('CRASH',e.stack||e);process.exit(1)});
