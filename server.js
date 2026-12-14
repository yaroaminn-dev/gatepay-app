const express=require('express'),crypto=require('crypto'),{Pool}=require('pg'),rl=require('express-rate-limit');
const E=process.env,pool=new Pool({connectionString:E.DATABASE_URL,ssl:E.PGSSL==='0'?false:{rejectUnauthorized:false}});
const app=express();app.set('trust proxy',1);app.use(express.json({limit:'50kb'}),express.static('public',{maxAge:'1h'}));
app.use('/api',rl({windowMs:60000,limit:90}));
const q=(s,p)=>pool.query(s,p).then(r=>r.rows);
const S=async()=>Object.fromEntries((await q('select * from settings')).map(r=>[r.k,r.v]));
const hm=(k,d)=>crypto.createHmac('sha256',k).update(d).digest();
async function tg(m,b){const r=await fetch(`https://api.telegram.org/bot${E.BOT_TOKEN}/${m}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});return r.json()}
function parse(init){const p=new URLSearchParams(init),h=p.get('hash');p.delete('hash');
 const c=[...p.entries()].map(([k,v])=>k+'='+v).sort().join('\n');
 const ok=crypto.timingSafeEqual(hm(hm('WebAppData',E.BOT_TOKEN),c),Buffer.from(h||'','hex').length===32?Buffer.from(h,'hex'):Buffer.alloc(32));
 if(!ok||Date.now()/1000-(+p.get('auth_date')||0)>86400)return null;
 return{u:JSON.parse(p.get('user')),sp:p.get('start_param')}}
const isTgAdmin=u=>(E.ADMIN_TG_IDS||'').split(',').map(s=>s.trim()).includes(String(u.id))||!!(E.ADMIN_TG_USERNAME&&u.username&&u.username.toLowerCase()===E.ADMIN_TG_USERNAME.toLowerCase());
async function auth(req,res,next){try{
 const a=parse(req.get('x-init')||'');if(!a)return res.status(401).json({e:'Open this app from Telegram'});
 const s=await S();if(s.maintenance==='1')return res.status(503).json({e:'Under maintenance'});
 const dh=crypto.createHash('sha256').update(req.get('x-dev')||'').digest('hex').slice(0,32);
 let [u]=await q('select * from users where tg_id=$1',[a.u.id]);
 if(!u){let ref=null;const m=/^r(\d+)$/.exec(a.sp||'');
  if(m&&+m[1]!==a.u.id){const [r]=await q('select id,device_hash from users where tg_id=$1',[+m[1]]);if(r&&r.device_hash!==dh)ref=r.id}
  [u]=await q('insert into users(tg_id,username,first_name,photo,ref_by,device_hash) values($1,$2,$3,$4,$5,$6) returning *',[a.u.id,a.u.username,a.u.first_name,a.u.photo_url,ref,dh])}
 if(u.status!=='active')return res.status(403).json({e:'Account '+u.status});
 req.u=u;req.tgu=a.u;req.s=s;next()}catch(e){console.error(e);res.status(500).json({e:'Server error'})}}
async function tr(fn){const c=await pool.connect();try{await c.query('begin');const r=await fn(c);await c.query('commit');return r}catch(e){await c.query('rollback');throw e}finally{c.release()}}
const credit=(c,id,amt,type,note)=>c.query('update users set balance=balance+$1,total_earned=total_earned+case when $1>0 and $2<>\'adjust\' then $1 else 0 end where id=$3',[amt,type,id]).then(()=>c.query('insert into tx(user_id,type,amount,note) values($1,$2,$3,$4)',[id,type,amt,note]));
async function refCheck(c,u,s){const [x]=(await c.query('select ref_by,ref_paid from users where id=$1 for update',[u.id])).rows;
 if(!x||!x.ref_by||x.ref_paid)return;const n=(await c.query('select count(*)::int n from task_claims where user_id=$1',[u.id])).rows[0].n;
 if(n>=+s.ref_min_tasks){await c.query('update users set ref_paid=true where id=$1',[u.id]);await credit(c,x.ref_by,+s.ref_reward,'referral','Referral: '+(u.username||u.first_name))}}
app.get('/api/me',auth,async(req,res)=>{const {u,s}=req,id=u.id;
 const [[st],tasks,txs,top,[rf]]=await Promise.all([q('select (select count(*)::int from task_claims where user_id=$1) done',[id]),
 q(`select t.*,exists(select 1 from task_claims c where c.task_id=t.id and c.user_id=$1) done from tasks t where active and (expires_at is null or expires_at>now()) and (max_claims is null or max_claims>(select count(*) from task_claims where task_id=t.id)) order by id desc`,[id]),
 q('select type,amount,note,created_at from tx where user_id=$1 order by id desc limit 15',[id]),
 s.lb_visible==='1'?q(`select u.username,u.first_name,u.photo,sum(t.amount)::float e from tx t join users u on u.id=t.user_id where t.amount>0 and t.type<>'adjust' and t.created_at>now()-($1||' days')::interval group by u.id order by e desc limit 3`,[s.lb_days]):[],
 q('select count(*)::int total,count(*) filter(where ref_paid)::int ok from users where ref_by=$1',[id])]);
 const today=new Date().toISOString().slice(0,10);
 res.json({isAdmin:isTgAdmin(req.tgu),user:{...u,device_hash:undefined},stats:{done:st.done,ref:rf,checkedIn:u.last_checkin&&u.last_checkin.toISOString?.().slice(0,10)===today||String(u.last_checkin).startsWith(today)},tasks,txs,top,link:`https://t.me/${E.BOT_USERNAME}?startapp=r${u.tg_id}`,
 settings:{app_name:s.app_name,welcome:s.welcome,checkin:s.checkin_reward,ref:s.ref_reward,min_wd:s.min_wd,max_wd:s.max_wd,fee:s.wd_fee,support:s.support}})});
