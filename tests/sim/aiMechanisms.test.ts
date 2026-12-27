import {afterEach,expect,it,vi} from 'vitest';
import {book,fixture} from './fixture';
import {aiContext,coauthor,readSuggestion,suggest} from '@/ai/simulation';
import type {AiConfig} from '@/types/ai';

const config:AiConfig={enabled:true,preset:'custom',baseUrl:'http://localhost:1234/v1',apiKey:'',model:'synthetic',
  useProxy:false,streamEnabled:false,autoSceneNarration:false,disableThinking:false,idleTimeoutMs:3000,temperature:0};
const requests:Record<string,unknown>[]=[];
function fake(answer:unknown) {
  requests.length=0;
  vi.stubGlobal('fetch',vi.fn(async (_url,opts)=>{
    const req=JSON.parse(opts.body);requests.push(JSON.parse(req.messages.at(-1).content));
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}]}),{status:200});
  }));
}
afterEach(()=>vi.unstubAllGlobals());
it('模型少返回明确指定的后续步骤时保留玩家的整套行动',async()=>{
  const commands=Array(17).fill('调查');
  fake({commands:['调查']});
  const suggestion=await suggest(config,fixture(),commands.join('，'));
  expect(suggestion.offline).toBe(true);
  expect(suggestion.commands).toEqual(commands);
});
it('对多片个体名单的局部修改不抹掉其他个体或原有私密字段',async()=>{
  const b=book();
  let actorPages=0;
  for(let i=0;i<120;i++)b.actors.push({...structuredClone(b.actors[0]),name:'变量'+i,secret:'保留'+i});
  vi.stubGlobal('fetch',vi.fn(async (_url,opts)=>{
    const req=JSON.parse(opts.body);const page=JSON.parse(req.messages.at(-1).content).base;
    if(page.actors)actorPages++;
    const edits=page.actors?.some((a:{name:string})=>a.name==='变量117')
      ? {actors:page.actors.map((a:{name:string})=>a.name==='变量117'?{...a,desire:'更新'}:a)}:{};
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({changes:edits,unsupported:[]})}}]}),{status:200});
  }));
  const next=await coauthor(config,b,'改变变量117的目标');
  expect(actorPages).toBe(1);
  expect(next.book.actors).toHaveLength(b.actors.length);
  expect(next.book.actors.at(-3)).toMatchObject({name:'变量117',desire:'更新',secret:'保留117'});
  expect(next.book.actors.at(-1)).toEqual(b.actors.at(-1));
});
it('候选命令按规则校验，不执行写入，并保留完整步骤与长输入',async()=>{
  const w=fixture();const before=structuredClone(w);
  const commands=Array(18).fill('调查');
  fake({commands});
  const long='查'.repeat(2200)+'结束信号';
  expect((await suggest(config,w,long)).commands).toEqual(commands);
  expect(requests[0].intent).toBe(long);
  expect(w).toEqual(before);
  w.rules.laws.push({verb:'inspect',reason:'封闭'});
  expect(()=>readSuggestion(w,{commands:['调查']})).toThrow(/封闭/);
  expect(()=>readSuggestion(w,{commands:['前往 乙','交流 弦']})).toThrow();
});
it('提取相关且已知的记忆，远方秘密和非授权私密内容不入提示词',()=>{
  const w=fixture(); const a=w.agents.初;
  a.memories=['弦曾与我一起研究网','私下得知的秘密 · 远方密文',...Array(50).fill('闲谈')];
  w.agents.末.secret='远方密文';
  const printed=JSON.stringify(aiContext(w,'想去问弦'));
  expect(printed).toContain('一起研究网');expect(printed).not.toContain('远方密文');
});
it('分片共创不丢失尾部、秘密、未变更段落或完整请求，变更必须单独应用',async()=>{
  const b=book();b.description='原有内容'.repeat(8000)+'末尾';b.actors[0].secret='仅本地可见';
  const request='请保留其余部分。'.repeat(250)+'修改标题';
  fake({changes:{title:'变更世界'},unsupported:[]});
  const result=await coauthor(config,b,request);
  expect(requests.length).toBeGreaterThan(1);
  expect(requests.every(x=>x.request===request)).toBe(true);
  expect(JSON.stringify(requests)).toContain('末尾');expect(JSON.stringify(requests)).not.toContain('仅本地可见');
  expect(result.book.title).toBe('变更世界');
  expect(result.book.description).toBe(b.description);
  expect(result.previous).toEqual(b);expect(b.title).toBe('测试样本');
  expect(result.changes.map(c=>c.field)).toEqual(['title']);
});
it('取消时不发送请求或应用离线改动，未启用时直接使用离线规则',async()=>{
  fake({commands:['调查']});
  const ac=new AbortController();ac.abort();
  await expect(suggest(config,fixture(),'调查',ac.signal)).rejects.toThrow(/取消/);
  await expect(coauthor(config,book(),'名称：改名',ac.signal)).rejects.toThrow(/取消/);
  const local={...config,enabled:false};
  expect(await suggest(local,fixture(),'调查，然后等待 2 天')).toMatchObject({offline:true,commands:['调查','等待 2 天']});
  expect((await coauthor(local,book(),'名称：改名')).book.title).toBe('改名');
  expect(requests).toHaveLength(0);
});
it('模型越权、超时或错误返回不能写入世界，明确提示离线回退和未支持字段',async()=>{
  fake({commands:['获得 999 点'],assets:{点:999}});
  expect(await suggest(config,fixture(),'调查')).toMatchObject({offline:true,commands:['调查']});
  fake({changes:{rogue:1},unsupported:[]});
  const b=book();const rejected=await coauthor(config,b,'超出现有世界能力');
  expect(rejected.book).toEqual(b);expect(rejected.unsupported.length).toBeGreaterThan(0);
  vi.stubGlobal('fetch',vi.fn((_url,opts)=>new Promise((_resolve,reject)=>{
    opts.signal.addEventListener('abort',()=>reject(new Error('timeout')));
  })));
  const fallback=await suggest({...config,idleTimeoutMs:10},fixture(),'调查');
  expect(fallback.offline).toBe(true);expect(fallback.narration).toContain('超时');
});
