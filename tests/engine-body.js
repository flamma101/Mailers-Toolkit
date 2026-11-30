

function check(name,cond,detail){results.push((cond?'PASS ':'FAIL ')+name+(cond?'':'  -> '+JSON.stringify(detail)))}
const store={};
globalThis.localStorage={getItem:k=>(k in store?store[k]:null),setItem:(k,v)=>{store[k]=String(v)}};
globalThis.el=()=>({});
globalThis.toast=()=>{};
globalThis.setMsg=()=>{};
const rule=(o)=>hpClean(Object.assign({enabled:true},o));
const sample="Content-Transfer-Encoding: quoted-printable\r\nContent-Type: text/html; charset=utf-8\r\nDate: Sun, 22 Nov 2026 14:05:58 +0000 (UTC)\r\nFrom: ChatGPT <noreply@email.openai.com>\r\nMime-Version: 1.0\r\nMessage-ID: <uPndo7cHSmemPiWIvbFUvA@geopod-ismtpd-127>\r\nSubject: 4 new image styles to try\r\nTo: markadamm1994@gmail.com\r\nX-Entity-ID: u001.fuLTjbbFNnHmPBmC2XyIBw==\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n";
hpRules=hpDefaults();
let r=hpRun(sample);
const lines=r.plain.split('\r\n');
check('A defaults: Date', lines.includes('Date: [Date]'), lines);
check('A defaults: From', lines.includes('From: [fromName] <[fromEmail]>'), lines);
check('A defaults: Subject', lines.includes('Subject: [Subject]'), lines);
check('A defaults: To', lines.includes('To: [To]'), lines);
check('A defaults: Message-ID AaN (spec sample contains a 7)', lines.includes('Message-ID: <[22_22_AaN]@geopod-ismtpd-127>'), lines);
check('J untouched headers byte-identical', ['Content-Transfer-Encoding: quoted-printable','Content-Type: text/html; charset=utf-8','Mime-Version: 1.0','X-Entity-ID: u001.fuLTjbbFNnHmPBmC2XyIBw==','List-Unsubscribe-Post: List-Unsubscribe=One-Click'].every(x=>lines.includes(x)), lines);
check('J order preserved', lines.filter(Boolean).map(l=>l.split(':')[0]).join()==='Content-Transfer-Encoding,Content-Type,Date,From,Mime-Version,Message-ID,Subject,To,X-Entity-ID,List-Unsubscribe-Post', lines.map(l=>l.split(':')[0]));
check('Default From bare email -> [fromEmail]', hpRun('From: noreply@x.com').plain==='From: [fromEmail]');
// B
hpRules=hpDefaults().concat([rule({header:'Return-Path',mode:'full',source:'placeholder',value:'[returnPath]'})]);
r=hpRun('Return-Path: original@example.com');
check('B full replacement', r.plain==='Return-Path: [returnPath]', r.plain);
// C
hpRules=[rule({header:'Message-ID',mode:'partial',target:'angle-local',source:'placeholder',value:'[mid]'})];
r=hpRun('Message-ID: <Abc123XYZ@example.com>');
check('C partial local part', r.plain==='Message-ID: <[mid]@example.com>', r.plain);
// D
hpRules=[rule({header:'X-Campaign-ID',mode:'full',source:'auto',value:''})];
r=hpRun('X-Campaign-ID: Abc123XYZ');
check('D auto random tag', r.plain==='X-Campaign-ID: [9_9_AaN]', r.plain);
// E
hpRules=[rule({header:'X-Campaign-ID',mode:'full',source:'placeholder',value:'[x]',enabled:false})];
r=hpRun('X-Campaign-ID: Abc123XYZ');
check('E disabled rule leaves header', r.plain==='X-Campaign-ID: Abc123XYZ', r.plain);
check('E disabled reported', r.ruleStats[0].matched===1&&r.ruleStats[0].applied===0);
// F
hpRules=[rule({header:'X-Campaign-ID',mode:'full',source:'placeholder',value:'[x]'})];
r=hpRun('x-campaign-id: Abc123XYZ');
check('F case-insensitive', r.plain==='x-campaign-id: [x]', r.plain);
// I
r=hpRun('X-Other: keep me');
check('I unknown header untouched', r.plain==='X-Other: keep me', r.plain);
// partial email-local & display-name
hpRules=[rule({header:'Reply-To',mode:'partial',target:'email-local',source:'placeholder',value:'[replyTo]'})];
check('partial email-local', hpRun('Reply-To: abc@x.com').plain==='Reply-To: [replyTo]@x.com', hpRun('Reply-To: abc@x.com').plain);
hpRules=[rule({header:'From',mode:'partial',target:'display-name',source:'placeholder',value:'[fromName]'})];
check('partial display-name', hpRun('From: ChatGPT <a@b.com>').plain==='From: [fromName] <a@b.com>', hpRun('From: ChatGPT <a@b.com>').plain);
// folded header
hpRules=hpDefaults();
r=hpRun('Subject: a very long\r\n subject line here\r\nX-SG-EID: keep\r\n  folded continuation');
check('folded replaced entirely', r.plain.startsWith('Subject: [Subject]\r\nX-SG-EID: keep'), r.plain);
// attention: bad Message-ID
r=hpRun('Message-ID: <abc.def@x.com>');
check('attention: punctuation in local part not altered', r.plain==='Message-ID: <abc.def@x.com>' && r.attention.length===1, r);
// attention: auto on value with spaces
hpRules=[rule({header:'X-Note',mode:'full',source:'auto',value:''})];
r=hpRun('X-Note: has spaces here');
check('attention: auto with spaces left unchanged', r.plain==='X-Note: has spaces here'&&r.attention.length===1);
// address-breaking replacement
hpRules=[rule({header:'Message-ID',mode:'partial',target:'angle-local',source:'custom',value:'a@b'})];
r=hpRun('Message-ID: <x@y.com>');
check('custom replacement breaking address refused', r.plain==='Message-ID: <x@y.com>'&&r.attention.length===1, r.plain);
// duplicates
hpRules=hpDefaults();
check('duplicate detected ignoring case/space', hpDup('  date ',null)===true);
check('duplicate allowed for same index', hpDup('Date',0)===false);
// persistence round trip
hpRules=hpDefaults().concat([rule({header:'Return-Path',mode:'full',source:'placeholder',value:'[returnPath]',enabled:false})]);
hpSave();
const loaded=hpLoad();
check('G persistence round trip', loaded.rules.length===6 && loaded.rules[5].header==='Return-Path' && loaded.rules[5].enabled===false && loaded.note==='', loaded);
store[HP_STORE]='not json';
check('G corrupt storage falls back to defaults', hpLoad().rules.length===5);
// H validation of imported bad rules
check('H rejects bad header name', hpValidateRule({header:'Bad Name',mode:'full',source:'custom',value:'x'})!==null);
check('H rejects empty value', hpValidateRule({header:'X',mode:'full',source:'custom',value:'  '})!==null);
check('H rejects partial without target', hpValidateRule({header:'X',mode:'partial',source:'custom',value:'x'})!==null);
check('H rejects unknown target via prototype key', hpValidateRule({header:'X',mode:'partial',target:'constructor',source:'custom',value:'x'})!==null);
check('H accepts unknown custom placeholder', hpValidateRule({header:'X',mode:'full',source:'custom',value:'[my_custom_thing]'})===null);
check('H export/import keeps settings', JSON.stringify(Object.entries(hpClean(loaded.rules[1])).sort())===JSON.stringify(Object.entries(hpDefaults()[1]).sort()));

