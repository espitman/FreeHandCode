const assert = require("node:assert/strict");
require("../core/usage").credentials = async () => ({token:"test"});
const report = require("../core/progress");
const model = require("../core/models").available()[0].id;

async function check(context, progress, blocker, active, expected) {
  const calls = [];
  global.fetch = async url => {
    if (url.endsWith("/systemone")) {
      calls.push("decision");
      if (progress === null) throw Error("offline");
      return {ok:true,json:async()=>({answers:{progress:{noul:progress},blocker:{noul:blocker}}})};
    }
    calls.push("summary");
    return {ok:true,json:async()=>({choices:[{message:{content:"Update"}}]})};
  };
  const result = await report({model, context, stillActive:()=>active});
  assert.deepEqual(calls, expected);
  assert.equal(result, expected.includes("summary") ? "Update" : undefined);
}

(async () => {
  await check({newActivity:0}, 1, 1, true, []);
  await check({newActivity:1}, .1, .2, true, ["decision"]);
  await check({newActivity:1}, .8, .2, true, ["decision","summary"]);
  await check({newProblem:true}, .1, .9, true, ["decision","summary"]);
  await check({newActivity:1}, null, 0, true, ["decision"]);
  await check({newActivity:1}, 1, 1, false, ["decision"]);
})().catch(error => {console.error(error);process.exitCode=1;});
