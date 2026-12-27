import type { World } from '@/sim/model';
import { parseActions } from '@/sim/actions';
import { runBatch, type PlanRequest, type WorkerRequest } from '@/sim/queue';
import type { Budget } from '@/sim/limits';

self.onmessage = async ({data}:MessageEvent<{world:World; request:WorkerRequest; budget:Budget}>)=>{
  try {
    const {world,request,budget}=data;
    const bridge=world.classic ? await import('./classicController') : null;
    bridge?.assertClassicReady(world);
    const step:PlanRequest=typeof request==='string'?{type:'start',intents:parseActions(world,request)}:
      typeof request==='boolean'?{type:'continue',quiet:!request}:request;
    const next=runBatch(world,step,budget,bridge?.syncClassic);
    if(next.queue?.status!=='running')bridge?.syncClassic(next);
    if(bridge && next.queue?.status==='running'){
      try {bridge.assertClassicReady(next);}
      catch(e){next.queue.status='paused';next.queue.reason=(e as Error).message;}
    }
    self.postMessage({next});
  }catch(e){self.postMessage({error:(e as Error).message});}
};
