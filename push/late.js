// Runs every few minutes from GitHub Actions (.github/workflows/late.yml).
// Sends a phone notification (Web Push) when a student who went out did not come back on time:
// to the staff member who let him out, to the staff on duty now, and to the boarding-school managers.
// Also delivers test notifications that staff request from the app (collection pushq).
// It signs in with the service-account key stored in the repository secret FIREBASE_SA; the push keys live in Firestore (/secrets, no app access).
const TZ='Asia/Jerusalem',H=36e5,M=6e4;
const REMIND_EVERY=30*M,MAX_SENDS=3,LOOKBACK=12*H;

function il(ts){const o={};new Intl.DateTimeFormat('en-CA',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(ts)).forEach(p=>o[p.type]=p.value);
  return {ymd:`${o.year}-${o.month}-${o.day}`,min:+o.hour*60+ +o.minute,hm:`${o.hour}:${o.minute}`}}
const toMin=s=>{const [h,m]=String(s||'0:0').split(':').map(Number);return h*60+(m||0)};
function addD(ymd,n){const d=new Date(ymd+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}
const rk=k=>'d'+k.replace(/-/g,'');

// who is on duty right now (same rule as the app: evening shift belongs to the day it started)
function dutyNow(now,roster,app){const t=il(now),from=toMin(app?.shiftFrom||'18:30'),to=toMin(app?.shiftTo||'07:30');
  const key=t.min<to?addD(t.ymd,-1):t.min>=from?t.ymd:null;return key?((roster?.d||{})[rk(key)]||[]).map(x=>x.u).filter(Boolean):[]}

// pure decision step: what to send now, given the data (tested locally)
function plan({now,owner,staff,status,students,roster,app,sec,logs}){
  const active=new Set(staff.filter(s=>s.active!==false).map(s=>s.id));if(owner?.uid)active.add(owner.uid);
  const mgrs=new Set(staff.filter(s=>s.active!==false&&s.perms?.mgr).map(s=>s.id));if(owner?.uid)mgrs.add(owner.uid);
  const duty=dutyNow(now,roster,app).filter(u=>active.has(u));
  const grace=(+sec?.lateGrace||0)*M,out=[],logW=[];
  for(const [sid,t] of Object.entries(status)){
    if(!t||t.state!=='out'||!t.backBy||t.long)continue;
    const s=students[sid];if(!s||s.left||s.guest)continue;
    const late=now-t.backBy;if(late<grace||late>LOOKBACK)continue;
    const key=sid+'_'+t.backBy,lg=logs[key]||{n:0,last:0};
    if(lg.n>=MAX_SENDS||(lg.n&&now-lg.last<REMIND_EVERY))continue;
    const first=!lg.n,to=new Set([...mgrs,...duty]);if(first&&t.by&&active.has(t.by))to.add(t.by);
    const mins=Math.round(late/M),why=t.reason?` (${t.reason})`:'';
    out.push({to:[...to],msg:{title:first?'⏰ תלמיד לא חזר בזמן':`⏰ עדיין לא חזר · ${mins>=60?Math.floor(mins/60)+' ש׳ ':''}${mins%60} ד׳ איחור`,
      body:`${s.name||''} היה אמור לחזור ב-${il(t.backBy).hm}${why}${t.byName?' · יצא באישור '+t.byName:''}`,tag:'late-'+sid+'-'+t.backBy,url:'./?go=out',urgent:true}});
    logW.push([key,{n:lg.n+1,last:now,sid}]);
  }
  return {out,logW,duty};
}

async function main(){
  const admin=require('firebase-admin'),webpush=require('web-push');
  const sa=process.env.FIREBASE_SA;if(!sa){console.log('FIREBASE_SA secret is not set yet – nothing to do');return}
  admin.initializeApp({credential:admin.credential.cert(JSON.parse(sa)),projectId:'pnimiya-880d7'});
  const db=admin.firestore(),now=Date.now();
  // push keys: created once, private key stays in Firestore (no client can read /secrets)
  const vref=db.doc('secrets/vapid');let v=(await vref.get()).data();
  if(!v){const k=webpush.generateVAPIDKeys();v={pub:k.publicKey,priv:k.privateKey,at:now};await vref.set(v);console.log('created push keys')}
  webpush.setVapidDetails('https://dtpnimiya-star.github.io/pnimiya/',v.pub,v.priv);
  // cheap first pass (runs every few minutes): only students marked out + pending test requests
  const [outQ,qD,secD]=await Promise.all([db.collection('status').where('state','==','out').get(),db.collection('pushq').get(),db.doc('settings/security').get()]);
  const sec=secD.data()||{},grace=(+sec.lateGrace||0)*M;
  const status=Object.fromEntries(outQ.docs.filter(d=>d.id[0]!=='_').map(d=>[d.id,d.data()]));
  // once a day after 08:30: queue the morning report e-mails to the class educators
  try{const mr=await require('./morning.js').runMorning(db,now,il,status);if(mr)console.log(JSON.stringify(mr))}catch(e){console.log('morning report error',e.message)}
  const lateKeys=Object.entries(status).filter(([,t])=>t.backBy&&!t.long&&now-t.backBy>=grace&&now-t.backBy<=LOOKBACK).map(([sid,t])=>sid+'_'+t.backBy);
  const logs={};for(const k of lateKeys){const d=await db.doc('pushlog/'+k).get();if(d.exists)logs[k]=d.data()}
  const due=lateKeys.some(k=>{const lg=logs[k];return !lg||(lg.n<MAX_SENDS&&now-lg.last>=REMIND_EVERY)});
  if(!due&&qD.empty){await db.doc('settings/push').set({pub:v.pub,lastRun:now},{merge:true});console.log(JSON.stringify({out:outQ.size,late:lateKeys.length,sent:0}));return}
  // something to send: load the rest
  const get=async c=>(await db.collection(c).get()).docs;
  const [ownerD,staffD,stuD,rosterD,appD,subD]=await Promise.all([db.doc('config/owner').get(),get('staff'),get('students'),db.doc('settings/roster').get(),db.doc('settings/app').get(),get('pushsubs')]);
  const p=plan({now,owner:ownerD.data(),staff:staffD.map(d=>({id:d.id,...d.data()})),status,students:Object.fromEntries(stuD.map(d=>[d.id,d.data()])),
    roster:rosterD.data(),app:appD.data(),sec,logs});
  // test notifications requested from the app
  for(const q of qD.docs){const x=q.data();if(x.to)p.out.push({to:[x.to],msg:{title:x.title||'🔔 בדיקת התראות',body:x.body||'ההתראות פועלות גם כשהאפליקציה סגורה',tag:'test-'+q.id,url:'./'}});await q.ref.delete()}
  const subs=subD.map(d=>({ref:d.ref,...d.data()}));let sent=0,gone=0;const dead=new Set();
  for(const o of p.out){for(const s of subs.filter(s=>o.to.includes(s.uid)&&!dead.has(s.ref.path))){
    try{await webpush.sendNotification(s.sub,JSON.stringify(o.msg),{TTL:3*3600,urgency:'high'});sent++}
    catch(e){if(e.statusCode===404||e.statusCode===410){dead.add(s.ref.path);await s.ref.delete();gone++}else console.log('send error',e.statusCode||e.message)}}}
  for(const [k,val] of p.logW)await db.doc('pushlog/'+k).set(val);
  await db.doc('settings/push').set({pub:v.pub,lastRun:now,devices:subs.length-gone,...(sent?{lastSent:now}:{})},{merge:true});
  console.log(JSON.stringify({late:p.logW.length,messages:p.out.length,sent,removed:gone,devices:subs.length-gone,duty:p.duty.length}));
}
// Firebase daily free quota used up: nothing can be read until 10:00 – end quietly (no failure e-mails every 5 minutes)
if(require.main===module)main().catch(e=>{if(e&&(e.code===8||/RESOURCE_EXHAUSTED|Quota exceeded/.test(e.message||''))){console.log('Firebase daily quota is used up – skipping until it resets at 10:00');return}console.error(e);process.exit(1)});
module.exports={plan,il,dutyNow};
