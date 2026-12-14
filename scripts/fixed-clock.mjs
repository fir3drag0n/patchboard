// Loaded before the server with --import, for checks that must not depend
// on when they run: the clock stands at FIXED_CLOCK. The demo builds its
// forecast, its clocks, its downloads' progress and its "2 hours ago" from
// the time, so a check run at another hour, or one that has been running
// twenty minutes, would otherwise draw a different board. Timers still run.

const at = Date.parse(process.env.FIXED_CLOCK ?? '');
if (Number.isFinite(at)) {
  const Real = Date;
  class Fixed extends Real {
    constructor(...args) {
      if (args.length) super(...args);
      else super(at);
    }
    static now() {
      return at;
    }
  }
  globalThis.Date = Fixed;
}
