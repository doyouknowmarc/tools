// eSpeak NG (phonemizer) reads its bundled dictionary with `for await (… of stream)`.
// Safari before 26 (iOS 18 and older) cannot iterate a ReadableStream that way, the
// error is swallowed inside the library and loading hangs forever. This adds the
// missing iterator. It must be imported before 'phonemizer'.
if (typeof ReadableStream !== 'undefined' && !ReadableStream.prototype[Symbol.asyncIterator]) {
  const values = async function* values() {
    const reader = this.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      reader.releaseLock();
    }
  };
  Object.defineProperty(ReadableStream.prototype, Symbol.asyncIterator, {
    value: values,
    configurable: true,
    writable: true,
  });
  if (!ReadableStream.prototype.values) {
    Object.defineProperty(ReadableStream.prototype, 'values', { value: values, configurable: true, writable: true });
  }
}
