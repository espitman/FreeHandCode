const assert = require("node:assert/strict");
const {quotaChange, quotaLabel} = require("../ui/task-usage");
const sample = (at, percent) => ({
  at, usage: {rolling: {percent, resetsAt: new Date(5000).toISOString()}},
});
const first = sample(1000, 7);
const delta = end => quotaLabel(quotaChange(first, end).rolling);
assert.equal(delta(sample(2000, 10)), "≈3%");
assert.equal(delta(sample(2000, 7)), "<1%");
assert.equal(delta(sample(2000, 5)), "—");
assert.equal(delta(sample(6000, 10)), "—");
assert.equal(delta(null), "—");
assert.equal(delta({...sample(2000, 9), account:{email:"other"}}), "—");
const {planUsage} = require("../ui/task-usage");
const small = planUsage([{source:"go-plus",listCost:0.00003,limit:200}]);
assert.equal(quotaLabel(small.rolling,true), "≈0.000075%");
const total = planUsage([0.002,0.0026].map(listCost=>({source:"go",listCost,limit:10})));
assert.equal(quotaLabel(total.rolling,true), "≈0.23%");
assert.equal(quotaLabel(planUsage([{source:"free"}]).rolling,true),"0%");
assert.equal(planUsage([{source:"go"}]),null);
assert.equal(planUsage([]),null);
assert.equal(quotaLabel(total.weekly, true), "≈0.092%");

const regression = planUsage([{source:"go-plus",listCost:0.67598792,limit:60}]);
assert.equal(quotaLabel(regression.rolling,true),"≈5.63%");
assert.equal(quotaLabel(regression.weekly,true),"≈2.25%");
assert.equal(planUsage([{source:"go-plus",listCost:1}]),null);
