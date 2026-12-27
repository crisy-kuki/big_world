import type { RuleBook, Origin } from '@/sim/model';
import { createSimulation } from '@/sim/start';

export function book(): RuleBook {
  const actor = (name:string, site:string):Origin => ({
    name, site, species:'序列', age:4, traits:['好奇'], desire:'扩展', fear:'停滞', boundary:'失信', secret:'记号',
    attributes:{感知:3}, skills:{编织:2}, roles:['编者'], assets:{丝:8,点:40,网:1}, knowledge:['交叠'],
  });
  const sites = ['甲','乙','丙'].map((name,i) => ({
    name, terrain:'层', stock:{丝:12-i*5,点:30,网:5}, supply:{丝:i===0?8:0}, demand:{丝:3},
    condition:70, knowledge:['交叠'], institution:'共享',
  }));
  return {
    version:1, title:'测试样本', description:'独立测试配置', terms:{actor:'节点', site:'区',group:'环',cycle:'轮',medium:'波'},
    calendar:{hoursPerDay:12,daysPerMonth:5,monthsPerYear:4},
    features:['learning','production','exchange','organizations','family','birth','aging','death','innovation','environment','messaging','succession','rebirth','crossing','parallel'],
    species:[{name:'序列',lifespan:50,maturity:2,abilities:['聚合']}], attributes:['感知'],skills:['编织'],
    resources:['丝','点'],items:['网'],currency:'点',
    roles:[{name:'编者',skill:'编织',level:1,output:'网',bonus:1}],
    recipes:[{name:'制网',inputs:{丝:2},outputs:{网:1},skill:'编织',hours:3}],
    abilities:[{name:'聚合',cost:{丝:1},effects:{网:1},hours:2,minimumTech:0}],
    laws:[],technology:['交叠','链接','映射'],institutions:['共享','分立'],
    sites,roads:[{from:'甲',to:'乙',hours:9},{from:'乙',to:'丙',hours:6}],
    actors:[actor('初','甲'),actor('弦','甲'),actor('线','乙'),actor('末','丙')],
    groups:[{name:'左',site:'甲',members:['弦'],purpose:'联结'},{name:'右',site:'乙',members:['线'],purpose:'采集'}],
    tensions:[{title:'交换之争',site:'甲',sides:['弦','线'],resource:'丝',days:6}],
    signal:{hoursPerHop:4,distortion:0.2},
  };
}
export const fixture = () => createSimulation(book(), 'replay');
