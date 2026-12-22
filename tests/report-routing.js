const assert = require("node:assert/strict");
require("../core/usage").credentials = async () => ({token:"test"});
const report = require("../core/progress");
const model = require("../core/models").available()[0].id;
async function check(answer,active,expected){
  const calls=[];
  global.fetch = async (url,options)=>{
    assert.ok(url.endsWith("/chat/completions"));
    calls.push(JSON.parse(options.body).model);
    return {ok:true,json:async()=>({choices:[{message:{content:answer}}]})};
  };
  const result=await report({model,context:{phase:"waiting"},stillActive:()=>active});
  assert.deepEqual(calls,active?[model]:[]);
  assert.equal(result,expected);
}
(async()=>{
  await check("SKIP",true,undefined);
  await check("در حال بررسی هستم.",true,"در حال بررسی هستم.");
  await check("Update",false,undefined);
  await check("<think>private</think>",true,undefined);
})().catch(error=>{console.error(error);process.exitCode=1});
