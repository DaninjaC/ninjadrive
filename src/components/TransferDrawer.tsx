import React, {useEffect, useRef, useState} from 'react';
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Trash2,
  X,
} from 'lucide-react';
import type {TransferTask} from '../types/drive';
import {formatBytes, formatSpeed} from '../services/chunkTransfer';

interface TransferDrawerProps {
  tasks: TransferTask[];
  hasAudioPlayer: boolean;
  onClearCompleted: () => void;
  onDismissTask: (taskId: string) => void;
}

export const TransferDrawer: React.FC<TransferDrawerProps> = ({
  tasks,
  hasAudioPlayer,
  onClearCompleted,
  onDismissTask,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const prevActiveCountRef = useRef(0);

  const activeCount = tasks.filter(
    (t) => t.status === 'active' || t.status === 'queued'
  ).length;
  const completedCount = tasks.filter((t) => t.status === 'completed').length;

  useEffect(() => {
    if (activeCount > prevActiveCountRef.current) {
      setCollapsed(false);
    }
    prevActiveCountRef.current = activeCount;
  }, [activeCount]);

  if (tasks.length === 0) return null;

  return (
    <aside
      aria-label="Gerenciador de Transferências"
      className={`fixed right-4 z-40 w-[calc(100vw-2rem)] max-w-sm rounded-xl border border-[#1F2A3D] bg-[#111827] shadow-2xl transition-all ${
        hasAudioPlayer ? 'bottom-36 sm:bottom-24' : 'bottom-4'
      }`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-[#1F2A3D] px-4 py-3">
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          aria-expanded={!collapsed}
          className="flex flex-1 items-center gap-2 text-left text-xs font-semibold text-slate-100 focus-visible:outline-none"
        >
          <span>
            {activeCount > 0
              ? `Transferências (${activeCount} em andamento)`
              : `Transferências (${tasks.length} concluída${tasks.length > 1 ? 's' : ''})`}
          </span>
          {collapsed ? (
            <ChevronUp className="h-4 w-4 text-slate-400" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-4 w-4 text-slate-400" aria-hidden="true" />
          )}
        </button>

        {completedCount > 0 && (
          <button
            type="button"
            onClick={onClearCompleted}
            aria-label="Limpar transferências concluídas"
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors whitespace-nowrap"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
            <span>Limpar</span>
          </button>
        )}
      </div>

      {!collapsed && (
        <ul className="max-h-64 divide-y divide-[#1F2A3D] overflow-y-auto">
          {tasks.map((task) => {
            const percent =
              task.totalBytes > 0
                ? Math.min(
                    100,
                    Math.round((task.transferredBytes / task.totalBytes) * 100)
                  )
                : 100;
            const isUpload = task.direction === 'upload';

            return (
              <li key={task.id} className="px-4 py-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {isUpload ? (
                      <ArrowUpFromLine
                        className="h-3.5 w-3.5 shrink-0 text-sky-400"
                        aria-hidden="true"
                      />
                    ) : (
                      <ArrowDownToLine
                        className="h-3.5 w-3.5 shrink-0 text-emerald-400"
                        aria-hidden="true"
                      />
                    )}
                    <span
                      className="truncate text-xs font-medium text-slate-100"
                      title={task.fileName}
                    >
                      {task.fileName}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {task.status === 'completed' && (
                      <CheckCircle2
                        className="h-3.5 w-3.5 text-emerald-400"
                        aria-label="Concluído"
                      />
                    )}
                    {task.status === 'error' && (
                      <AlertCircle
                        className="h-3.5 w-3.5 text-rose-400"
                        aria-label="Erro"
                      />
                    )}
                    {task.status !== 'active' && task.status !== 'queued' && (
                      <button
                        type="button"
                        onClick={() => onDismissTask(task.id)}
                        aria-label={`Remover transferência de ${task.fileName}`}
                        className="rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className={`h-full rounded-full transition-all duration-150 ${
                      task.status === 'error'
                        ? 'bg-rose-500'
                        : task.status === 'completed'
                          ? 'bg-emerald-500'
                          : task.status === 'queued'
                            ? 'bg-slate-600'
                            : 'bg-sky-400'
                    }`}
                    style={{width: `${percent}%`}}
                  />
                </div>

                <div className="mt-1.5 flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-slate-400">
                  <span className="truncate">
                    {task.status === 'error'
                      ? task.errorMessage || 'Falha na transferência'
                      : task.status === 'queued'
                        ? `${formatBytes(task.totalBytes)} · Na fila`
                        : task.status === 'completed'
                          ? `${formatBytes(task.totalBytes)} · Concluído`
                          : `${formatBytes(task.transferredBytes)} / ${formatBytes(
                              task.totalBytes
                            )}${
                              task.totalChunks && task.totalChunks > 1
                                ? ` · Parte ${task.chunkIndex}/${task.totalChunks}`
                                : ''
                            }`}
                  </span>
                  <span className="shrink-0">
                    {task.status === 'active'
                      ? `${percent}% · ${formatSpeed(task.speedBps)}`
                      : task.status === 'queued'
                        ? 'Aguardando'
                        : `${percent}%`}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
};
