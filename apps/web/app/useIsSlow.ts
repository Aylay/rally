import { useEffect, useState } from "react";

/** Tells whether `isPending` has been true for `ms` without a break. */
export default function useIsSlow(isPending: boolean, ms: number) {
  const [isSlow, setIsSlow] = useState(false);
  useEffect(() => {
    if (!isPending) return;
    const timer = setTimeout(() => setIsSlow(true), ms);
    return () => {
      clearTimeout(timer);
      setIsSlow(false);
    };
  }, [isPending, ms]);
  return isPending && isSlow;
}