// ---- explicit placeholder patterns ----
const MID='Message-ID: <NMFFDAcc446795-d8d5-4051-bd9d-6f636481d001141B4E29handm_mid_prod21@email.hm.com>';
const PAT='NMFFDAcc446795-d8d5-[4_4_N]-[4_4_aN]-6f636481d001141B4E29handm_mid_prod21';
hpRules=[rule({header:'Message-ID',mode:'partial',target:'angle-local',source:'pattern',value:PAT})];
r=hpRun(MID);
check('P1 two explicit placeholders, surroundings kept, domain kept', r.plain==='Message-ID: <NMFFDAcc446795-d8d5-[4_4_N]-[4_4_aN]-6f636481d001141B4E29handm_mid_prod21@email.hm.com>', r.plain);
hpRules=[rule({header:'Message-ID',mode:'partial',target:'angle-local',source:'pattern',value:'a-[4_4_N]-[4_4_N]'})];
r=hpRun('Message-ID: <x@d.com>');
check('P2 same placeholder twice kept as separate tokens', r.plain==='Message-ID: <a-[4_4_N]-[4_4_N]@d.com>', r.plain);
check('P4 domain after @ unchanged', hpRun(MID).plain.endsWith('@email.hm.com>'));
hpRules=[rule({header:'Message-ID',mode:'partial',target:'angle-local',source:'pattern',value:'static-id'})];
check('P5 no placeholders behaves as literal', hpRun('Message-ID: <x@d.com>').plain==='Message-ID: <static-id@d.com>');
hpRules=[rule({header:'Message-ID',mode:'partial',target:'angle-local',source:'pattern',value:'a-[4_2_N]'})];
r=hpRun('Message-ID: <x@d.com>');
check('P6a invalid range flagged, header untouched', r.plain==='Message-ID: <x@d.com>'&&r.attention.length===1, r);
check('P6a validation rejects invalid range', hpValidateRule({header:'X',mode:'full',source:'pattern',value:'[4_2_N]'})!==null);
check('P6b unsupported type flagged', hpValidateRule({header:'X',mode:'full',source:'pattern',value:'[4_4_X]'})!==null);
check('P6c unbalanced bracket flagged', hpValidateRule({header:'X',mode:'full',source:'pattern',value:'a-[4_4_N'})!==null);
check('P6d named placeholder accepted', hpValidateRule({header:'X',mode:'full',source:'pattern',value:'[mid]-[4_4_N]'})===null);
hpRules=[rule({header:'X-Ref',mode:'full',source:'pattern',value:'[4_4_N]-[4_4_aN]'})];
r=hpRun('X-Ref: anything\r\nX-Ref: other value');
check('P7 same header twice both replaced', r.plain==='X-Ref: [4_4_N]-[4_4_aN]\r\nX-Ref: [4_4_N]-[4_4_aN]', r.plain);
hpRules=hpDefaults();
r=hpRun('Message-ID: <uPndo7cHSmemPiWIvbFUvA@geopod-ismtpd-127>');
check('P8 automatic default still works', r.plain==='Message-ID: <[22_22_AaN]@geopod-ismtpd-127>', r.plain);
r=hpRun(MID);
check('P8 mixed Message-ID now handled by automatic structure detection', r.attention.length===0&&r.plain==='Message-ID: <NMFFDAcc446795-d8d5-[4_4_N]-[4_4_aN]-6f636481d001141B4E29handm_mid_prod21@email.hm.com>', r.plain);
hpRules=[rule({header:'Message-ID',mode:'partial',target:'angle-local',source:'pattern',value:PAT,enabled:false})];
check('P9 disabled pattern rule leaves header unchanged', hpRun(MID).plain===MID);
hpRules=[rule({header:'Subject',mode:'full',source:'pattern',value:'[Subject]-[4_4_N]'})].concat(hpDefaults().slice(1,2));
check('P9 custom full pattern on another header', hpRun('Subject: old text\r\nFrom: a <b@c.com>').plain==='Subject: [Subject]-[4_4_N]\r\nFrom: [fromName] <[fromEmail]>');
store[HP_STORE]=JSON.stringify({version:1,rules:[{header:'Message-ID',mode:'partial',target:'angle-local',source:'pattern',value:PAT,enabled:true}]});
check('saved pattern rule loads from existing storage structure', hpLoad().rules[0].source==='pattern'&&hpLoad().note==='');

