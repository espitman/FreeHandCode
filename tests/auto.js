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
    return Object.fromEntries(Object.keys(questions).map(k=>[k,{noul:({m0:.1,m1:.9,e0:.2,e1:.5,e2:.8})[k]}]));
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
    assert.deepEqual(await pick({},fail),{model:"a",effort:"low",fallback:true});
  }
  await assert.rejects(route(models,{model:"auto"},AbortSignal.abort(),score));
  await assert.rejects(pick({effort:"unsupported"}));
}
test().catch(error=>{console.error(error);process.exitCode=1});
