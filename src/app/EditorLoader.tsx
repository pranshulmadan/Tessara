'use client';

import dynamic from 'next/dynamic';

/** The editor needs IndexedDB and other browser features, so it is never rendered on the server. */
const EditorLoader = dynamic(() => import('./Editor'), {
  ssr: false,
  loading: () => <div className="min-h-screen" />,
});

export default EditorLoader;
