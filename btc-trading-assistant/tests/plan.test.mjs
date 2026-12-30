// Plan and alert checks: the trade plan, its position sizing and its alerts.
//
// New plan / alert tests go here, not in main.test.mjs, so parallel work does
// not collide in one file. Same conventions as main.test.mjs: import what you
// need from ./harness.mjs (and `plan` from ./main.test.mjs), open a `section`,
// and report through `check`. run.mjs awaits planChecks() once.

import { section } from './harness.mjs';

export async function planChecks() {
  section('PLAN / ALERTS — trade plan and alert behaviour');
}
