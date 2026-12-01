import { getSql, dbSource } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/verify.server";
import { assertSameSiteRequest } from "@/lib/auth/isolation.server";
import { survey } from "@/lib/number-geometry";

type Operation = "survey" | "twins";
type Order = {
  id: string; user_id: string; operation: Operation; argument: number;
  currency: string; amount_minor: number; creator_bps: number;
  stripe_session_id: string | null; stripe_intent_id: string | null;
  result: Record<string, unknown> | null; captured_at: unknown; cancelled_at: unknown;
};
type Intent = {
  id: string; status: string; currency: string; amount: number;
  amount_capturable: number; amount_received: number; metadata: Record<string,string>;
};
type Session = {
  id: string; status: string; url: string | null; currency: string;
  amount_total: number; client_reference_id: string; payment_intent: Intent | string | null;
};
class Failure extends Error {
  constructor(readonly status:number,message:string){super(message);}
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function json(value:unknown,status=200){
  return Response.json(value,{status,headers:{"Cache-Control":"no-store"}});
}
function intEnv(key:string,min:number,max:number){
  const raw=process.env[key]?.trim();
  const n=raw&&/^\d+$/.test(raw)?Number(raw):NaN;
  return Number.isSafeInteger(n)&&n>=min&&n<=max?n:null;
}
function config(){
  const secret=process.env.STRIPE_SECRET_KEY?.trim();
  let origin:string|null=null;
  try{const u=new URL(process.env.EIGENOMY_PUBLIC_ORIGIN||"");if(u.protocol==="https:"&&!u.username&&!u.password)origin=u.origin;}catch{}
  const bps=intEnv("EIGENOMY_CREATOR_BPS",1000,10000);
  return {ready:Boolean(secret&&origin&&bps!==null&&dbSource==="neon"),secret,origin,bps,
    survey:intEnv("EIGENOMY_SURVEY_CENTS",50,100000000),
    twins:intEnv("EIGENOMY_TWINS_CENTS",50,100000000),
    engine:process.env.GEOPRIME_ORIGIN?.trim(),engineKey:process.env.GEOPRIME_SERVICE_KEY?.trim()};
}
function validate(input:Record<string,unknown>){
  const op=input.operation,n=input.argument;
  if((op!=="survey"&&op!=="twins")||typeof n!=="number"||!Number.isInteger(n)||
    (op==="survey"?n<961||n>1000000:n<128||n>4096))
    throw new Failure(400,"Invalid operation or argument");
  return {op,n} as {op:Operation;n:number};
}
async function stripe<T>(path:string,values?:Record<string,string>,key?:string):Promise<T>{
  const c=config();if(!c.secret)throw new Failure(503,"Payment service unavailable");
  const headers:Record<string,string>={Authorization:"Bearer "+c.secret};
  if(values)headers["Content-Type"]="application/x-www-form-urlencoded";
  if(key)headers["Idempotency-Key"]=key;
  const r=await fetch("https://api.stripe.com/v1/"+path,{method:values?"POST":"GET",headers,
    body:values?new URLSearchParams(values):undefined,signal:AbortSignal.timeout(12000)});
  if(!r.ok)throw new Failure(502,"Payment provider did not complete the operation");
  return await r.json() as T;
}
async function engine(path:string,body?:Record<string,unknown>){
  const c=config();
  if(!c.engine||!c.engineKey||c.engineKey.length<32)throw new Failure(503,"Native engine unavailable");
  const base=new URL(c.engine);
  if(base.protocol!=="https:"||base.username||base.password)throw new Failure(503,"Native engine origin requires HTTPS");
  return fetch(new URL(path,base.origin),{method:body?"POST":"GET",
    headers:{Authorization:"Bearer "+c.engineKey,...(body?{"Content-Type":"application/json"}:{})},
    body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(10000)});
}
export async function quote(){
  const c=config();let engineReady=false;
  if(c.ready&&c.twins!==null&&c.engine&&c.engineKey){try{engineReady=(await engine("/api/health")).ok;}catch{}}
  return json({currency:"usd",operations:[
    {name:"survey",min:961,max:1000000,amount_minor:c.survey,available:c.ready&&c.survey!==null},
    {name:"twins",min:128,max:4096,amount_minor:c.twins,available:c.ready&&c.twins!==null&&engineReady}
  ],payment:"authorization before computation; capture after stored result"});
}
async function orderFor(id:string,userId:string):Promise<Order>{
  const sql=await getSql();
  const rows=await sql.query<Order>("select * from eigenomy_orders where id=$1 and user_id=$2",[id,userId]);
  if(!rows[0])throw new Failure(404,"Order missing");
  return rows[0];
}
async function sessionFor(order:Order){
  if(!order.stripe_session_id)throw new Failure(409,"Checkout has not been opened");
  return stripe<Session>("checkout/sessions/"+encodeURIComponent(order.stripe_session_id)+"?expand%5B%5D=payment_intent");
}
function checkedIntent(s:Session,o:Order):Intent|null{
  if(s.id!==o.stripe_session_id||s.client_reference_id!==o.id||s.currency!==o.currency||s.amount_total!==o.amount_minor)
    throw new Failure(409,"Checkout identity or amount differs from order");
  if(!s.payment_intent||typeof s.payment_intent==="string")return null;
  const pi=s.payment_intent;
  if(pi.currency!==o.currency||pi.amount!==o.amount_minor||pi.metadata?.order_id!==o.id)
    throw new Failure(409,"Authorization differs from order");
  return pi;
}
async function checkout(id:string,userId:string,input:Record<string,unknown>){
  const {op,n}=validate(input),c=config();
  if(!c.ready||!c.origin||c.bps===null||c[op]===null)throw new Failure(503,"Operation unavailable");
  if(op==="twins"&&!(await engine("/api/health")).ok)throw new Failure(503,"Native engine unavailable");
  const sql=await getSql();
  await sql.query("insert into eigenomy_orders(id,user_id,operation,argument,amount_minor,creator_bps) values($1,$2,$3,$4,$5,$6) on conflict(id) do nothing",[id,userId,op,n,c[op],c.bps]);
  const o=await orderFor(id,userId);
  if(o.operation!==op||o.argument!==n)throw new Failure(409,"Order already denotes another operation");
  if(o.stripe_session_id){
    const s=await sessionFor(o);return json({order:id,state:s.status,url:s.status==="open"?s.url:null});
  }
  const s=await stripe<Session>("checkout/sessions",{
    mode:"payment","payment_method_types[0]":"card","payment_intent_data[capture_method]":"manual",
    "payment_intent_data[metadata][order_id]":id,
    "line_items[0][price_data][currency]":o.currency,
    "line_items[0][price_data][unit_amount]":String(o.amount_minor),
    "line_items[0][price_data][product_data][name]":op==="survey"?"Fifth Intersection rail export":"GeoPrime research pair",
    "line_items[0][quantity]":"1",client_reference_id:id,
    success_url:c.origin+"/?eigenomy_order="+id,cancel_url:c.origin+"/"
  },"eigenomy-checkout-"+id);
  if(!s.id||!s.url)throw new Failure(502,"Checkout creation incomplete");
  await sql.query("update eigenomy_orders set stripe_session_id=$1 where id=$2 and user_id=$3 and (stripe_session_id is null or stripe_session_id=$1)",[s.id,id,userId]);
  return json({order:id,state:"open",url:s.url});
}
function railExport(limit:number){
  const d=survey(limit);
  return {kind:"rail-survey",limit,primes:d.primes,twins:d.twins,rail_count:d.railCount,
    channel_count:d.channelCount,intersections:d.intersections,anchor:[3,5,7],comma:[531441,524288]};
}
function pairFrom(preview:string,bits:number){
  function read(k:string):bigint{
    const hits=[...preview.matchAll(new RegExp("^"+k+" = ([0-9]+)\\s*$","gm"))];
    if(hits.length!==1)throw new Failure(422,"Engine output is incomplete");
    return BigInt(hits[0]![1]!);
  }
  const n=read("n"),p=read("p"),q=read("q"),c=6n*n;
  if(p!==c-1n||q!==c+1n||p.toString(2).length!==bits||q.toString(2).length!==bits)
    throw new Failure(422,"Engine output does not preserve its geometry");
  const a=Number(p%12n),b=Number(q%12n);
  if(!((a===5&&b===7)||(a===11&&b===1)))throw new Failure(422,"Engine output is outside the twin corridors");
  return {kind:"geometric-twin-pair",bits,p:String(p),q:String(q),center:String(c),gap:2,delta2:0,
    rails:[a,b],anchor:[3,5,7],comma:[531441,524288],classification:"deterministic probable primes for research; not secret key material"};
}
async function nativeResult(o:Order):Promise<Record<string,unknown>|null>{
  const r=await engine("/api/run/"+o.id);
  if(r.status===404){
    const start=await engine("/api/run",{orderId:o.id,bits:o.argument});
    if(start.status===429)return null;
    if(!start.ok)throw new Failure(503,"Native engine did not accept the job");
    return null;
  }
  if(!r.ok)throw new Failure(503,"Native engine status unavailable");
  const s=await r.json() as {status:string;preview?:string;metrics?:unknown};
  if(s.status==="running")return null;
  if(s.status!=="complete"||typeof s.preview!=="string"||s.preview.length>65536)
    throw new Failure(422,"Native computation did not complete");
  return {...pairFrom(s.preview,o.argument),metrics:s.metrics};
}
function finished(o:Order){return json({order:o.id,state:"complete",result:o.result,currency:o.currency,captured_minor:o.amount_minor});}
async function resolve(id:string,userId:string){
  let o=await orderFor(id,userId);
  if(o.captured_at&&o.result)return finished(o);
  if(o.cancelled_at)return json({order:id,state:"cancelled",captured_minor:0});
  const s=await sessionFor(o),pi=checkedIntent(s,o);
  if(s.status==="expired"||pi?.status==="canceled")return json({order:id,state:"cancelled",captured_minor:0});
  if(s.status!=="complete"||!pi||!["requires_capture","succeeded"].includes(pi.status))
    return json({order:id,state:"awaiting_authorization",url:s.status==="open"?s.url:null});
  if(pi.status==="requires_capture"&&pi.amount_capturable!==o.amount_minor)throw new Failure(409,"Authorization amount differs");
  if(pi.status==="succeeded"&&pi.amount_received!==o.amount_minor)throw new Failure(409,"Captured amount differs");
  const sql=await getSql();
  if(!o.result){
    let result:Record<string,unknown>|null;
    try{result=o.operation==="survey"?railExport(o.argument):await nativeResult(o);}
    catch(err){
      if(err instanceof Failure&&err.status===422&&pi.status==="requires_capture"){
        await stripe<Intent>("payment_intents/"+encodeURIComponent(pi.id)+"/cancel",{},"eigenomy-cancel-"+id);
        await sql.query("update eigenomy_orders set cancelled_at=now() where id=$1 and user_id=$2 and captured_at is null",[id,userId]);
        return json({order:id,state:"cancelled",captured_minor:0,reason:err.message});
      }
      throw err;
    }
    if(!result)return json({order:id,state:"computing",captured_minor:0},202);
    await sql.query("update eigenomy_orders set result=$1::jsonb where id=$2 and user_id=$3 and result is null and cancelled_at is null",[JSON.stringify(result),id,userId]);
    o=await orderFor(id,userId);
  }
  if(!o.result||o.cancelled_at)throw new Failure(409,"Order has no deliverable");
  const paid=pi.status==="succeeded"?pi:await stripe<Intent>("payment_intents/"+encodeURIComponent(pi.id)+"/capture",{},"eigenomy-capture-"+id);
  if(paid.status!=="succeeded"||paid.amount_received!==o.amount_minor)throw new Failure(502,"Capture is not complete");
  await sql.query("update eigenomy_orders set stripe_intent_id=$1,captured_at=now() where id=$2 and user_id=$3 and captured_at is null and cancelled_at is null",[paid.id,id,userId]);
  o=await orderFor(id,userId);
  if(!o.captured_at)throw new Failure(409,"Capture receipt could not be recorded");
  return finished(o);
}
export async function post(request:Request){
  try{
    assertSameSiteRequest();
    if(dbSource!=="neon")throw new Failure(503,"Durable commerce database unavailable");
    const user=await getSessionUser();if(!user)throw new Failure(401,"Sign in to use the paid API");
    if(!request.headers.get("content-type")?.startsWith("application/json"))throw new Failure(415,"JSON required");
    if(Number(request.headers.get("content-length")||0)>4096)throw new Failure(413,"Input too large");
    const body=await request.text();if(body.length>4096)throw new Failure(413,"Input too large");
    let input:Record<string,unknown>;try{input=JSON.parse(body);}catch{throw new Failure(400,"Invalid JSON");}
    if(!input||Array.isArray(input)||typeof input!=="object"||typeof input.order!=="string"||!uuid.test(input.order))
      throw new Failure(400,"A UUID order is required");
    if(input.action==="checkout")return await checkout(input.order,user.id,input);
    if(input.action==="resolve")return await resolve(input.order,user.id);
    throw new Failure(400,"Unknown action");
  }catch(err){
    if(err instanceof Failure)return json({error:err.message},err.status);
    if(err instanceof Error&&"status" in err&&err.status===403)return json({error:"Forbidden"},403);
    console.error("Eigenomy operation unavailable",err instanceof Error?err.name:"error");
    return json({error:"Operation unavailable; existing order remains recoverable"},503);
  }
}
