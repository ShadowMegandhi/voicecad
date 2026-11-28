// Selecting is a round trip: the click is sent to the backend and the new selection comes back a moment later.
// A key pressed in that gap (click an object, press Delete straight away) would otherwise act on the OLD
// selection — usually "nothing selected", so the key appeared to do nothing. This tracker lets a shortcut wait
// for the selection that is still on its way and use the state that request returns.

export function selectionTracker<R extends { state?: S }, S>() {
  let inFlight = 0;
  let last: Promise<R> | null = null;
  return {
    /** Register a selection request that has just been sent. */
    track(request: Promise<R>): Promise<R> {
      inFlight++;
      last = request;
      const done = () => { inFlight--; };
      request.then(done, done);
      return request;
    },
    /**
     * Resolves once no selection request is outstanding. Gives the state returned by the latest one, or null
     * when nothing was outstanding (the caller's own state is already current).
     */
    async settled(): Promise<S | null> {
      let fresh: S | null = null;
      while (inFlight > 0 && last) {
        const waited = last;
        const result = await waited.catch(() => null);
        fresh = result?.state ?? null;
        if (waited === last) break;
      }
      return fresh;
    },
  };
}
