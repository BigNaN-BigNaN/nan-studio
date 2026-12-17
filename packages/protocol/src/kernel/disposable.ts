export type Unsubscribe = () => void;

export class DisposableStore {
  private readonly disposers: Unsubscribe[] = [];
  private disposed = false;

  add(fn: Unsubscribe): Unsubscribe {
    if (this.disposed) {
      fn();
      return () => {};
    }
    this.disposers.push(fn);
    return () => {
      const idx = this.disposers.indexOf(fn);
      if (idx >= 0) this.disposers.splice(idx, 1);
      fn();
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    while (this.disposers.length > 0) {
      const fn = this.disposers.pop();
      fn?.();
    }
  }
}
