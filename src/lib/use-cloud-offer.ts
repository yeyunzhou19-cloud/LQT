import { useEffect, useState } from "react";
import type { CloudOffer } from "../../electron/cloud-home.mjs";

function listedCloudOffer(value: unknown): CloudOffer | null {
  if (!value || typeof value !== "object") return null;
  return Array.isArray((value as CloudOffer).plans) ? value as CloudOffer : null;
}

export function useCloudOffer(enabled: boolean, session?: CloudOffer): CloudOffer | null {
  const bridge = enabled && !window.ogb?.remoteClient?.active ? window.ogb?.cloudAccount : undefined;
  const [offer, setOffer] = useState<CloudOffer | null>(null);
  const key = bridge?.offer ? JSON.stringify(session ?? null) : null;
  useEffect(() => {
    if (key === null || !bridge?.offer) return;
    let active = true;
    void bridge.offer().then(next => { if (active) setOffer(listedCloudOffer(next)); }, () => {});
    return () => { active = false; };
  }, [bridge, key]);
  return bridge?.offer ? offer : null;
}
