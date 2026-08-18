'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Navbar } from '@/components/layout/Navbar';
import { HistoryList } from '@/components/history/HistoryList';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Button } from '@/components/ui/Button';
import { Icons } from '@/components/ui/Icon';
import { useHistory } from '@/lib/store/history-store';
import { clearCloudHistory, deleteCloudHistory } from '@/lib/history/cloud-history';

/**
 * HistoryPageContent - Standalone watch history page.
 * Shows the watch history as a simple list (title is the core info) with
 * remove / clear-all actions that also best-effort delete the cloud copy.
 */
export function HistoryPageContent() {
  const router = useRouter();
  const { viewingHistory, removeFromHistory, clearHistory } = useHistory(false);
  const [isClearDialogOpen, setIsClearDialogOpen] = useState(false);

  const handleRemove = (showIdentifier: string) => {
    removeFromHistory(showIdentifier);
    deleteCloudHistory([showIdentifier]);
  };

  const handleClearAll = () => {
    clearHistory();
    clearCloudHistory();
    setIsClearDialogOpen(false);
  };

  return (
    <div className="min-h-screen bg-[var(--bg-color)] bg-[image:var(--bg-image)] bg-fixed">
      <Navbar onReset={() => router.push('/')} />

      <main className="max-w-7xl mx-auto px-4 py-8 space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Icons.History size={28} className="text-[var(--accent-color)]" />
            <div>
              <h1 className="text-2xl font-bold text-[var(--text-color)]">观看历史</h1>
              <p className="text-sm text-[var(--text-color-secondary)] mt-0.5">
                {viewingHistory.length > 0
                  ? `共 ${viewingHistory.length} 部影片`
                  : '还没有观看记录'}
              </p>
            </div>
          </div>
          {viewingHistory.length > 0 && (
            <Button
              variant="secondary"
              onClick={() => setIsClearDialogOpen(true)}
              className="flex items-center gap-2"
            >
              <Icons.Trash size={18} />
              清空历史
            </Button>
          )}
        </div>

        <div className="rounded-[var(--radius-2xl)] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-4 sm:p-6">
          <HistoryList history={viewingHistory} onRemove={handleRemove} />
        </div>
      </main>

      <ConfirmDialog
        isOpen={isClearDialogOpen}
        title="清空观看历史"
        message="确定要清空所有观看历史吗？此操作无法撤销。"
        confirmText="清空"
        cancelText="取消"
        variant="danger"
        onConfirm={handleClearAll}
        onCancel={() => setIsClearDialogOpen(false)}
      />
    </div>
  );
}
