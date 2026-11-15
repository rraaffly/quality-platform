import { create } from "zustand";

export const useShellStore = create<{
  collapsed: boolean;
  mobileOpen: boolean;
  query: string;
  error: string;
}>(() => ({ collapsed: false, mobileOpen: false, query: "", error: "" }));
