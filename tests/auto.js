const assert = require("node:assert/strict");
const {route} = require("../core/auto");
const models = [
  {id:"a",efforts:["low","high"]},
  {id:"b",efforts:["high","max"],vision:true},
  {id:"training",training:true,efforts:["medium"]},
];
async function test(){
  const calls = [];
  const score = async (state,questions) => {
    calls.push({state, keys:Object.keys(questions)});
    return Object.fromEntries(Object.keys(questions).map(k=>[k,{noul:({m0:.1,m1:.9,e0:.5,e1:.2,e2:.8})[k]}]));
  };
  const pick = (opts, predict=score) => route(models,{model:"auto",effort:"auto",...opts},new AbortController().signal,predict);
  assert.deepEqual(await pick({model:"a",effort:"high"}),{model:"a",effort:"high",fallback:false});
  assert.equal(calls.length,0);
  assert.deepEqual(await pick({}),{model:"b",effort:"max",fallback:false});
  assert.deepEqual(calls.at(-1).state.candidates.map(c=>c.id),["a","b"]);
  assert.deepEqual(await pick({model:"a"}),{model:"a",effort:"high",fallback:false});
  assert.deepEqual(calls.at(-1).keys,["e0","e1"]);
  assert.deepEqual(await pick({effort:"high"}),{model:"b",effort:"high",fallback:false});
  assert.deepEqual(calls.at(-1).keys,["m0","m1"]);
  assert.equal((await pick({images:[{}]})).model,"b");
  assert.equal((await pick({effort:"low"})).model,"a");
  for (const fail of [async()=>{throw Error("offline")},async()=>({m0:{noul:2}})]) {
    const result = await pick({},fail);
    assert(result.fallback);
    assert(models.find(m=>m.id===result.model && !m.training).efforts.includes(result.effort));
  }
  const tied = async (state,q) => Object.fromEntries(Object.keys(q).map(k=>[k,{noul:0.5}]));
  const input = {model:"auto",effort:"auto",prompt:"Build a project"};
  const reverse = models.toReversed().map(m=>({...m,efforts:m.efforts.toReversed()}));
  const run = (catalog,predict) => route(catalog,input,new AbortController().signal,predict);
  const tie = await run(models,tied);
  assert(tie.fallback);
  assert.deepEqual(await run(reverse,tied),tie);
  const kinds = [];
  const choose = async (state,q) => {
    if (!state.tied) return tied(state,q);
    kinds.push(state.kind);
    const winner = state.kind === "model" ? "b" : "max";
    if (state.kind === "effort") assert.equal(state.selectedModel,"b");
    return Object.fromEntries(state.tied.map((id,i)=>["t"+i,{noul:id===winner ? .9 : .2}]));
  };
  for (const list of [models,reverse]) {
    assert.deepEqual(await run(list,choose),{model:"b",effort:"max",fallback:false});
  }
  assert.deepEqual(kinds,["model","effort","model","effort"]);
  await assert.rejects(route(models,{model:"auto"},AbortSignal.abort(),score));
  await assert.rejects(pick({effort:"unsupported"}));
}
test().catch(error=>{console.error(error);process.exitCode=1});