// ---- automatic Message-ID partial randomization (default rules, no manual pattern) ----
hpRules=hpDefaults();
const EX='Message-ID: <NMFFDAcc446795-d8d5-4051-bd9d-6f636481d001141B4E29handm_mid_prod21@email.hm.com>';
const EXP='Message-ID: <NMFFDAcc446795-d8d5-[4_4_N]-[4_4_aN]-6f636481d001141B4E29handm_mid_prod21@email.hm.com>';
r=hpRun(EX);
check('M1 exact example produces expected output', r.plain===EXP, r.plain);
check('M2 numeric section becomes [4_4_N]', r.plain.includes('-[4_4_N]-'));
check('M3 lowercase alphanumeric section becomes [4_4_aN]', r.plain.includes('-[4_4_aN]-'));
check('M4 static sections unchanged', r.plain.includes('NMFFDAcc446795-d8d5-') && r.plain.includes('-6f636481d001141B4E29handm_mid_prod21@'));
check('M5 domain unchanged', r.plain.endsWith('@email.hm.com>'));
check('M6 no manual pattern needed (rule is automatic default)', hpRules[4].source==='auto'&&hpRules[4].mode==='partial');
check('M7 two random tags reported', r.stats['Random tags generated']===2&&r.attention.length===0, r.stats);
r=hpRun('Message-ID: <abc-def-ghi@d.com>');
check('M8 unrecognized hyphen format left unchanged and reported', r.plain==='Message-ID: <abc-def-ghi@d.com>'&&r.attention.length===1);
r=hpRun('Message-ID: <NMFFDAcc446795-d8d5-40AB-bd9d-6f636481d001@d.com>');
check('M9 ID-like value: every digit-bearing segment tagged, separators kept', r.plain==='Message-ID: <[14_14_AaN]-[4_4_aN]-[4_4_AN]-[4_4_aN]-[12_12_aN]@d.com>', r.plain);
r=hpRun('Message-ID: <NMFFDAcc446795-d8d5-4051-1234-6f636481d001@d.com>');
check('M10 tie: leftmost equal-length numeric chosen, other kept', r.plain==='Message-ID: <NMFFDAcc446795-d8d5-[4_4_N]-1234-6f636481d001@d.com>'&&r.attention.length===0, r.plain);
r=hpRun('Message-ID: <NMFF-d8d5-4051-bd9d-6f636481d001@d.com>');
check('M11 short prefix: profile not used, generic numeric rule applies', r.plain==='Message-ID: <NMFF-d8d5-[4_4_N]-bd9d-6f636481d001@d.com>'&&r.attention.length===0, r.plain);
r=hpRun('Message-ID: <uPndo7cHSmemPiWIvbFUvA@geopod-ismtpd-127>');
check('M12 pure alphanumeric Message-ID still uses whole-value automatic tag', r.plain==='Message-ID: <[22_22_AaN]@geopod-ismtpd-127>');
hpRules=[rule({header:'X-Campaign-ID',mode:'full',source:'auto',value:''})];
check('M13 automatic structure logic does not affect other headers', hpRun('X-Campaign-ID: Abc123XYZ').plain==='X-Campaign-ID: [9_9_AaN]');
hpRules=hpDefaults();
check('M14 default rules unchanged for Date/Subject/To/From', hpRun('Date: x\r\nSubject: y\r\nTo: a@b.c\r\nFrom: Z <z@q.com>').plain==='Date: [Date]\r\nSubject: [Subject]\r\nTo: [To]\r\nFrom: [fromName] <[fromEmail]>');