app.post('/api/checkin',auth,async(req,res)=>{try{const r=await tr(async c=>{const [u]=(await c.query('select * from users where id=$1 for update',[req.u.id])).rows;
 const t=new Date().toISOString().slice(0,10),y=new Date(Date.now()-864e5).toISOString().slice(0,10),l=u.last_checkin?new Date(u.last_checkin.getTime()-u.last_checkin.getTimezoneOffset()*6e4).toISOString().slice(0,10):null;
 if(l===t)throw Error('Already checked in today');const st=l===y?u.streak+1:1,amt=+req.s.checkin_reward+(st%7===0?+req.s.streak_bonus:0);
 await c.query('update users set streak=$1,last_checkin=$2 where id=$3',[st,t,u.id]);await credit(c,u.id,amt,'checkin','Day '+st+' check-in');return{amt,st}});res.json(r)}catch(e){res.status(400).json({e:e.message})}});
app.post('/api/tasks/:id/claim',auth,async(req,res)=>{try{const r=await tr(async c=>{
 const [t]=(await c.query('select * from tasks where id=$1 and active and (expires_at is null or expires_at>now()) for update',[req.params.id])).rows;if(!t)throw Error('Task unavailable');
 if(t.max_claims&&(await c.query('select count(*)::int n from task_claims where task_id=$1',[t.id])).rows[0].n>=t.max_claims)throw Error('Task is full');
 if(t.auto_verify&&t.chat_id){const m=await tg('getChatMember',{chat_id:t.chat_id,user_id:req.u.tg_id});
  if(!m.ok||!['member','administrator','creator'].includes(m.result.status))throw Error('Join the channel first, then verify')}
 const ins=await c.query('insert into task_claims(user_id,task_id) values($1,$2) on conflict do nothing',[req.u.id,t.id]);if(!ins.rowCount)throw Error('Already claimed');
 await credit(c,req.u.id,+t.reward,'task',t.title);await refCheck(c,req.u,req.s);return{reward:t.reward}});res.json(r)}catch(e){res.status(400).json({e:e.message})}});
