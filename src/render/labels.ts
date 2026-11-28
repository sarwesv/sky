/**
 * HTML label overlay with greedy collision avoidance. Labels are pooled DOM nodes
 * positioned with transforms. Higher priority wins when labels would overlap.
 */
export interface LabelRequest {
  text: string;
  x: number;
  y: number;
  priority: number;
  cls: string;
  /** Offset from the anchor in px (labels sit beside their object, not on it). */
  ox?: number;
  oy?: number;
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export class LabelLayer {
  private pool: HTMLDivElement[] = [];
  private requests: LabelRequest[] = [];
  private widthCache = new Map<string, number>();

  constructor(private root: HTMLElement) {}

  begin() {
    this.requests.length = 0;
  }

  add(r: LabelRequest) {
    this.requests.push(r);
  }

  private width(text: string, cls: string): number {
    const key = cls + '|' + text;
    let w = this.widthCache.get(key);
    if (w == null) {
      // Approximation, avoids layout thrash. Constellations are uppercase, tracked out.
      const per = cls.includes('con') ? 7.4 : cls.includes('cardinal') ? 10 : 6.6;
      w = text.length * per + 6;
      this.widthCache.set(key, w);
    }
    return w;
  }

  end(viewW: number, viewH: number, maxLabels = 70) {
    this.requests.sort((a, b) => b.priority - a.priority);
    const placed: Rect[] = [];
    let used = 0;
    for (const r of this.requests) {
      if (used >= maxLabels) break;
      const w = this.width(r.text, r.cls);
      const h = 15;
      const x0 = r.x + (r.ox ?? 0);
      const y0 = r.y + (r.oy ?? 0) - h / 2;
      const rect = { x0: x0 - 2, y0: y0 - 1, x1: x0 + w + 2, y1: y0 + h + 1 };
      if (rect.x0 < 0 || rect.x1 > viewW || rect.y0 < 0 || rect.y1 > viewH) continue;
      if (placed.some((p) => rect.x0 < p.x1 && rect.x1 > p.x0 && rect.y0 < p.y1 && rect.y1 > p.y0)) continue;
      placed.push(rect);
      const el = this.node(used++);
      if (el.textContent !== r.text) el.textContent = r.text;
      if (el.className !== r.cls) el.className = r.cls;
      el.style.transform = `translate(${x0.toFixed(1)}px, ${y0.toFixed(1)}px)`;
      el.style.display = '';
    }
    for (let i = used; i < this.pool.length; i++) this.pool[i].style.display = 'none';
  }

  private node(i: number): HTMLDivElement {
    let el = this.pool[i];
    if (!el) {
      el = document.createElement('div');
      this.root.appendChild(el);
      this.pool[i] = el;
    }
    return el;
  }
}
