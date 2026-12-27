import type { GameCommand } from '@/types/scene';
import { classicStep } from './classicController';
import type { World } from '@/sim/model';

self.onmessage=({data}:MessageEvent<{world:World;command:GameCommand;revision:number}>)=>{
  try {
    self.postMessage({next:classicStep(data.world,data.command,data.revision)});
  } catch(e) {
    self.postMessage({error:(e as Error).message});
  }
};
