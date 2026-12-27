import {expect,it} from 'vitest';
import {createSSRApp,h} from 'vue';
import {renderToString} from 'vue/server-renderer';
import MechanismEditor from '@/ui/sim/MechanismEditor.vue';
import {book} from './fixture';
import {trialMechanism} from '@/sim/mechanismTrial';

it('在独立副本上验证并预览成本、状态和授予的知识',()=>{
  const b=book();b.actors[1].knowledge.push('链接');
  const m={name:'相接',enabled:false,trigger:'manual' as const,consent:0,target:true,cost:{丝:1},effects:[{kind:'transfer' as const,key:'链接'}]};
  const before=structuredClone(b);
  const r=trialMechanism(b,m,'初','弦');
  expect(r).toContain('链接');expect(r).toContain('丝');
  expect(b).toEqual(before);expect(m.enabled).toBe(false);
  expect(()=>trialMechanism(b,{...m,grants:1},'初','弦')).toThrow(/mechanisms/);
});
it('工坊有校验试运行与确认入口',async()=>{
  const html=await renderToString(createSSRApp({render:()=>h(MechanismEditor,{book:book()})}));
  for(const word of ['机制','试运行','确认应用','授权'])expect(html).toContain(word);
});
