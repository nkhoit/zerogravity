/**
 * Evens out the time steps the world is drawn with.
 * A browser's frame stamps do not always follow the display. Firefox with a 359 Hz and a 239 Hz monitor alternates between
 * 2.8 and 5.6 ms while the screen shows a frame every 4.2 ms, so taking the stamps at their word moves every other frame
 * twice as far. Only the unevenness goes: no time is lost or added, and a frame that really was late counts in full.
 */
export class Pace {
  private mean = 0;
  /** Time that has passed but has not been handed out yet. */
  private owed = 0;

  step(dt: number): number {
    const usual = this.mean;
    this.mean = usual ? usual + (Math.min(dt, usual * 3) - usual) * 0.06 : dt;
    this.owed += dt;
    let out = this.owed;
    if (usual && dt < usual * 1.7 && dt > usual * 0.4) {
      out = usual + (this.owed - usual) * 0.12;
      // When frames are truly irregular there is nothing to even out, so never stray more than half a step from the clock.
      out = Math.max(this.owed - usual / 2, Math.min(this.owed + usual / 2, out));
    }
    out = Math.max(0, out);
    this.owed -= out;
    return out;
  }
}
