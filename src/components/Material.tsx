import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";

// Some WebKit versions don't expose Reduce Transparency to CSS. Keep a
// window-local override separate from the presets sent to the encoder.
const key = "frameease.reduceTransparency";
const system = matchMedia("(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)");
function subscribe(change: () => void) {
  system.addEventListener("change", change);
  return () => system.removeEventListener("change", change);
}

const Material = createContext({ solid: false, forced: false, setReduced: (_value: boolean) => {} });
export const useMaterial = () => useContext(Material);

export function MaterialProvider({ children }: { children: ReactNode }) {
  const forced = useSyncExternalStore(subscribe, () => system.matches);
  const [reduced, setReduced] = useState(() => {
    try { return localStorage.getItem(key) === "1"; } catch { return false; }
  });
  const solid = forced || reduced;
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute("data-solid", solid);
  }, [solid]);
  const update = (next: boolean) => {
    setReduced(next);
    try { localStorage.setItem(key, next ? "1" : "0"); } catch { /* Session only. */ }
  };
  return <Material.Provider value={{ solid, forced, setReduced: update }}>{children}</Material.Provider>;
}
