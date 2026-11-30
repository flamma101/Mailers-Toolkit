// js/tools/html.js: HTML Decoder and Remove Links
function decodeQP(s){
  s=s.replace(/=\r?\n/g,'');
  const enc=new TextEncoder();const bytes=[];let bad=0;
  for(let i=0;i<s.length;i++){
    const ch=s[i];
    if(ch==='='){const h=s.substr(i+1,2);if(/^[0-9A-Fa-f]{2}$/.test(h)){bytes.push(parseInt(h,16));i+=2;continue}bad++}
    const cp=s.codePointAt(i);if(cp>0xffff)i++;
    for(const b of enc.encode(String.fromCodePoint(cp)))bytes.push(b);
  }
  return{text:new TextDecoder('utf-8').decode(Uint8Array.from(bytes)),bad};
}

/* ---------- tools ---------- */
const HTML_TOOLS=[
{id:'decode',group:'Email & HTML',name:'HTML Decoder',input:true,preview:true,exports:['html','txt'],
 desc:'Decode Base64 or Quoted-Printable email content into readable HTML.',
 how:['Choose the encoding used in your source.','Paste the encoded text or drop in a file.','Click Decode. Problems are reported below the button.','Use the preview to check the result; scripts are disabled there.'],
 action:'Decode',
 controls:`<label>Encoding <select id="m"><option value="base64">Base64</option><option value="qp">Quoted-Printable</option></select></label>`,
 run(t,c){
   if(!t.trim())return{error:'Paste or import encoded text first.'};
   if(c('m').value==='base64'){
     let s=t.replace(/\s+/g,'').replace(/-/g,'+').replace(/_/g,'/');
     if(!/^[A-Za-z0-9+/]*={0,2}$/.test(s))return{error:'This is not valid Base64. It contains characters outside A–Z, a–z, 0–9, +, /, and =.'};
     if(s.length%4===1)return{error:'Base64 length is invalid. The text may be cut off.'};
     while(s.length%4)s+='=';
     let bin;try{bin=atob(s)}catch(e){return{error:'Base64 could not be decoded.'}}
     const bytes=Uint8Array.from(bin,ch=>ch.charCodeAt(0));
     let out;try{out=new TextDecoder('utf-8',{fatal:true}).decode(bytes)}catch(e){return{error:'The decoded bytes are not UTF-8 text. Check the encoding setting.'}}
     return{out,stats:{'Input characters':t.length,'Output characters':out.length}};
   }
   const{text,bad}=decodeQP(t);
   return{out:text,stats:{'Input characters':t.length,'Output characters':text.length,'Bad escapes':bad},
     warn:bad?`${bad} "=" sequence(s) were not valid hex escapes and were kept as written.`:''};
 }},

{id:'links',group:'Email & HTML',name:'Remove Links from HTML',input:true,preview:true,exports:['html'],
 desc:'Blank out every href value in HTML while keeping all other markup.',
 how:['Paste HTML or drop in an .html file.','Click Process. Every href value is replaced with an empty string.','Anchor tags, link text, classes, styles, and other attributes are kept.','Absolute, relative, and mailto links are all handled.'],
 action:'Blank hrefs',
 controls:'',
 run(t,c){
   if(!t.trim())return{error:'Paste or import HTML first.'};
   const doc=new DOMParser().parseFromString(t,'text/html');
   const as=[...doc.querySelectorAll('a[href]')];
   as.forEach(a=>a.setAttribute('href',''));
   const changed=as.length;
   const out=/<(html|head)[\s>]/i.test(t)?doc.documentElement.outerHTML:(doc.head.innerHTML.trim()?doc.head.innerHTML+'\n':'')+doc.body.innerHTML;
   return{out,stats:{'Links found':as.length,'Links changed':changed}};
 }}
];
