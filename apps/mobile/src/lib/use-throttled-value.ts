import { useEffect, useRef, useState } from "react";

// A streamed reply changes many times a second, and each change re-parses
// its Markdown. This paces a value to a few updates a second; the trailing
// update always lands, so nothing is lost when the stream goes quiet. The
// web chat's hook of the same name (agent-thread.tsx) does the same.
export function useThrottledValue<T>(value: T, intervalMs = 250): T {
  const [throttled, setThrottled] = useState(value);
  const lastAt = useRef(0);
  useEffect(() => {
    const due = lastAt.current + intervalMs - Date.now();
    const land = () => {
      lastAt.current = Date.now();
      setThrottled(value);
    };
    const timer = setTimeout(land, Math.max(0, due));
    return () => clearTimeout(timer);
  }, [value, intervalMs]);
  return throttled;
}
