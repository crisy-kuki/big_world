import { z } from 'zod';
import { fromOutline, moduleNames, verbNames } from '@/sim/author';
import { parseBook, key } from '@/sim/rules';
import { checkText } from '@/sim/limits';
import type { RuleBook } from '@/sim/model';
import type { AiConfig } from '@/types/ai';
import { isAiReady } from './aiConfigStore';
import { chatCompletionJson } from './openaiClient';

export interface BookChange {field:string;before:unknown;after:unknown}
export interface DraftResult {
  book: RuleBook; previous: RuleBook; unsupported: string[]; changes: BookChange[]; offline?:boolean;
}

export function ensureActive(signal?:AbortSignal) {
  if(signal?.aborted)throw new Error('AI 请求已取消。');
}
export function failureMessage(error:unknown) {
  if(error instanceof SyntaxError)return '返回内容不是有效的 JSON。';
  if(error instanceof z.ZodError)return '返回字段不符合规则。';
  return error instanceof Error?error.message:'请求失败。';
}
const responseSchema=z.object({changes:z.record(key,z.unknown()),unsupported:z.array(z.string())}).strict();
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
function result(base:RuleBook,candidate:unknown,unsupported:string[],offline=false):DraftResult {
  const book=parseBook(candidate);
  const previous=parseBook(base);
  const keys=Object.keys({...previous,...book}) as (keyof RuleBook)[];
  const changes:BookChange[]=keys.filter(k=>!same(book[k],previous[k]))
    .map(k=>({field:k,before:previous[k],after:book[k]}));
  return {book,previous,unsupported,changes,...(offline?{offline:true}:{})};
}

interface Part {base:Record<string,unknown>;fragment?:{field:string;start:number;count:number;kind:'list'|'text'|'map'}}
const PAGE_SIZE=9000;
/** Split arrays at element boundaries, description at code-point boundaries. No truncated substitutes. */
export function draftPages(book: RuleBook) {
  const pages:Part[]=[];
  let base:Record<string,unknown>={};
  function flush(){if(Object.keys(base).length){pages.push({base});base={};}}
  const filtered={...book,actors:book.actors.map(a=>({...a,secret:''}))};
  for(const [field,value] of Object.entries(filtered)){
    if(value===undefined||field==='refs')continue;
    if(JSON.stringify({...base,[field]:value}).length<=PAGE_SIZE){base[field]=value;continue;}
    flush();
    if(JSON.stringify(value).length<=PAGE_SIZE){base[field]=value;continue;}
    const kind=typeof value==='string'?'text':Array.isArray(value)?'list':'map';
    const entries:unknown[]=typeof value==='string'?Array.from(value):Array.isArray(value)?value:Object.entries(value);
    let chunk:unknown[]=[],size=0,start=0;
    function finish(){
      if(!chunk.length)return;
      const fragment=kind==='text'?chunk.join(''):kind==='list'?chunk:Object.fromEntries(chunk as [string,unknown][]);
      pages.push({base:{[field]:fragment},fragment:{field,start,count:chunk.length,kind}});
      start+=chunk.length;chunk=[];size=0;
    }
    for(const row of entries){
      const bytes=kind==='text'?String(row).length:JSON.stringify(row).length+1;
      if(size+bytes>PAGE_SIZE)finish();
      size+=bytes;chunk.push(row);
    }
    finish();
  }
  flush();
  return pages;
}

// For a focused edit, skip unrelated chunks of the same list. General or bulk requests
// still visit every page. Do not send private state to identify the matching fragment.
function relevantPages(pages:Part[],request:string) {
  if(/所有|每个|全部|全体|整体|统一|批量|依次|每位|逐个|各地|均需/.test(request))return pages;
  const named=new Map<string,Set<Part>>();
  for(const page of pages){
    const f=page.fragment;
    if(f?.kind!=='list')continue;
    const list=page.base[f.field] as {name?:string}[];
    if(!list.some(row=>row?.name&&row.name.length>1&&request.includes(row.name)&&
      !(/\d$/.test(row.name)&&/\d/.test(request.charAt(request.indexOf(row.name)+row.name.length)))))continue;
    if(!named.has(f.field))named.set(f.field,new Set());
    named.get(f.field)!.add(page);
  }
  return pages.filter(p=>!p.fragment||!named.has(p.fragment.field)||named.get(p.fragment.field)!.has(p));
}
function localDraft(base:RuleBook,text:string,reason:string):DraftResult {
  const warnings=[reason+' 已改用离线规则。'];
  try{
    const json=text.trim().startsWith('{');
    if(json)return result(base,{...base,...JSON.parse(text)},warnings,true);
    const b=fromOutline(text);
    if(text.split(/[\n;；]+/).every(row=>!row.trim()||/^\s*(?:名称|描述)\s*[:：]/.test(row))){
      return result(base,{...base,...(/名称\s*[:：]/.test(text)?{title:b.title}:{}),
        ...(/描述\s*[:：]/.test(text)?{description:b.description}:{})},warnings,true);
    }
    // The offline outline is a whole book, never merge a partial replacement into an existing world silently.
    warnings.push('离线分项格式生成了独立草案，请核对差异后再决定是否替换。');
    return result(base,b,warnings,true);
  }catch(error){
    return result(base,base,[...warnings,'无法解释完整要求，保留原规则。'+failureMessage(error)],true);
  }
}

