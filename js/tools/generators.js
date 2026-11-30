// js/tools/generators.js: Bulk Password Generator and Bulk Email Prefix Generator
const AMB='O0Il1|';
const SETS={up:'ABCDEFGHIJKLMNOPQRSTUVWXYZ',lo:'abcdefghijklmnopqrstuvwxyz',nu:'0123456789',sp:'!@#$%^&*()-_=+[]{};:,.<>?/~'};
const WORDS='maple river stone cedar harbor lantern meadow orbit pebble quartz ember fjord glacier hollow indigo juniper kettle lilac marble nectar onyx prairie quill raven summit tundra umber velvet willow yonder zephyr basil comet dune falcon granite hazel iris jade koala lagoon mesa nimbus opal parrot saffron timber upland violet walnut aspen bramble coral dolphin echo fern gecko heron island jasmine kayak lupine mango nova oasis plum rune sable thistle vista wren'.split(' ');

const GENERATOR_TOOLS=[
{id:'password',group:'Generators',name:'Bulk Password Generator',desc:'Create many random passwords at once.',
 how:['Set the length and how many passwords you need.','Tick the character types to include.','Click Generate, then copy or export the list.','Every selected type appears at least once in each password.'],
 output:true,action:'Generate',exports:['txt','csv'],
 controls:`<label>Length <input type="number" id="len" min="4" max="128" value="16"></label>
<label>Quantity <input type="number" id="qty" min="1" max="10000" value="10"></label>
<fieldset><legend>Characters</legend>
<label><input type="checkbox" id="up" checked> Uppercase</label>
<label><input type="checkbox" id="lo" checked> Lowercase</label>
<label><input type="checkbox" id="nu" checked> Numbers</label>
<label><input type="checkbox" id="sp" checked> Special</label>
<label><input type="checkbox" id="amb" checked> Exclude ambiguous (0 O 1 l I |)</label></fieldset>`,
 run(_,c){
   const L=parseInt(c('len').value,10),N=parseInt(c('qty').value,10),amb=c('amb').checked;
   const sets=[['up',SETS.up],['lo',SETS.lo],['nu',SETS.nu],['sp',SETS.sp]].filter(([k])=>c(k).checked).map(([,s])=>amb?[...s].filter(ch=>!AMB.includes(ch)).join(''):s);
   if(!sets.length)return{error:'Choose at least one character type.'};
   if(!(L>=4&&L<=128))return{error:'Length must be between 4 and 128.'};
   if(!(N>=1&&N<=10000))return{error:'Quantity must be between 1 and 10,000.'};
   if(L<sets.length)return{error:`Length must be at least ${sets.length} to include every selected type.`};
   const all=sets.join('');const out=[];
   for(let n=0;n<N;n++){
     const ch=[];for(let i=0;i<L;i++)ch.push(all[rint(all.length)]);
     const pos=shuffleArr([...Array(L).keys()]);
     sets.forEach((s,k)=>{ch[pos[k]]=s[rint(s.length)]});
     out.push(shuffleArr(ch).join(''));
   }
   return{out:out.join('\n'),stats:{'Passwords':N,'Length':L,'Character types':sets.length}};
 }},

{id:'prefix',group:'Generators',name:'Bulk Email Prefix Generator',desc:'Create random email addresses from word combinations.',
 how:['Choose 1, 2, or 3 words per prefix.','Enter your domain, such as example.com.','Set how many addresses you need and click Generate.','Duplicates within the batch are never repeated.'],
 output:true,action:'Generate',exports:['txt','csv'],
 controls:`<label>Words per prefix <select id="k"><option value="1">1 word (maple)</option><option value="2" selected>2 words (mapleriver)</option><option value="3">3 words</option></select></label>
<label>Domain <input type="text" id="dom" value="example.com" style="width:220px"></label>
<label>Quantity <input type="number" id="qty" min="1" max="100000" value="20"></label>`,
 run(_,c){
   const k=parseInt(c('k').value,10),N=parseInt(c('qty').value,10),dom=c('dom').value.trim().toLowerCase();
   if(!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(dom))return{error:'Enter a valid domain, such as example.com.'};
   if(!(N>=1&&N<=100000))return{error:'Quantity must be between 1 and 100,000.'};
   const max=WORDS.length**k;
   if(N>max)return{error:`Only ${max.toLocaleString()} unique ${k}-word prefixes exist. Lower the quantity or use more words.`};
   const seen=new Set(),res=[];let tries=0;
   while(res.length<N){
     let p='';for(let i=0;i<k;i++)p+=WORDS[rint(WORDS.length)];
     if(!seen.has(p)){seen.add(p);res.push(p+'@'+dom)}
     if(++tries>N*200+10000)return{error:'Could not build enough unique addresses. Try fewer, or more words per prefix.'};
   }
   return{out:res.join('\n'),stats:{'Generated':N,'Possible combinations':max.toLocaleString()}};
 }}
];
