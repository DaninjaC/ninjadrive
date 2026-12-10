import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {Menu, PanelLeftOpen, RefreshCw} from 'lucide-react';
import type {
  AuthSession,
  CheckInIntervalDays,
  DriveFile,
  DriveFolder,
  DriveIndex,
  QuickFilter,
  SendTelegramTarget,
  TransferTask,
} from './types/drive';
import {LoginScreen} from './components/LoginScreen';
import {Sidebar} from './components/Sidebar';
import {FileExplorer} from './components/FileExplorer';
import {InactivityBadge} from './components/InactivityBadge';
import {InactivityModal} from './components/InactivityModal';
import {TransferDrawer} from './components/TransferDrawer';
import {AudioPlayer} from './components/AudioPlayer';
import {SettingsModal} from './components/SettingsModal';
import {SendToTelegramModal} from './components/SendToTelegramModal';
import {OfflineBanner} from './components/PWAInstallButton';
import ninjaIcon from './assets/images/icone_ninja.png';
import {
  deleteTelegramFileMessages,
  disconnectTelegramClient,
  loadDriveIndexFromTelegram,
  rebuildIndexFromTelegramHistory,
  rescheduleTelegramInactivityReminder,
  resumeTelegramSession,
  saveDriveIndexToTelegram,
  scheduleTelegramTestInactivityAlert,
  streamTelegramMessageChunk,
  uploadChunkBlobToTelegram,
} from './services/telegramClient';
import {
  clearPersistentSessionOnly,
  loadPersistentSession,
} from './services/sessionStorage';
import {
  collectFolderMessageIds,
  collectSubtreeFolderIds,
  getFolderPath,
  isAudioFile,
  isDescendantFolder,
} from './services/driveIndex';
import {
  downloadFileFromDrive,
  uploadFileToDrive,
} from './services/chunkTransfer';
import {
  initializeAudioServiceWorker,
  registerStreamableFiles,
} from './services/audioStreamer';
import {
  computeInactivityStatus,
  computeNextCheckInDate,
  loadLocalGuardConfig,
  resolveGuardConfig,
  saveLocalGuardConfig,
  scheduleCapacitorInactivityNotification,
  scheduleCapacitorTestNotification,
} from './services/activityGuard';

