// Market-data checks: the fixed dataset and the market context derived from it.
//
// New market-data tests go here, not in main.test.mjs, so parallel work does
// not collide in one file. Same conventions as main.test.mjs: import what you
// need from ./harness.mjs, open a `section`, and report through `check`.
// run.mjs awaits contextChecks() once.

import { section } from './harness.mjs';

export async function contextChecks() {
  section('MARKET DATA — fixed dataset and market context');
}
