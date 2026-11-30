// Runs js/tools/headers.js from the repo with the Message-ID and rule-engine tests in engine-body.js.
const fs=require('fs'),path=require('path'),vm=require('vm');
const ROOT=path.join(__dirname,'..');
const stubs="const results=[];\nfunction check(n,c,d){results.push((c?'PASS ':'FAIL ')+n+(c?'':' -> '+JSON.stringify(d)))}\nconst el=()=>({});const toast=()=>{};const setMsg=()=>{};const copyText=()=>{};\n";
const src=fs.readFileSync(path.join(ROOT,'js','tools','headers.js'),'utf8');
const body=fs.readFileSync(path.join(__dirname,'engine-body.js'),'utf8');
vm.runInThisContext(stubs+src+'\n'+body+"\nconsole.log(results.join('\\n'));console.log('FAILS: '+results.filter(x=>x.startsWith('FAIL')).length+' of '+results.length);");
