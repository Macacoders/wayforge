/**
 * Subscribe to the plugin event stream until the returned cleanup aborts it.
 * Aborted/stream errors are expected on unload and swallowed.
 */
export function subscribeEvents(ctx, onEvent) {
  const controller = new AbortController();
  void (async () => {
    try {
      for await (const event of ctx.event.subscribe({
        signal: controller.signal,
      })) {
        onEvent(event);
      }
    } catch {
      // Aborted or stream errors are expected on unload.
    }
  })();
  return () => controller.abort();
}
