// Runs every *.test.js in this folder. Exit code 1 if any suite fails or does not finish.
const {execFile}=require('child_process'),fs=require('fs'),path=require('path');
const files=fs.readdirSync(__dirname).filter(f=>f.endsWith('.test.js')).sort();
let bad=0;
(async()=>{
  for(const f of files){
    const out=await new Promise(res=>execFile(process.execPath,[path.join(__dirname,f)],{maxBuffer:50*1024*1024},(err,stdout,stderr)=>res(stdout+(stderr||''))));
    const m=out.match(/FAILS: (\d+)/);
    const failed=!m||+m[1]>0;
    if(failed)bad++;
    console.log((failed?'FAILED ':'ok     ')+f+(m?'  ('+m[0]+')':'  (no summary line)'));
    out.split('\n').filter(l=>/^FAIL /.test(l)||(/CRASH|Error:/.test(l)&&!/Not implemented: navigation/.test(l))).forEach(l=>console.log('    '+l));
  }
  console.log(bad?`\n${bad} suite(s) failed`:'\nAll suites passed');
  process.exitCode=bad?1:0;
})();