export default function App() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [driveIndex, setDriveIndex] = useState<DriveIndex | null>(null);
  const [booting, setBooting] = useState(true);
  const [syncing, setSyncing] = useState(false);

  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [inactivityModalOpen, setInactivityModalOpen] = useState(false);

  const [transfers, setTransfers] = useState<TransferTask[]>([]);
  const [currentTrack, setCurrentTrack] = useState<DriveFile | null>(null);
  const [playbackQueue, setPlaybackQueue] = useState<DriveFile[] | null>(null);
  const [sendTarget, setSendTarget] = useState<SendTelegramTarget | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = setTimeout(() => setToastMessage(null), 4500);
    return () => clearTimeout(timer);
  }, [toastMessage]);

  // Register custom PWA Service Worker for offline shell + HTTP 206 audio streaming
  useEffect(() => {
    void initializeAudioServiceWorker();
  }, []);

  // Keep Service Worker audio bridge synchronized with latest files
  useEffect(() => {
    if (driveIndex && session) {
      registerStreamableFiles(driveIndex.files);
    }
  }, [driveIndex, session]);

  const hydrateIndexWithGuard = useCallback((loaded: DriveIndex): DriveIndex => {
    const resolved = resolveGuardConfig(loaded, loadLocalGuardConfig());
    saveLocalGuardConfig(resolved);
    const hydrated: DriveIndex = {
      ...loaded,
      lastConfirmedAt: resolved.lastConfirmedAt,
      checkInIntervalDays: resolved.checkInIntervalDays,
      scheduledReminderMsgId: resolved.scheduledReminderMsgId,
    };
    const guardStatus = computeInactivityStatus(
      resolved.lastConfirmedAt,
      resolved.checkInIntervalDays
    );
    if (guardStatus.isOverdue) {
      setInactivityModalOpen(true);
    }
    return hydrated;
  }, []);

  // Persistent Auto-Login: restores redundant session from localStorage/IndexedDB and reconnects MTProto
  useEffect(() => {
    let active = true;
    const init = async () => {
      const saved = await loadPersistentSession();
      if (!saved) {
        if (active) setBooting(false);
        return;
      }

      try {
        await resumeTelegramSession(saved);
        const remoteIndex = hydrateIndexWithGuard(
          await loadDriveIndexFromTelegram()
        );
        if (active) {
          setSession(saved);
          setDriveIndex(remoteIndex);
        }
      } catch (err) {
        await disconnectTelegramClient();
        await clearPersistentSessionOnly();
        if (active) {
          showToast(
            err instanceof Error
              ? err.message
              : 'Sessão expirada. Conecte novamente.'
          );
        }
      } finally {
        if (active) setBooting(false);
      }
    };

    void init();
    return () => {
      active = false;
    };
  }, [hydrateIndexWithGuard, showToast]);

  const commitIndexChange = useCallback(
    async (updater: (prev: DriveIndex) => DriveIndex) => {
      if (!session || !driveIndex) return;
      const optimistic: DriveIndex = updater(driveIndex);
      setDriveIndex(optimistic);

      setSyncing(true);
      try {
        const mergedRemote = await saveDriveIndexToTelegram(optimistic);
        setDriveIndex(mergedRemote);
      } catch (err) {
        showToast(
          err instanceof Error
            ? `Erro ao sincronizar index.json: ${err.message}`
            : 'Falha ao salvar alterações no Telegram.'
        );
      } finally {
        setSyncing(false);
      }
    },
    [session, driveIndex, showToast]
  );

  const upsertTransfer = useCallback((task: TransferTask) => {
    setTransfers((prev) => {
      const exists = prev.some((t) => t.id === task.id);
      if (exists) {
        return prev.map((t) => (t.id === task.id ? task : t));
      }
      return [task, ...prev];
    });
  }, []);

  const handleTelegramAuthenticated = async (newSession: AuthSession) => {
    setSession(newSession);
    setBooting(true);
    try {
      const loaded = hydrateIndexWithGuard(await loadDriveIndexFromTelegram());
      setDriveIndex(loaded);
      showToast('Conectado ao canal TeleDrive_Storage com sucesso.');
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : 'Erro ao carregar índice do Telegram.'
      );
      await disconnectTelegramClient();
      await clearPersistentSessionOnly();
      setSession(null);
    } finally {
      setBooting(false);
    }
  };

  const handleLogout = async () => {
    await disconnectTelegramClient();
    await clearPersistentSessionOnly();
    setSession(null);
    setDriveIndex(null);
    setCurrentTrack(null);
    setPlaybackQueue(null);
    setTransfers([]);
    setSettingsOpen(false);
    setInactivityModalOpen(false);
    setCurrentFolderId(null);
    setQuickFilter('all');
    showToast('Sessão encerrada. Suas chaves API foram mantidas para reconexão.');
  };

  const handleCreateFolder = (name: string, parentId: string | null) => {
    const newFolder: DriveFolder = {
      id: `folder-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      parentId,
      createdAt: new Date().toISOString(),
    };
    void commitIndexChange((prev) => ({
      ...prev,
      folders: [...prev.folders, newFolder],
    }));
    showToast(`Pasta "${name}" criada.`);
  };

  const handleRenameFolder = (folderId: string, newName: string) => {
    void commitIndexChange((prev) => ({
      ...prev,
      folders: prev.folders.map((f) =>
        f.id === folderId ? {...f, name: newName} : f
      ),
    }));
    showToast(`Pasta renomeada para "${newName}".`);
  };

  const handleMoveFolder = (
    folderId: string,
    targetParentId: string | null
  ) => {
    if (!driveIndex) return;
    if (isDescendantFolder(targetParentId, folderId, driveIndex.folders)) {
      showToast('Não é possível mover uma pasta para dentro dela mesma.');
      return;
    }
    void commitIndexChange((prev) => ({
      ...prev,
      folders: prev.folders.map((f) =>
        f.id === folderId ? {...f, parentId: targetParentId} : f
      ),
    }));
    showToast('Pasta movida com sucesso.');
  };

  const handleDeleteFolder = (folderId: string) => {
    if (!driveIndex || !session) return;
    const subtreeIds = collectSubtreeFolderIds(folderId, driveIndex.folders);
    const affectedFiles = driveIndex.files.filter(
      (f) => f.folderId && subtreeIds.has(f.folderId)
    );
    const messageIdsToDelete = affectedFiles.flatMap((f) => f.messageIds);

    if (currentFolderId && subtreeIds.has(currentFolderId)) {
      setCurrentFolderId(null);
    }
    if (
      currentTrack &&
      currentTrack.folderId &&
      subtreeIds.has(currentTrack.folderId)
    ) {
      setCurrentTrack(null);
    }

    if (messageIdsToDelete.length > 0) {
      void deleteTelegramFileMessages(messageIdsToDelete).catch(() => undefined);
    }

    void commitIndexChange((prev) => ({
      ...prev,
      folders: prev.folders.filter((f) => !subtreeIds.has(f.id)),
      files: prev.files.filter(
        (f) => !(f.folderId && subtreeIds.has(f.folderId))
      ),
    }));
    showToast('Pasta removida.');
  };

  const handleRenameFile = (fileId: string, newName: string) => {
    void commitIndexChange((prev) => ({
      ...prev,
      files: prev.files.map((f) =>
        f.id === fileId ? {...f, name: newName} : f
      ),
    }));
    if (currentTrack?.id === fileId) {
      setCurrentTrack((prev) => (prev ? {...prev, name: newName} : null));
    }
    showToast(`Arquivo renomeado para "${newName}".`);
  };

  const handleMoveFile = (fileId: string, targetFolderId: string | null) => {
    void commitIndexChange((prev) => ({
      ...prev,
      files: prev.files.map((f) =>
        f.id === fileId ? {...f, folderId: targetFolderId} : f
      ),
    }));
    showToast('Arquivo movido com sucesso.');
  };

  const handleDeleteFile = (fileId: string) => {
    if (!driveIndex || !session) return;
    const target = driveIndex.files.find((f) => f.id === fileId);
    if (currentTrack?.id === fileId) {
      setCurrentTrack(null);
    }
    if (target) {
      void deleteTelegramFileMessages(target.messageIds).catch(() => undefined);
    }
    void commitIndexChange((prev) => ({
      ...prev,
      files: prev.files.filter((f) => f.id !== fileId),
    }));
    showToast('Arquivo excluído.');
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    if (!session || !driveIndex) return;
    const filesArray = Array.from(fileList);
    if (filesArray.length === 0) return;

    const targetFolderId = currentFolderId;
    const folderPath = getFolderPath(targetFolderId, driveIndex.folders);
    const uploadedEntries: DriveFile[] = [];

    const queuedItems = filesArray.map((file, idx) => ({
      file,
      taskId: `up-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
    }));

    // Register every selected file immediately in TransferDrawer so multi-file progress is visible at once
    const queuedTasks: TransferTask[] = queuedItems.map(({file, taskId}) => ({
      id: taskId,
      fileName: file.name,
      direction: 'upload',
      totalBytes: Math.max(1, file.size),
      transferredBytes: 0,
      speedBps: 0,
      status: 'queued',
      chunkIndex: 1,
      totalChunks: 1,
      startedAt: Date.now(),
    }));
    setTransfers((prev) => [...queuedTasks, ...prev]);

    for (const {file, taskId} of queuedItems) {
      try {
        const uploaded = await uploadFileToDrive({
          file,
          folderId: targetFolderId,
          folderPath,
          taskId,
          uploadChunkToTelegram: uploadChunkBlobToTelegram,
          onTaskUpdate: upsertTransfer,
        });
        uploadedEntries.push(uploaded);
      } catch (err) {
        showToast(
          err instanceof Error
            ? `Erro no envio de ${file.name}: ${err.message}`
            : `Falha ao enviar ${file.name}.`
        );
      }
    }

    if (uploadedEntries.length > 0) {
      await commitIndexChange((prev) => ({
        ...prev,
        files: [...prev.files, ...uploadedEntries],
      }));
      showToast(
        uploadedEntries.length === 1
          ? `"${uploadedEntries[0].name}" enviado sem compressão.`
          : `${uploadedEntries.length} arquivos enviados sem compressão.`
      );
    }
  };

  const handleDownloadFile = async (file: DriveFile) => {
    if (!session) return;
    try {
      await downloadFileFromDrive({
        file,
        downloadChunkFromTelegram: streamTelegramMessageChunk,
        onTaskUpdate: upsertTransfer,
      });
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : `Não foi possível baixar ${file.name}.`
      );
    }
  };

  const handleRebuildIndex = async () => {
    if (!session || !driveIndex) return;
    const rebuilt = await rebuildIndexFromTelegramHistory();
    setDriveIndex(rebuilt);
  };

  const handleSelectCheckInInterval = useCallback(
    (intervalDays: CheckInIntervalDays) => {
      if (!driveIndex) return;
      const resolved = resolveGuardConfig(driveIndex, loadLocalGuardConfig());
      const nextConfig = {
        ...resolved,
        checkInIntervalDays: intervalDays,
      };
      saveLocalGuardConfig(nextConfig);
      void commitIndexChange((prev) => ({
        ...prev,
        checkInIntervalDays: intervalDays,
      }));
    },
    [driveIndex, commitIndexChange]
  );

  const handleConfirmActivity = async (intervalDays: CheckInIntervalDays) => {
    if (!session || !driveIndex) return;
    const nowIso = new Date().toISOString();
    const nextCheckInDate = computeNextCheckInDate(nowIso, intervalDays);

    const scheduledMsgId = await rescheduleTelegramInactivityReminder(
      nextCheckInDate,
      driveIndex.scheduledReminderMsgId
    );

    saveLocalGuardConfig({
      lastConfirmedAt: nowIso,
      checkInIntervalDays: intervalDays,
      scheduledReminderMsgId: scheduledMsgId,
    });

    await commitIndexChange((prev) => ({
      ...prev,
      lastActivityAt: nowIso,
      lastConfirmedAt: nowIso,
      checkInIntervalDays: intervalDays,
      scheduledReminderMsgId: scheduledMsgId,
    }));

    await scheduleCapacitorInactivityNotification(nextCheckInDate, intervalDays);
    setInactivityModalOpen(false);
    showToast('Atividade confirmada! Próxima cobrança agendada no Telegram.');
  };

  const handleTestInactivityAlert = async (
    intervalDays: CheckInIntervalDays
  ) => {
    if (!session || !driveIndex) return;
    await scheduleTelegramTestInactivityAlert(intervalDays);
    await scheduleCapacitorTestNotification(10);
    showToast(
      'Teste agendado! Confira suas Mensagens Salvas no Telegram em 1 minuto.'
    );
  };

  const handlePlayAudio = useCallback(
    (file: DriveFile, queue?: DriveFile[]) => {
      setCurrentTrack(file);
      if (queue && queue.length > 0) {
        setPlaybackQueue(queue);
      } else {
        setPlaybackQueue(null);
      }
    },
    []
  );

  const audioQueue = useMemo(() => {
    if (!driveIndex || !currentTrack) return [];
    if (playbackQueue && playbackQueue.length > 0) {
      const byId = new Map(driveIndex.files.map((f) => [f.id, f]));
      const synced = playbackQueue
        .map((item) => byId.get(item.id))
        .filter((f): f is DriveFile => f !== undefined && isAudioFile(f));
      if (synced.some((f) => f.id === currentTrack.id)) {
        return synced;
      }
    }
    const sameFolder = driveIndex.files
      .filter(
        (f) =>
          (f.folderId ?? null) === (currentTrack.folderId ?? null) &&
          isAudioFile(f)
      )
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    return sameFolder.length > 0 ? sameFolder : [currentTrack];
  }, [driveIndex, currentTrack, playbackQueue]);

  const currentTrackFolderName = useMemo(() => {
    if (!driveIndex || !currentTrack || !currentTrack.folderId) {
      return 'Meu Drive';
    }
    return (
      driveIndex.folders.find((f) => f.id === currentTrack.folderId)?.name ||
      'Meu Drive'
    );
  }, [driveIndex, currentTrack]);

  if (booting) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center bg-[#0B0F17] text-slate-200 px-4">
        <img
          src={ninjaIcon}
          alt="NinjaDrive"
          className="w-16 h-16 rounded-2xl object-cover shadow-lg mx-auto mb-4"
        />
        <div className="flex items-center gap-2.5">
          <RefreshCw
            className="h-4 w-4 animate-spin text-sky-400"
            aria-hidden="true"
          />
          <p className="text-sm font-medium">Conectando ao NinjaDrive...</p>
        </div>
      </div>
    );
  }

  if (!session || !driveIndex) {
    return (
      <>
        <LoginScreen onAuthenticated={handleTelegramAuthenticated} />
        {toastMessage && (
          <div
            role="status"
            className="fixed left-1/2 top-4 z-50 w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 rounded-lg border border-sky-500/35 bg-[#161F30] px-4 py-2.5 text-center text-xs font-medium text-slate-100 shadow-xl"
          >
            {toastMessage}
          </div>
        )}
      </>
    );
  }

  const guardConfig = resolveGuardConfig(driveIndex, loadLocalGuardConfig());
  const inactivityStatus = computeInactivityStatus(
    guardConfig.lastConfirmedAt,
    guardConfig.checkInIntervalDays
  );

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#0B0F17] text-slate-100">
      <OfflineBanner />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar
          folders={driveIndex.folders}
          files={driveIndex.files}
          currentFolderId={currentFolderId}
          quickFilter={quickFilter}
          isCollapsed={sidebarCollapsed}
          mobileOpen={mobileSidebarOpen}
          userLabel={session.userLabel}
          onSelectFolder={setCurrentFolderId}
          onSelectFilter={setQuickFilter}
          onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
          onCloseMobile={() => setMobileSidebarOpen(false)}
          onOpenSettings={() => setSettingsOpen(true)}
          onLogout={() => void handleLogout()}
        />

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* Top Workspace Header — Single-row mobile & desktop with centered DANINJA logo */}
          <header className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-[#1F2A3D] bg-[#0B0F17] px-3 py-2.5 sm:px-6 sm:py-3">
            {/* Left: Menu + Compact NinjaDrive Title */}
            <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0 justify-start">
              <button
                type="button"
                onClick={() => setMobileSidebarOpen(true)}
                aria-label="Abrir menu lateral"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-[#161F30] hover:text-slate-100 lg:hidden shrink-0"
              >
                <Menu className="h-5 w-5" />
              </button>

              {sidebarCollapsed && (
                <button
                  type="button"
                  onClick={() => setSidebarCollapsed(false)}
                  aria-label="Expandir barra lateral"
                  className="hidden lg:inline-flex rounded-lg p-1.5 text-slate-400 hover:bg-[#161F30] hover:text-slate-100 shrink-0"
                >
                  <PanelLeftOpen className="h-4 w-4" />
                </button>
              )}

              <span className="truncate font-display text-sm font-semibold tracking-tight text-slate-100">
                NinjaDrive
              </span>

              {syncing && (
                <span className="hidden sm:inline-flex items-center gap-1.5 text-xs text-sky-400 whitespace-nowrap shrink-0">
                  <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" />
                  <span>Sincronizando...</span>
                </span>
              )}
            </div>

            {/* Center: Attached DANINJA Logo */}
            <div className="flex items-center justify-center px-1">
              <img
                src="./daninja-logo.png"
                alt="DANINJA"
                className="h-6 sm:h-7 w-auto object-contain mix-blend-lighten select-none"
              />
            </div>

            {/* Right: Compact Clickable Inactivity Status Pill */}
            <div className="flex items-center justify-end min-w-0">
              <InactivityBadge
                status={inactivityStatus}
                onClick={() => setInactivityModalOpen(true)}
              />
            </div>
          </header>

          {/* File Explorer Viewport */}
          <FileExplorer
            folders={driveIndex.folders}
            files={driveIndex.files}
            currentFolderId={currentFolderId}
            quickFilter={quickFilter}
            activeAudioId={currentTrack?.id || null}
            onNavigateFolder={setCurrentFolderId}
            onClearFilter={() => setQuickFilter('all')}
            onCreateFolder={handleCreateFolder}
            onRenameFolder={handleRenameFolder}
            onMoveFolder={handleMoveFolder}
            onDeleteFolder={handleDeleteFolder}
            onUploadFiles={(list) => void handleUploadFiles(list)}
            onPlayAudio={handlePlayAudio}
            onDownloadFile={(file) => void handleDownloadFile(file)}
            onRenameFile={handleRenameFile}
            onMoveFile={handleMoveFile}
            onDeleteFile={handleDeleteFile}
            onSendFolderToTelegram={(folder) => {
              const collected = collectFolderMessageIds(
                folder.id,
                driveIndex.folders,
                driveIndex.files
              );
              setSendTarget({
                kind: 'folder',
                id: folder.id,
                name: folder.name,
                fileCount: collected.fileCount,
                messageIds: collected.messageIds,
              });
            }}
            onSendFileToTelegram={(file) => {
              setSendTarget({
                kind: 'file',
                id: file.id,
                name: file.name,
                fileCount: 1,
                messageIds: file.messageIds,
              });
            }}
          />
        </div>
      </div>

      {/* Persistent Bottom Audio Player */}
      <AudioPlayer
        currentTrack={currentTrack}
        queue={audioQueue}
        folderName={currentTrackFolderName}
        onSelectTrack={(track) => setCurrentTrack(track)}
        onClose={() => {
          setCurrentTrack(null);
          setPlaybackQueue(null);
        }}
      />

      {/* Floating Collapsible Transfer Manager */}
      <TransferDrawer
        tasks={transfers}
        hasAudioPlayer={Boolean(currentTrack)}
        onClearCompleted={() =>
          setTransfers((prev) =>
            prev.filter((t) => t.status === 'active' || t.status === 'queued')
          )
        }
        onDismissTask={(id) =>
          setTransfers((prev) => prev.filter((t) => t.id !== id))
        }
      />

      {/* Explicit Inactivity Check-In Modal */}
      <InactivityModal
        isOpen={inactivityModalOpen}
        status={inactivityStatus}
        scheduledReminderMsgId={guardConfig.scheduledReminderMsgId}
        onClose={() => setInactivityModalOpen(false)}
        onSelectInterval={handleSelectCheckInInterval}
        onConfirmActivity={handleConfirmActivity}
        onTestAlert={handleTestInactivityAlert}
      />

      {/* Settings & Disaster Recovery Modal */}
      <SettingsModal
        isOpen={settingsOpen}
        session={session}
        folderCount={driveIndex.folders.length}
        fileCount={driveIndex.files.length}
        onClose={() => setSettingsOpen(false)}
        onRebuildIndex={handleRebuildIndex}
        onLogout={() => void handleLogout()}
      />

      {/* Direct Send to Telegram Contact/Username Modal */}
      <SendToTelegramModal
        target={sendTarget}
        onClose={() => setSendTarget(null)}
        onSent={(recipientName) => {
          showToast(`Enviado no Telegram para ${recipientName}!`);
        }}
      />

      {/* Toast Feedback */}
      {toastMessage && (
        <div
          role="status"
          className="fixed left-1/2 top-16 z-50 w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 rounded-lg border border-sky-500/35 bg-[#161F30] px-4 py-2.5 text-center text-xs font-medium text-slate-100 shadow-xl"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