/** Keep secrets local. A model can edit the visible parts of an existing identity, not assign private fields. */
function restoreActors(base:RuleBook,candidate:Record<string,unknown>){
  const secrets=new Map(base.actors.map(a=>[a.name,a.secret]));
  if(Array.isArray(candidate.actors))candidate.actors=candidate.actors.map(a=>{
    if(!a||typeof a!=='object')throw new Error('个体配置无效。');
    if(a.secret&&a.secret!==secrets.get(a.name))throw new Error('共创不能写入私密字段。');
    return {...a,secret:secrets.get(a.name)??''};
  });
}
const structure='species:[{name,abilities,lifespan?,maturity?,habitats?}],roles:[{name,skill?,level,output?,bonus}],recipes:[{name,inputs,outputs,skill?,role?,knowledge?,terrain?,hours}],abilities:[{name,cost,effects,skill?,hours,minimumTech}],laws:[{verb,site?,institution?,exceptRole?,reason}],groups:[{name,site,members,purpose}],tensions:[{title,site,sides,days,resource?}],roads:[{from,to,hours}],mechanisms:[{name,enabled:false,trigger,aliases?,when?,cost?,check?,effects,cooldown?}]';

export async function coauthor(config:AiConfig,base:RuleBook,text:string,signal?:AbortSignal):Promise<DraftResult>{
  checkText(text);ensureActive(signal);
  if(!text.trim())throw new Error('请先说明要修改的设定。');
  if(!isAiReady(config)||config.involvementMode==='offline')return localDraft(base,text,'AI 未启用。');
  try{
    const pages=relevantPages(draftPages(base),text);
    const unsupported=new Set<string>();
    const candidate:Record<string,unknown>={...base};
    const split=new Set(pages.flatMap(p=>p.fragment?[p.fragment.field]:[]));
    const replacements:{fragment:NonNullable<Part['fragment']>;value:unknown}[]=[];
    const changed=new Map<string,unknown>();
    for(const [index,page] of pages.entries()){
      ensureActive(signal);
      const reply=await chatCompletionJson(config,[
        {role:'system',content:'按完整要求修改规则书，返回 JSON {changes:仅发生变化的顶层字段对象,unsupported:无法落实的要求字符串数组}。本次只修改提供的片段，变化数组仅替换本片内容，未出现的字段保持原值。禁止写入版本、稳定引用、秘密或运行时状态。机制只可声明，不执行代码。不得假定物种、寿命、货币或制度。不能实现的内容注明原因。结构 '+structure+'。模块 '+JSON.stringify(moduleNames)+'。动词 '+JSON.stringify(verbNames)},
        {role:'user',content:JSON.stringify({...page,page:index+1,pages:pages.length,request:text})},
      ],{maxTokens:3500,signal});
      ensureActive(signal);
      const result=responseSchema.parse(JSON.parse(reply));
      for(const note of result.unsupported)unsupported.add(note);
      for(const [field,value] of Object.entries(result.changes)){
        if(field==='version'||field==='refs')throw new Error('AI 不能修改版本或稳定引用。');
        if(same(value,page.base[field]))continue;
        if(split.has(field)){
          if(page.fragment?.field!==field)throw new Error('不能从其他分片覆盖「'+field+'」。');
          replacements.push({fragment:page.fragment,value});
        }else{
          if(changed.has(field)&&!same(changed.get(field),value))throw new Error('不同分片对「'+field+'」的修改冲突。');
          candidate[field]=value;changed.set(field,value);
        }
      }
    }
    for(const {fragment:{field,start,count,kind},value} of replacements.reverse()){
      const original=candidate[field];
      if(kind==='list' && Array.isArray(original)&&Array.isArray(value)){
        candidate[field]=original.slice(0,start).concat(value,original.slice(start+count));
      } else if(kind==='text'&&typeof original==='string'&&typeof value==='string'){
        const chars=Array.from(original);
        candidate[field]=chars.slice(0,start).join('')+value+chars.slice(start+count).join('');
      } else if(kind==='map'&&original&&typeof original==='object'&&value&&typeof value==='object'&&!Array.isArray(value)){
        const entries=Object.entries(original);
        candidate[field]=Object.fromEntries(entries.slice(0,start).concat(Object.entries(value),entries.slice(start+count)));
      } else throw new Error('无法合并分片「'+field+'」。');
    }
    restoreActors(base,candidate);
    return result(base,candidate,[...unsupported]);
  }catch(error){
    ensureActive(signal);
    return localDraft(base,text,'AI 共创草案未通过，'+failureMessage(error));
  }
}
