'use client';

import { Suspense } from 'react';
import { HistoryPageContent } from '@/components/history/HistoryPageContent';

export default function HistoryPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-color)]">
        <div className="animate-spin rounded-full h-16 w-16 border-4 border-[var(--accent-color)] border-t-transparent" />
      </div>
    }>
      <HistoryPageContent />
    </Suspense>
  );
}
