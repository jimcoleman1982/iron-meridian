/**
 * Binary min-heap of cell indices over typed arrays, for A* (research/04
 * section 6). Priorities live in caller-owned arrays `f` and `h` indexed by
 * cell; the heap orders by lower f, then lower h, then lower cell index, so
 * the pop order is fixed on every machine. Supports decrease-key through a
 * position table, so a cell is never in the heap twice.
 *
 * No allocation after construction.
 */
export class CellHeap {
  private readonly items: Int32Array;
  /** Heap slot per cell, -1 when the cell is not in the heap. */
  private readonly slot: Int32Array;
  private count = 0;

  constructor(
    cells: number,
    private readonly f: Int32Array,
    private readonly h: Int32Array,
  ) {
    this.items = new Int32Array(cells);
    this.slot = new Int32Array(cells).fill(-1);
  }

  get size(): number {
    return this.count;
  }

  has(cell: number): boolean {
    return this.slot[cell]! >= 0;
  }

  /** Empties the heap (cost proportional to what is left in it). */
  clear(): void {
    for (let i = 0; i < this.count; i++) this.slot[this.items[i]!] = -1;
    this.count = 0;
  }

  /** True when cell a comes out before cell b. */
  private before(a: number, b: number): boolean {
    const fa = this.f[a]!;
    const fb = this.f[b]!;
    if (fa !== fb) return fa < fb;
    const ha = this.h[a]!;
    const hb = this.h[b]!;
    if (ha !== hb) return ha < hb;
    return a < b;
  }

  push(cell: number): void {
    const i = this.count++;
    this.items[i] = cell;
    this.slot[cell] = i;
    this.up(i);
  }

  /** Restores order after the cell's f or h went down. */
  decrease(cell: number): void {
    const i = this.slot[cell]!;
    if (i >= 0) this.up(i);
  }

  /** Removes and returns the first cell; -1 when empty. */
  pop(): number {
    if (this.count === 0) return -1;
    const top = this.items[0]!;
    this.slot[top] = -1;
    const last = this.items[--this.count]!;
    if (this.count > 0) {
      this.items[0] = last;
      this.slot[last] = 0;
      this.down(0);
    }
    return top;
  }

  private up(i: number): void {
    const items = this.items;
    const cell = items[i]!;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const p = items[parent]!;
      if (!this.before(cell, p)) break;
      items[i] = p;
      this.slot[p] = i;
      i = parent;
    }
    items[i] = cell;
    this.slot[cell] = i;
  }

  private down(i: number): void {
    const items = this.items;
    const n = this.count;
    const cell = items[i]!;
    for (;;) {
      const l = 2 * i + 1;
      if (l >= n) break;
      const r = l + 1;
      let child = l;
      if (r < n && this.before(items[r]!, items[l]!)) child = r;
      const c = items[child]!;
      if (!this.before(c, cell)) break;
      items[i] = c;
      this.slot[c] = i;
      i = child;
    }
    items[i] = cell;
    this.slot[cell] = i;
  }
}
