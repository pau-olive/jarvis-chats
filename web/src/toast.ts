import { create } from 'zustand';

export interface Toast { id: number; text: string; action?: { label: string; run: () => void } }
interface S { toasts: Toast[]; show(text: string, action?: Toast['action']): void; hide(id: number): void }
let n = 0;
export const useToast = create<S>((set, get) => ({
  toasts: [],
  show(text, action) {
    const id = ++n;
    set({ toasts: [...get().toasts.slice(-2), { id, text, action }] });
    setTimeout(() => get().hide(id), action ? 5000 : 2600);
  },
  hide: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));
export const toast = (text: string, action?: Toast['action']) => useToast.getState().show(text, action);
