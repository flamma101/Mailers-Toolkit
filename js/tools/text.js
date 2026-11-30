// js/tools/text.js: Remove Duplicates, Remove Empty Lines, Shuffle Lines, Match & Replace
const TEXT_TOOLS=[
{id:'dedupe',group:'Text',name:'Remove Duplicate Lines',input:true,exports:['txt','csv'],
 desc:'Keep the first copy of each line and drop the rest.',
 how:['Paste text or drop in a file.','Choose whether capital letters should matter.','Click Process. Original order is kept.'],
 action:'Remove duplicates',controls:`<label><input type="checkbox" id="ci"> Case-insensitive (Apple = apple)</label>`,
 run(t,c){
   const L=lines(t),seen=new Set(),ci=c('ci').checked;
   const kept=L.filter(l=>{const key=ci?l.toLowerCase():l;if(seen.has(key))return false;seen.add(key);return true});
   return{out:kept.join('\n'),stats:{'Input lines':L.length,'Output lines':kept.length,'Duplicates removed':L.length-kept.length}};
 }},

{id:'emptylines',group:'Text',name:'Remove Empty Lines',input:true,exports:['txt','csv'],
 desc:'Delete blank lines and keep everything else in order.',
 how:['Paste text or drop in a file.','Optionally include lines that contain only spaces or tabs.','Click Process.'],
 action:'Remove empty lines',controls:`<label><input type="checkbox" id="ws"> Also remove lines with only spaces or tabs</label>`,
 run(t,c){
   const L=lines(t),ws=c('ws').checked;
   const kept=L.filter(l=>ws?l.trim()!=='':l!=='');
   return{out:kept.join('\n'),stats:{'Input lines':L.length,'Output lines':kept.length,'Empty lines removed':L.length-kept.length}};
 }},

{id:'shuffle',group:'Text',name:'Shuffle Lines',input:true,reshuffle:true,exports:['txt','csv'],
 desc:'Put the lines in random order. Each line appears exactly once.',
 how:['Paste text or drop in a file.','Click Shuffle to randomize the order.','Click Reshuffle to shuffle the output again.'],
 action:'Shuffle',controls:'',
 run(t){
   const L=lines(t);
   return{out:shuffleArr(L.slice()).join('\n'),stats:{'Input lines':L.length,'Output lines':L.length}};
 }},

{id:'replace',group:'Text',name:'Match & Replace',input:true,exports:['txt'],
 desc:'Find text and replace every occurrence, with optional regular expressions.',
 how:['Type the text to find and the text to put in its place.','Tick Regex to use patterns such as \\d+ or ^word.','In regex mode, use $1, $2 to reuse matched groups.','Click Replace all.'],
 action:'Replace all',
 controls:`<label>Find <input type="text" id="fd" style="width:240px"></label>
<label>Replace with <input type="text" id="rp" style="width:240px"></label>
<label><input type="checkbox" id="rx"> Regex</label>
<label><input type="checkbox" id="cs"> Case-sensitive</label>`,
 run(t,c){
   const f=c('fd').value,rx=c('rx').checked;
   if(!f)return{error:'Enter the text to find.'};
   const src=rx?f:f.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
   let re;
   try{re=new RegExp(src,'g'+(c('cs').checked?'':'i'))}catch(e){return{error:'Invalid regular expression: '+e.message}}
   const count=(t.match(re)||[]).length;
   const rep=rx?c('rp').value:c('rp').value.replace(/\$/g,'$$$$');
   return{out:t.replace(re,rep),stats:{'Replacements':count}};
 }}
];
