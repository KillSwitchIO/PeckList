/**
 * Keeps a pointer's moves coming to `element` for the rest of a drag. A browser refuses a pointer
 * that is not down any more (a finger lifted in the same moment, or an event a script made) with a
 * NotFoundError: the drag then goes on without the capture rather than stopping half begun.
 */
export function capturePointer(element: Element, pointerId: number): void {
  try {
    element.setPointerCapture?.(pointerId);
  } catch {
    // Not captured: moves still reach the element while the pointer is over it.
  }
}