app.post('/api/promo',auth,async(req,res)=>{try{const r=await tr(async c=>{const code=String(req.body.code||'').trim().toUpperCase();
 const [p]=(await c.query('select * from promos where code=$1 and active and (expires_at is null or expires_at>now()) for update',[code])).rows;if(!p)throw Error('Invalid or expired code');
 const n=(await c.query('select count(*)::int a,count(*) filter(where user_id=$2)::int b from promo_uses where code=$1',[code,req.u.id])).rows[0];
 if(p.max_uses&&n.a>=p.max_uses)throw Error('Code limit reached');if(n.b>=p.per_user)throw Error('You already used this code');
 await c.query('insert into promo_uses(code,user_id) values($1,$2)',[code,req.u.id]);await credit(c,req.u.id,+p.reward,'promo','Code '+code);return{reward:p.reward}});res.json(r)}catch(e){res.status(400).json({e:e.message})}});
app.post('/api/withdraw',auth,async(req,res)=>{try{const{amount,bank,acct_no,acct_name}=req.body,a=+amount,s=req.s;
 if(!(a>=+s.min_wd&&a<=+s.max_wd))throw Error(`Amount must be ₦${s.min_wd}–₦${s.max_wd}`);if(!/^\d{10}$/.test(acct_no||'')||!bank||!acct_name)throw Error('Enter a valid bank, 10-digit account number and name');
 await tr(async c=>{await credit(c,req.u.id,-a,'withdraw','Withdrawal request');await c.query('insert into withdrawals(user_id,amount,fee,bank,acct_no,acct_name) values($1,$2,$3,$4,$5,$6)',[req.u.id,a-+s.wd_fee,s.wd_fee,bank,acct_no,acct_name])});res.json({ok:1})}
 catch(e){res.status(400).json({e:e.code==='23514'?'Insufficient balance':e.message})}});
app.get('/api/withdrawals',auth,async(req,res)=>res.json(await q('select id,amount,bank,status,reason,created_at from withdrawals where user_id=$1 order by id desc limit 20',[req.u.id])));
// ---- admin ----
const sign=u=>{const b=Buffer.from(JSON.stringify({u,x:Date.now()+36e5})).toString('base64url');return b+'.'+hm(E.ADMIN_SECRET,b).toString('base64url')};
function adm(req,res,next){const [b,s]=(req.get('x-admin')||'').split('.');try{if(b&&s&&crypto.timingSafeEqual(hm(E.ADMIN_SECRET,b),Buffer.from(s,'base64url'))){const d=JSON.parse(Buffer.from(b,'base64url'));if(d.x>Date.now()){req.a=d.u;return next()}}}catch{}res.status(401).json({e:'Admin login required'})}
app.post('/admin/login',rl({windowMs:9e5,limit:10}),(req,res)=>{const ok=(a,b)=>a.length===b.length&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));
 if(ok(String(req.body.user),E.ADMIN_USER)&&ok(String(req.body.pass),E.ADMIN_PASS))return res.json({token:sign(E.ADMIN_USER)});res.status(401).json({e:'Wrong credentials'})});
app.post('/admin/tg-login',rl({windowMs:9e5,limit:20}),(req,res)=>{try{const a=parse(String(req.body.init||''));if(!a)return res.status(401).json({e:'Open this from the Telegram app'});
 if(!isTgAdmin(a.u))return res.status(403).json({e:'This Telegram account is not an admin'});res.json({token:sign('tg:'+(a.u.username||a.u.id))})}catch{res.status(401).json({e:'Invalid login'})}});
