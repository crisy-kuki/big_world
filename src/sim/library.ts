import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { World, RuleBook } from './model';
import { loadSnapshot } from './snapshot';
import { parseBook } from './rules';
import { checkFileBytes } from './limits';

interface Parts {prefix:string; count:number}
type Stored=World|Parts;
interface Row {id:string; revision:number; title:string; world:Stored; backup?:Stored}
interface Library extends DBSchema {
  books:{key:string;value:RuleBook};
  previous:{key:string;value:RuleBook};
  runs:{key:string;value:Row};
  parts:{key:string;value:string};
}
export type Edition=Pick<Row,'id'|'revision'|'title'>;
function partKeys(value:Parts){return Array.from({length:value.count},(_,i)=>value.prefix+'/'+i);}
const chunkSize=256*1024;

export function library(name='big_world_rules_v1') {
  let handle:IDBPDatabase<Library>|undefined;
  const ready=openDB<Library>(name,2,{
    upgrade(db,old) {
      if(old<1){db.createObjectStore('books',{keyPath:'title'});db.createObjectStore('runs',{keyPath:'id'});}
      if(old<2){db.createObjectStore('parts');db.createObjectStore('previous',{keyPath:'title'});}
    },
    blocking(){handle?.close();},
  }).then(db=>handle=db);
  function meta({id,revision,title}:Row){return {id,revision,title};}
  async function hydrate(stored:Stored,get:(k:string)=>Promise<string|undefined>) {
    // v1 inline records stay readable until their next successful write.
    if(!('prefix' in stored))return loadSnapshot(stored);
    const chunks=await Promise.all(partKeys(stored).map(get));
    if(chunks.some(s=>s===undefined))throw new Error('时间线分片缺失，请恢复上一步或导入备份。');
    return loadSnapshot(JSON.parse(chunks.join('')));
  }
  async function bookWrite(title:string,next?:RuleBook) {
    const db=await ready;
    const tx=db.transaction(['books','previous'],'readwrite');
    const live=tx.objectStore('books'),previous=tx.objectStore('previous');
    const before=await live.get(title);
    const after=next??await previous.get(title);
    if(!after)throw new Error('这本规则书还没有上一版');
    const validated=parseBook(after);
    await Promise.all([before&&previous.put(before),live.put(validated),tx.done]);
    return validated;
  }
  async function save(world:World|undefined,edition?:Edition,checkpoint=false) {
    const restore=world===undefined;
    const id=edition?.id??crypto.randomUUID();
    const json=restore?'':JSON.stringify(world);
    checkFileBytes(new TextEncoder().encode(json).byteLength);
    const tx=(await ready).transaction(['runs','parts'],'readwrite');
    const runs=tx.objectStore('runs'),parts=tx.objectStore('parts');
    const prev=await runs.get(id);
    if(prev?.revision!==edition?.revision)throw new Error('时间线已在其他窗口变化，请重新读取');
    if(restore&&!prev?.backup)throw new Error('尚无上一步可恢复');
    const revision=Math.max(Date.now(),(prev?.revision??0)+1);
    const active=restore?await hydrate(prev!.backup!,k=>parts.get(k)):world!;
    const ref:Parts={prefix:id+'/'+revision,count:Math.ceil(json.length/chunkSize)};
    const row:Row={id,revision,title:active.rules.title+' · '+active.player+' · '+active.hour+' 时',
      world:restore?prev!.backup!:ref,backup:checkpoint?prev?.backup:prev?.world};
    const garbage=restore?undefined:checkpoint?prev?.world:prev?.backup;
    const writes=partKeys(ref).map((key,i)=>parts.put(json.slice(i*chunkSize,(i+1)*chunkSize),key));
    const remove=garbage && 'prefix' in garbage?partKeys(garbage).map(k=>parts.delete(k)):[];
    await Promise.all([...writes,...remove,runs.put(row),tx.done]);
    return {edition:meta(row),world:active};
  }
  return {
    async books(){return (await (await ready).getAll('books')).map(parseBook);},
    async keep(b:RuleBook){return bookWrite(b.title,b);},
    async restoreBook(title:string){return bookWrite(title);},
    async list(){return (await (await ready).getAll('runs')).sort((a,b)=>b.revision-a.revision).map(meta);},
    async read(id:string) {
      const tx=(await ready).transaction(['runs','parts']);
      const row=await tx.objectStore('runs').get(id);
      if(!row) throw new Error('这条时间线已不存在');
      return {edition:meta(row),world:await hydrate(row.world,k=>tx.objectStore('parts').get(k))};
    },
    restore(edition:Edition){return save(undefined,edition);},
    write(w:World,edition?:Edition,restore=false,checkpoint=false){
      return save(restore?undefined:loadSnapshot(w),edition,checkpoint);
    },
  };
}
