import { useEffect, useState } from "react";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { SignInButtons } from "@/lib/auth/gates";
import { getBearerToken } from "@/lib/auth/client";

type Operation = "survey" | "twins";
type Offer = { name:Operation; min:number; max:number; amount_minor:number|null; available:boolean };
type Reply = { order?:string; state?:string; url?:string|null; result?:Record<string,unknown>; captured_minor?:number; reason?:string; error?:string };

async function call(body:Record<string,unknown>):Promise<Reply>{
  const token=getBearerToken();
  const response=await fetch("/api/eigenomy",{method:"POST",headers:{
    "Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})
  },body:JSON.stringify(body)});
  const data=await response.json() as Reply;
  if(!response.ok)throw new Error(data.error||"Operation unavailable");
  return data;
}
function dollars(minor:number){return new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(minor/100);}
export function EigenomyPanel(){
  const {user,isPending}=useCurrentUserState();
  const [offers,setOffers]=useState<Offer[]>([]);
  const [op,setOp]=useState<Operation>("twins");
  const [argument,setArgument]=useState(4096);
  const [order,setOrder]=useState<string|null>(null);
  const [reply,setReply]=useState<Reply|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [loaded,setLoaded]=useState(false);
  useEffect(()=>{
    let live=true;
    fetch("/api/eigenomy").then(r=>r.json()).then((data:{operations?:Offer[]})=>{
      if(live)setOffers(data.operations||[]);
    }).catch(()=>{if(live)setError("Commerce service unavailable");}).finally(()=>{if(live)setLoaded(true);});
    const id=new URL(window.location.href).searchParams.get("eigenomy_order");
    if(id)setOrder(id);
    return ()=>{live=false;};
  },[]);
  useEffect(()=>{
    if(!order||!user||user.isDevFallback||isPending)return;
    let live=true;let timer:number|undefined;
    const resolve=async()=>{
      try{
        const r=await call({action:"resolve",order});
        if(!live)return;
        setReply(r);setError("");
        if(r.state==="computing")timer=window.setTimeout(resolve,2000);
      }catch(e){if(live)setError(e instanceof Error?e.message:"Operation unavailable");}
    };
    void resolve();
    return()=>{live=false;if(timer!==undefined)window.clearTimeout(timer);};
  },[order,user?.id,user?.isDevFallback,isPending]);
  const offer=offers.find(x=>x.name===op);
  function choose(next:Operation){setOp(next);setArgument(next==="twins"?4096:1000000);}
  async function buy(){
    if(!offer?.available||!user||user.isDevFallback)return;
    setBusy(true);setError("");
    try{
      const id=crypto.randomUUID();
      const response=await call({action:"checkout",order:id,operation:op,argument});
      if(!response.url)throw new Error("Checkout is unavailable");
      window.location.assign(response.url);
    }catch(e){setError(e instanceof Error?e.message:"Operation unavailable");setBusy(false);}
  }
  function download(){
    if(!reply?.result)return;
    const blob=new Blob([JSON.stringify(reply.result,null,2)],{type:"application/json"});
    const url=URL.createObjectURL(blob);const a=document.createElement("a");
    a.href=url;a.download="fifth-intersection-"+(order||"result")+".json";a.click();
    window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  const valid=Boolean(offer&&Number.isInteger(argument)&&argument>=offer.min&&argument<=offer.max);
  return <section className="mt-8 border border-line bg-panel p-4 sm:p-6" aria-labelledby="eigenomy-title">
    <p className="text-xs tracking-widest text-brass uppercase">Eigenomy · computation on demand</p>
    <h2 id="eigenomy-title" className="mt-2 font-display text-3xl text-paper">Take the instrument beyond the visible clock.</h2>
    <p className="mt-2 max-w-2xl text-sm text-faint">Download a complete rail survey or a native GeoPrime research pair. Payment is authorized before computation and captured only after the result is stored.</p>
    <div className="mt-4 flex flex-wrap gap-2">
      {(["survey","twins"] as const).map(x=><button key={x} type="button" aria-pressed={op===x} onClick={()=>choose(x)} className={op===x?"border border-brass px-3 py-2 text-paper":"border border-line px-3 py-2 text-faint"}>{x==="survey"?"Rail survey":"Geometric twin pair"}</button>)}
    </div>
    <label className="mt-4 block text-sm text-faint">
      {op==="survey"?"Survey horizon":"Bit length"}
      <input className="ml-3 w-32 border border-line bg-ink p-2 text-paper" type="number" min={offer?.min??128} max={offer?.max??1000000} value={argument} onChange={e=>setArgument(Number(e.target.value))}/>
    </label>
    <p className="mt-2 text-sm text-faint">{op==="twins"?"Deterministic probable primes for research, not secret key material.":"Exact integer prime and twin rail catalog, with the shared vertex and comma."}</p>
    {offer?.available&&offer.amount_minor!==null?<p className="mt-3 font-display text-2xl text-brass">{dollars(offer.amount_minor)}</p>:loaded?<p className="mt-3 text-sm text-faint">This computation is not currently available for purchase.</p>:null}
    {offer?.available&&!isPending&&(!user||user.isDevFallback)?<div className="mt-3"><SignInButtons/></div>:null}
    <button type="button" disabled={!offer?.available||!valid||!user||user.isDevFallback||busy} onClick={()=>void buy()} className="mt-4 border border-brass px-4 py-3 text-paper disabled:opacity-40">{busy?"Opening checkout…":"Authorize computation"}</button>
    {order&&<div className="mt-4 border-t border-line pt-4 text-sm text-faint" aria-live="polite">
      <p>Order {order}</p>
      {reply?.state==="computing"&&<p>Native computation is running. Payment has not been captured.</p>}
      {reply?.state==="complete"&&<><p className="mt-2 text-brass">Result available · {dollars(reply.captured_minor||0)} captured</p><button type="button" onClick={download} className="mt-3 border border-brass px-3 py-2 text-paper">Download JSON result</button></>}
      {reply?.state==="cancelled"&&<p className="mt-2">Authorization cancelled. {reply.reason||""}</p>}
      {reply?.state==="awaiting_authorization"&&reply.url&&<a href={reply.url} className="mt-2 block text-brass underline">Complete checkout</a>}
      {reply?.state!=="complete"&&reply?.state!=="cancelled"&&reply?.state!=="computing"&&<button type="button" className="mt-2 underline" onClick={()=>{void call({action:"resolve",order}).then(setReply).catch(e=>setError(e.message));}}>Retrieve order</button>}
    </div>}
    {error&&<p className="mt-3 text-sm text-paper" role="alert">{error}</p>}
    <a className="mt-4 block text-xs text-brass underline" href="/eigenomy-openapi.json">Machine interface (OpenAPI)</a>
  </section>;
}
