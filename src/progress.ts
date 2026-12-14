/** A single-line progress bar on stderr (plain milestones when not a terminal). */
export class ProgressBar {
  private last = 0;
  private lastPct = -1;
  private readonly tty: boolean;

  constructor(private readonly total: number, private readonly pages: number, private readonly stream = process.stderr) {
    this.tty = Boolean(stream.isTTY);
  }

  update(done: number, page: number): void {
    const pct = this.total ? Math.floor((done / this.total) * 100) : 100;
    if (this.tty) {
      const now = Date.now();
      if (now - this.last < 60 && done < this.total) return;
      this.last = now;
      const width = 28;
      const filled = Math.round((pct / 100) * width);
      const bar = "\u2588".repeat(filled) + "\u2591".repeat(width - filled);
      this.stream.write(`\r  ${bar} ${String(pct).padStart(3)}%  page ${page}/${this.pages}  ${done}/${this.total} marks`);
    } else {
      const milestone = pct - (pct % 25);
      if (milestone > this.lastPct) {
        this.lastPct = milestone;
        this.stream.write(`  ${milestone}% (page ${page}/${this.pages})\n`);
      }
    }
  }

  /** Erase the bar so following messages start on a clean line. */
  clear(): void {
    if (this.tty) this.stream.write("\r\x1b[2K");
  }

  finish(): void {
    if (this.tty) this.stream.write("\n");
  }
}