const log=(a,action,d)=>q('insert into audit(actor,action,detail) values($1,$2,$3)',[a,action,JSON.stringify(d)]);
app.get('/admin/stats',adm,async(req,res)=>res.json((await q(`select (select count(*) from users)::int users,(select count(*) from users where status<>'active')::int blocked,(select coalesce(sum(amount),0) from tx where amount>0 and type<>'adjust')::float earned,(select coalesce(sum(amount),0) from withdrawals where status='paid')::float paid,(select count(*) from withdrawals where status='pending')::int pending,(select count(*) from task_claims)::int claims,(select count(*) from users where ref_paid)::int refs`))[0]));
app.get('/admin/users',adm,async(req,res)=>{const s='%'+(req.query.s||'')+'%';res.json(await q('select id,tg_id,username,first_name,balance,status,created_at from users where username ilike $1 or tg_id::text like $1 order by id desc limit 50',[s]))});
app.post('/admin/users/:id/status',adm,async(req,res)=>{if(!['active','suspended','banned'].includes(req.body.status))return res.sendStatus(400);await q('update users set status=$1 where id=$2',[req.body.status,req.params.id]);await log(req.a,'status',{id:req.params.id,...req.body});res.json({ok:1})});
app.post('/admin/users/:id/adjust',adm,async(req,res)=>{try{const a=+req.body.amount;if(!a||!req.body.note)throw Error('Amount and reason required');await tr(c=>credit(c,req.params.id,a,'adjust',req.body.note));await log(req.a,'adjust',{id:req.params.id,...req.body});res.json({ok:1})}catch(e){res.status(400).json({e:e.message})}});
const crud=(path,tbl,key,cols)=>{app.get('/admin/'+path,adm,async(r,s)=>s.json(await q(`select * from ${tbl} order by ${key} desc`)));
 app.post('/admin/'+path,adm,async(r,s)=>{const v=cols.map(c=>r.body[c]===''?null:r.body[c]);try{if(r.body[key]&&path!=='promos')await q(`update ${tbl} set ${cols.map((c,i)=>c+'=$'+(i+1)).join(',')} where ${key}=$${cols.length+1}`,[...v,r.body[key]]);
  else await q(`insert into ${tbl}(${cols}) values(${cols.map((_,i)=>'$'+(i+1))}) on conflict ${path==='promos'?'(code) do update set '+cols.map(c=>c+'=excluded.'+c):'do nothing'}`,v);await log(r.a,path,r.body);s.json({ok:1})}catch(e){s.status(400).json({e:e.message})}});
 app.delete('/admin/'+path+'/:id',adm,async(r,s)=>{await q(`delete from ${tbl} where ${key}=$1`,[r.params.id]).catch(()=>q(`update ${tbl} set active=false where ${key}=$1`,[r.params.id]));await log(r.a,'delete '+path,r.params);s.json({ok:1})})};
crud('tasks','tasks','id',['title','descr','kind','url','chat_id','reward','max_claims','expires_at','active','auto_verify']);
crud('promos','promos','code',['code','reward','max_uses','per_user','expires_at','active']);
app.get('/admin/withdrawals',adm,async(req,res)=>res.json(await q('select w.*,u.username,u.tg_id from withdrawals w join users u on u.id=w.user_id order by w.id desc limit 100')));
app.post('/admin/withdrawals/:id',adm,async(req,res)=>{try{const{action,reason,payment_ref}=req.body;await tr(async c=>{const [w]=(await c.query('select * from withdrawals where id=$1 for update',[req.params.id])).rows;
 if(action==='approve'&&w.status==='pending')await c.query("update withdrawals set status='approved' where id=$1",[w.id]);
 else if(action==='reject'&&['pending','approved'].includes(w.status)){if(!reason)throw Error('Reason required');await c.query("update withdrawals set status='rejected',reason=$2 where id=$1",[w.id,reason]);await credit(c,w.user_id,+w.amount+ +w.fee,'refund','Withdrawal rejected')}
 else if(action==='paid'&&w.status==='approved'){if(!payment_ref)throw Error('Payment reference required');await c.query("update withdrawals set status='paid',payment_ref=$2 where id=$1",[w.id,payment_ref])}else throw Error('Invalid status change')});
 await log(req.a,'withdrawal',{id:req.params.id,...req.body});res.json({ok:1})}catch(e){res.status(400).json({e:e.message})}});
app.get('/admin/settings',adm,async(req,res)=>res.json(await S()));
app.post('/admin/settings',adm,async(req,res)=>{for(const[k,v]of Object.entries(req.body))await q('insert into settings values($1,$2) on conflict(k) do update set v=$2',[k,String(v)]);await log(req.a,'settings',req.body);res.json({ok:1})});
app.get('/admin/audit',adm,async(req,res)=>res.json(await q('select * from audit order by id desc limit 100')));
(async()=>{await pool.query(require('fs').readFileSync(__dirname+'/schema.sql','utf8'));app.listen(E.PORT||3000,()=>console.log('GATEPAY up'))})();