// ---- dot-separated and generic Message-ID segments ----
hpRules=hpDefaults();
r=hpRun('Message-Id: <1795759218124.93c86c9b9cf94@Nodemailer>');
check('X1 exact dot example', r.plain==='Message-Id: <[13_13_N].93c86c9b9cf94@Nodemailer>', r.plain);
check('X1 mixed segment unchanged', r.plain.includes('.93c86c9b9cf94@'));
check('X1 domain unchanged', r.plain.endsWith('@Nodemailer>'));
r=hpRun('Message-ID: <1234567.12345678@d.com>');
check('X2 longest eligible segment chosen, shorter kept', r.plain==='Message-ID: <1234567.[8_8_N]@d.com>'&&r.attention.length===0, r.plain);
check('X2 only one segment replaced', r.stats['Random tags generated']===1, r.stats);
r=hpRun('Message-ID: <12345678.87654321@d.com>');
check('X3 equal length: leftmost wins deterministically', r.plain==='Message-ID: <[8_8_N].87654321@d.com>', r.plain);
r=hpRun('Message-ID: <93c86c9b9cf94.abcdef123@d.com>');
check('X4 mixed segments with digits are tagged, separators kept', r.plain==='Message-ID: <[13_13_aN].[9_9_aN]@d.com>', r.plain);
r=hpRun('Message-ID: <93c86c9b9cf94.1795759218124@d.com>');
check('X4 numeric segment replaced, mixed segment kept', r.plain==='Message-ID: <93c86c9b9cf94.[13_13_N]@d.com>', r.plain);
r=hpRun('Message-ID: <1795759218124.abc@mail1234567.com>');
check('X5 domain with digits untouched', r.plain==='Message-ID: <[13_13_N].abc@mail1234567.com>', r.plain);
r=hpRun('Message-ID: <123.abc@d.com>');
check('X6 numeric segment below 4 digits not eligible', r.plain==='Message-ID: <123.abc@d.com>'&&r.attention.length===1, r.plain);
r=hpRun('Message-ID: <1795759218124@Nodemailer>');
check('X7 no separators: whole-value numeric tag as before', r.plain==='Message-ID: <[13_13_N]@Nodemailer>', r.plain);
r=hpRun('Message-ID: <NMFFDAcc446795-d8d5-4051-bd9d-6f636481d001141B4E29handm_mid_prod21@email.hm.com>');
check('X8 hyphen profile still wins over generic rule', r.plain==='Message-ID: <NMFFDAcc446795-d8d5-[4_4_N]-[4_4_aN]-6f636481d001141B4E29handm_mid_prod21@email.hm.com>', r.plain);
hpRules=[rule({header:'X-Ref',mode:'partial',target:'angle-local',source:'auto',value:''})];
r=hpRun('X-Ref: <1795759218124.93c86c9b9cf94@x.com>');
check('X9 other headers not affected by dot rule', r.plain==='X-Ref: <1795759218124.93c86c9b9cf94@x.com>'&&r.attention.length===1, r.plain);
hpRules=hpDefaults();

