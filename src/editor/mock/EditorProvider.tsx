import { useState, type ReactNode } from 'react';
import { StoreContext } from './context';
import { createMockStore } from './store';

export function EditorProvider({ children }: { readonly children?: ReactNode }) {
  const [store] = useState(createMockStore);
  return <StoreContext value={store}>{children}</StoreContext>;
}
