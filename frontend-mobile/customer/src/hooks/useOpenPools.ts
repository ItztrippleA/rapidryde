import { useEffect, useState } from "react";
import { api, hasApi } from "../lib/api";
import { pricedPoolsFromOpenRows, type OpenPoolRow, type PricedPool } from "../lib/pool";
import type { Place } from "../lib/places";

/**
 * Open Along cars other riders are already sharing, priced for this route and
 * filtered to the same corridor. Empty when offline — callers fall back to the
 * local demo fleet.
 */
export function useOpenPools(pickup: Place | null, dropoff: Place | null, aloneFare: number) {
  const [pools, setPools] = useState<PricedPool[]>([]);
  const [loaded, setLoaded] = useState(!hasApi());

  useEffect(() => {
    if (!hasApi() || !pickup || !dropoff) {
      setPools([]);
      setLoaded(true);
      return;
    }
    let alive = true;
    const pull = () => {
      void api<OpenPoolRow[]>("/rides/pools/open?city=abuja")
        .then((rows) => {
          if (!alive) return;
          setPools(
            Array.isArray(rows) ? pricedPoolsFromOpenRows(rows, pickup, dropoff, aloneFare) : [],
          );
          setLoaded(true);
        })
        .catch(() => {
          if (alive) setLoaded(true);
        });
    };
    pull();
    const timer = setInterval(pull, 10_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [pickup?.latitude, pickup?.longitude, dropoff?.latitude, dropoff?.longitude, aloneFare]);

  return { pools, loaded };
}
