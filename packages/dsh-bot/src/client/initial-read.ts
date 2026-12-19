// During desktop restore the chat can mount before the Host accepts reads.
// Batch failed cards behind one timer. A successful or detached reader leaves
// the batch immediately. Never enqueue a write or reuse an earlier response.
export class InitialReads {
  private queue = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;

  retry(read: () => void) {
    this.queue.add(read);
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      const batch = [...this.queue];
      this.queue.clear();
      for (const refresh of batch) refresh();
    }, 750);
  }

  cancel(read: () => void) {
    this.queue.delete(read);
    if (!this.queue.size) this.clear();
  }

  clear() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.queue.clear();
  }
}
