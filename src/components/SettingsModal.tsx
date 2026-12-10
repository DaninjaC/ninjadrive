import React, {useState} from 'react';
import {
  Database,
  HardDrive,
  History,
  LogOut,
  Shield,
  X,
} from 'lucide-react';
import type {AuthSession} from '../types/drive';
import {STORAGE_CHANNEL_TITLE} from '../services/telegramClient';

interface SettingsModalProps {
  isOpen: boolean;
  session: AuthSession;
  folderCount: number;
  fileCount: number;
  onClose: () => void;
  onRebuildIndex: () => Promise<void>;
  onLogout: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  session,
  folderCount,
  fileCount,
  onClose,
  onRebuildIndex,
  onLogout,
}) => {
  const [rebuilding, setRebuilding] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleRebuild = async () => {
    setRebuilding(true);
    setStatusMessage(null);
    try {
      await onRebuildIndex();
      setStatusMessage(
        'Índice reconstruído com sucesso a partir dos metadados das mensagens do canal.'
      );
    } catch (error) {
      setStatusMessage(
        error instanceof Error
          ? error.message
          : 'Erro ao reconstruir índice do histórico.'
      );
    } finally {
      setRebuilding(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-xl border border-[#1F2A3D] bg-[#111827] p-6 shadow-2xl">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2
              id="settings-modal-title"
              className="text-lg font-semibold text-slate-100"
            >
              Configurações do NinjaDrive
            </h2>
            <p className="text-xs text-slate-400">
              Sessão local isolada, canal privado e recuperação de desastres
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar configurações"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 space-y-4">
          {/* Session Info */}
          <div className="rounded-lg border border-[#1F2A3D] bg-[#0B0F17] p-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <Shield className="h-4 w-4 text-sky-400" aria-hidden="true" />
              <span>Isolamento de Sessão</span>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-y-2 text-xs">
              <dt className="text-slate-400">Conta conectada</dt>
              <dd className="text-right font-medium text-slate-100">
                {session.userLabel}
              </dd>
              <dt className="text-slate-400">Canal privado</dt>
              <dd className="text-right font-mono text-slate-200">
                {STORAGE_CHANNEL_TITLE}
              </dd>
              <dt className="text-slate-400">Banco de dados</dt>
              <dd className="text-right font-mono tabular-nums text-slate-200">
                {folderCount} pastas · {fileCount} arquivos
              </dd>
              <dt className="text-slate-400">Armazenamento das chaves</dt>
              <dd className="text-right text-emerald-400">
                localStorage + IndexedDB local
              </dd>
            </dl>
          </div>

          {/* Disaster Recovery */}
          <div className="rounded-lg border border-[#1F2A3D] bg-[#0B0F17] p-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
              <Database className="h-4 w-4 text-sky-400" aria-hidden="true" />
              <span>Recuperação de Desastres (Legendas JSON)</span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Cada bloco enviado ao canal{' '}
              <span className="font-mono text-slate-300">{STORAGE_CHANNEL_TITLE}</span>{' '}
              carrega metadados compactos em JSON na legenda. Se o arquivo{' '}
              <span className="font-mono text-slate-300">index.json</span> fixado for
              apagado ou corrompido, reconstrua toda a árvore de pastas a partir do
              histórico de mensagens.
            </p>

            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={rebuilding}
                onClick={() => void handleRebuild()}
                className="inline-flex items-center gap-2 rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50 transition-colors"
              >
                <History
                  className={`h-3.5 w-3.5 ${rebuilding ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>
                  {rebuilding
                    ? 'Escaneando histórico...'
                    : 'Reconstruir Índice do Histórico'}
                </span>
              </button>
            </div>

            {statusMessage && (
              <p
                role="status"
                className="mt-3 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-200"
              >
                {statusMessage}
              </p>
            )}
          </div>

          {/* Chunking & Upload Spec */}
          <div className="flex items-center justify-between gap-4 border-t border-[#1F2A3D] pt-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <HardDrive className="h-4 w-4 text-slate-500" aria-hidden="true" />
              <span>Auto-Chunking ativo acima de 1,9 GB · Envio sem compressão</span>
            </div>

            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20 transition-colors whitespace-nowrap shrink-0"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Sair da conta</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