// ---- separator positions must not change (. - _) ----
function seps(str){const out=[];for(let i=0;i<str.length;i++)if('._-'.includes(str[i]))out.push(i+':'+str[i]);return out.join(' ')}
function expandTags(str){return str.replace(/\[(\d+)_(\d+)_([A-Za-z_]+)\]/g,(m,a,b)=>'x'.repeat(+a))}
const sepCases=[
 '1795759218124.93c86c9b9cf94',
 '12345678_abc.87654321-xyz',
 '1234_5678',
 'ab_1234567_cd.x',
 'NMFFDAcc446795-d8d5-4051-bd9d-6f636481d001141B4E29handm_mid_prod21',
 'Q1_2026-0042.batch_9988776655',
 'x-1234-y_5678.z'
];
hpRules=hpDefaults();
let allSepOk=true,allLenOk=true,detail=[];
for(const local of sepCases){
  const r=hpRun('Message-ID: <'+local+'@example.com>');
  const outLocal=(r.plain.match(/<(.*)@/)||[])[1]||'';
  const expanded=expandTags(outLocal);
  if(seps(expanded)!==seps(local))allSepOk=false,detail.push([local,outLocal,seps(local),seps(expanded)]);
  if(expanded.length!==local.length)allLenOk=false,detail.push([local,'len',expanded.length,local.length]);
}
check('S1 every separator keeps its index (. - _) in all cases',allSepOk,detail.slice(0,3));
check('S2 expanded output has the same length as the original',allLenOk,detail.slice(0,3));
let r1=hpRun('Message-ID: <12345678_abc.87654321-xyz@example.com>');
check('S3 underscore is a separator: 8-digit segment replaced, others kept',r1.plain==='Message-ID: <[8_8_N]_abc.87654321-xyz@example.com>',r1.plain);
let r2=hpRun('Message-ID: <ab_1234567_cd.x@example.com>');
check('S4 underscore-separated numeric segment replaced',r2.plain==='Message-ID: <ab_[7_7_N]_cd.x@example.com>',r2.plain);
let r3=hpRun('Message-ID: <1795759218124.93c86c9b9cf94@Nodemailer>');
check('S5 dot example unchanged after edit',r3.plain==='Message-ID: <[13_13_N].93c86c9b9cf94@Nodemailer>',r3.plain);
let r4=hpRun('Message-ID: <NMFFDAcc446795-d8d5-4051-bd9d-6f636481d001141B4E29handm_mid_prod21@email.hm.com>');
check('S6 hyphen profile example unchanged after edit',r4.plain==='Message-ID: <NMFFDAcc446795-d8d5-[4_4_N]-[4_4_aN]-6f636481d001141B4E29handm_mid_prod21@email.hm.com>',r4.plain);

let f1=hpRun('Message-ID: <q5ExvpS_UXMCX765N70YCQODX1D7R868YPK@questionprov.com>');
check('F1 mixed ID with underscore: each digit-bearing segment tagged, separator kept',f1.plain==='Message-ID: <[7_7_AaN]_[27_27_AN]@questionprov.com>',f1.plain);
check('F2 that case reports the tags it generated',f1.stats['Random tags generated']===2&&f1.attention.length===0,f1.stats);
let f2=hpRun('Message-ID: <abc.def@x.com>');
check('F3 letter-only words are not randomized',f2.plain==='Message-ID: <abc.def@x.com>'&&f2.attention.length===1,f2.plain);
let f3=hpRun('Message-ID: <1795759218124.93c86c9b9cf94@Nodemailer>');
check('F4 numeric-segment rule still keeps mixed segment',f3.plain==='Message-ID: <[13_13_N].93c86c9b9cf94@Nodemailer>',f3.plain);
const fb=['q5ExvpS_UXMCX765N70YCQODX1D7R868YPK','a1b2_c3d4.e5f6g7'];
let fbOk=true,fbDetail=[];
for(const loc of fb){const r=hpRun('Message-ID: <'+loc+'@example.com>');const ol=(r.plain.match(/<(.*)@/)||[])[1]||'';const ex=expandTags(ol);
  if(seps(ex)!==seps(loc)||ex.length!==loc.length){fbOk=false;fbDetail.push([loc,ol])}}
check('F5 fallback keeps every separator index and total length',fbOk,fbDetail);


