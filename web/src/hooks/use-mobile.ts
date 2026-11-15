import { useEffect, useMemo } from "react";
import { createStore, useStore } from "zustand";

const MOBILE_BREAKPOINT = 768;

export function useIsMobile() {
  const store = useMemo(() => createStore(() => ({ isMobile: false })), []);
  const isMobile = useStore(store, (state) => state.isMobile);

  useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
    const onChange = () => {
      store.setState({ isMobile: mql.matches });
    };
    mql.addEventListener("change", onChange);
    onChange();
    return () => mql.removeEventListener("change", onChange);
  }, [store]);

  return isMobile;
}
