import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  FolderPlus,
  LogOut,
  Menu,
  PanelLeftOpen,
  RefreshCw,
} from 'lucide-react';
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
import {ImageLightboxModal} from './components/ImageLightboxModal';
import {OfflineBanner} from './components/PWAInstallButton';
import ninjaIcon from './assets/images/icone_ninja.png';
import {
  IndexReadError,
  STORAGE_CHANNEL_TITLE,
  StorageChannelNotFoundError,
  createNewStorageChannel,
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
  emptyTrash,
  getFolderPath,
  isAudioFile,
  isDescendantFolder,
  isTrashedItem,
  mergeDriveIndices,
  permanentlyDeleteFile,
  permanentlyDeleteFolder,
  restoreFile,
  restoreFolder,
  softDeleteFile,
  softDeleteFolder,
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
import {
  INDEX_SAVE_DEBOUNCE_MS,
  createDebouncedCoalescer,
  createSerializedTaskQueue,
} from './services/saveQueue';

type BootIssue =
  | {type: 'channel-missing'}
  | {type: 'index-read-failed'; message: string};

interface PersistentSaveError {
  message: string;
  retry: () => void;
}

export default function App() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [driveIndex, setDriveIndex] = useState<DriveIndex | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootIssue, setBootIssue] = useState<BootIssue | null>(null);
  const [bootActionBusy, setBootActionBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [saveError, setSaveError] = useState<PersistentSaveError | null>(null);

  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [inactivityModalOpen, setInactivityModalOpen] = useState(false);
  const [inactivityReminderWarning, setInactivityReminderWarning] = useState<
    string | null
  >(null);

  const [transfers, setTransfers] = useState<TransferTask[]>([]);
  const [currentTrack, setCurrentTrack] = useState<DriveFile | null>(null);
  const [playbackQueue, setPlaybackQueue] = useState<DriveFile[] | null>(null);
  const [lightboxImage, setLightboxImage] = useState<DriveFile | null>(null);
  const [sendTarget, setSendTarget] = useState<SendTelegramTarget | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Refs synced immediately so queued index commits & long uploads never read stale closures
  const sessionRef = useRef<AuthSession | null>(null);
  const driveIndexRef = useRef<DriveIndex | null>(null);
  const lastCommittedIndexRef = useRef<DriveIndex | null>(null);
  const batchHasUnrevertableRef = useRef(false);
  const saveQueueRef = useRef(createSerializedTaskQueue());
  const pendingSyncCountRef = useRef(0);
  const flushPendingIndexSaveRef = useRef<() => Promise<boolean>>(
    async () => false
  );
  const indexSaveDebouncerRef = useRef(
    createDebouncedCoalescer<boolean>(INDEX_SAVE_DEBOUNCE_MS, () =>
      flushPendingIndexSaveRef.current()
    )
  );

  const setSessionSynced = useCallback((next: AuthSession | null) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  const setDriveIndexSynced = useCallback((next: DriveIndex | null) => {
    driveIndexRef.current = next;
    setDriveIndex(next);
  }, []);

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

  // Keep Service Worker audio bridge synchronized with active (non-trashed) files
  useEffect(() => {
    if (driveIndex && session) {
      registerStreamableFiles(
        driveIndex.files.filter((f) => !isTrashedItem(f))
      );
    }
  }, [driveIndex, session]);

  const hasActiveTransfers = useMemo(
    () => transfers.some((t) => t.status === 'active' || t.status === 'queued'),
    [transfers]
  );

  // Prevent accidental F5 reload or tab close while uploads, downloads, or debounced/in-flight index.json saves are pending
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      const hasPendingSave =
        syncing ||
        pendingSyncCountRef.current > 0 ||
        saveQueueRef.current.getPendingCount() > 0 ||
        indexSaveDebouncerRef.current.hasPending();

      if (hasActiveTransfers || hasPendingSave) {
        event.preventDefault();
        event.returnValue = '';
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [hasActiveTransfers, syncing]);

  useEffect(() => {
    const debouncer = indexSaveDebouncerRef.current;
    return () => {
      debouncer.cancel();
    };
  }, []);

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

  const loadIndexOrReportBootIssue = useCallback(
    async (
      activeSession: AuthSession,
      options?: {forceDialogSearch?: boolean}
    ): Promise<boolean> => {
      try {
        const remoteIndex = hydrateIndexWithGuard(
          await loadDriveIndexFromTelegram(options)
        );
        setSessionSynced(activeSession);
        lastCommittedIndexRef.current = remoteIndex;
        setDriveIndexSynced(remoteIndex);
        setBootIssue(null);
        setSaveError(null);
        return true;
      } catch (err) {
        if (err instanceof StorageChannelNotFoundError) {
          setSessionSynced(activeSession);
          setDriveIndexSynced(null);
          setBootIssue({type: 'channel-missing'});
          return false;
        }
        if (err instanceof IndexReadError) {
          setSessionSynced(activeSession);
          setDriveIndexSynced(null);
          setBootIssue({
            type: 'index-read-failed',
            message: err.message,
          });
          return false;
        }
        throw err;
      }
    },
    [hydrateIndexWithGuard, setDriveIndexSynced, setSessionSynced]
  );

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
        if (!active) return;
        await loadIndexOrReportBootIssue(saved);
      } catch (err) {
        await disconnectTelegramClient();
        await clearPersistentSessionOnly();
        if (active) {
          setSessionSynced(null);
          setDriveIndexSynced(null);
          setBootIssue(null);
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
  }, [
    loadIndexOrReportBootIssue,
    setDriveIndexSynced,
    setSessionSynced,
    showToast,
  ]);

  const retryPersistCurrentIndex = useCallback(async (): Promise<boolean> => {
    indexSaveDebouncerRef.current.cancel();
    batchHasUnrevertableRef.current = false;

    return saveQueueRef.current.enqueue(async () => {
      if (!sessionRef.current || !driveIndexRef.current) return false;
      pendingSyncCountRef.current += 1;
      setSyncing(true);
      try {
        const latestSnapshot = driveIndexRef.current;
        const mergedRemote = await saveDriveIndexToTelegram(latestSnapshot);
        lastCommittedIndexRef.current = mergedRemote;
        if (
          indexSaveDebouncerRef.current.hasScheduledTimer() &&
          driveIndexRef.current &&
          driveIndexRef.current !== latestSnapshot
        ) {
          setDriveIndexSynced(
            mergeDriveIndices(driveIndexRef.current, mergedRemote)
          );
        } else {
          setDriveIndexSynced(mergedRemote);
        }
        setSaveError(null);
        showToast('Índice salvo no Telegram com sucesso.');
        return true;
      } catch (err) {
        const message =
          err instanceof Error
            ? `Falha ao salvar index.json no Telegram: ${err.message}`
            : 'Falha ao salvar index.json no Telegram.';
        setSaveError({
          message,
          retry: () => {
            void retryPersistCurrentIndex();
          },
        });
        return false;
      } finally {
        pendingSyncCountRef.current = Math.max(
          0,
          pendingSyncCountRef.current - 1
        );
        if (
          pendingSyncCountRef.current === 0 &&
          !indexSaveDebouncerRef.current.hasScheduledTimer()
        ) {
          setSyncing(false);
        }
      }
    });
  }, [setDriveIndexSynced, showToast]);

  flushPendingIndexSaveRef.current = async (): Promise<boolean> => {
    const batchUnrevertable = batchHasUnrevertableRef.current;
    batchHasUnrevertableRef.current = false;

    return saveQueueRef.current.enqueue(async () => {
      const activeSession = sessionRef.current;
      const snapshotToSave = driveIndexRef.current;
      const fallbackIndex = lastCommittedIndexRef.current;
      if (!activeSession || !snapshotToSave) return false;

      pendingSyncCountRef.current += 1;
      setSyncing(true);
      try {
        const mergedRemote = await saveDriveIndexToTelegram(snapshotToSave);
        lastCommittedIndexRef.current = mergedRemote;
        if (
          indexSaveDebouncerRef.current.hasScheduledTimer() &&
          driveIndexRef.current &&
          driveIndexRef.current !== snapshotToSave
        ) {
          setDriveIndexSynced(
            mergeDriveIndices(driveIndexRef.current, mergedRemote)
          );
        } else {
          setDriveIndexSynced(mergedRemote);
        }
        setSaveError(null);
        return true;
      } catch (err) {
        const message =
          err instanceof Error
            ? `Falha ao salvar index.json no Telegram: ${err.message}`
            : 'Falha ao salvar alterações no Telegram.';
        const hasNewerQueuedEdits =
          indexSaveDebouncerRef.current.hasScheduledTimer();

        if (!batchUnrevertable && !hasNewerQueuedEdits && fallbackIndex) {
          setDriveIndexSynced(fallbackIndex);
          setSaveError({
            message: `${message} A alteração local foi revertida para proteger seu índice.`,
            retry: () => {
              setDriveIndexSynced(snapshotToSave);
              void retryPersistCurrentIndex();
            },
          });
        } else {
          setSaveError({
            message: `${message} Os arquivos enviados continuam no canal — salve o índice novamente para registrá-los.`,
            retry: () => {
              void retryPersistCurrentIndex();
            },
          });
        }
        return false;
      } finally {
        pendingSyncCountRef.current = Math.max(
          0,
          pendingSyncCountRef.current - 1
        );
        if (
          pendingSyncCountRef.current === 0 &&
          !indexSaveDebouncerRef.current.hasScheduledTimer()
        ) {
          setSyncing(false);
        }
      }
    });
  };

  /**
   * Debounced & serialized index commit pipeline:
   * - Applies optimistic state immediately to driveIndexRef.current & React UI.
   * - Coalesces rapid mutations within 2.5 seconds into a single Telegram index save
   *   (using editMessage in-place) to avoid FLOOD_WAIT rate limits.
   * - On failure: shows a persistent top error banner with retry action and reverts optimistic state
   *   for non-upload mutations (uploads keep entries in memory so retry saves them safely).
   */
  const commitIndexChange = useCallback(
    async (
      updater: (prev: DriveIndex) => DriveIndex,
      options?: {revertOnFailure?: boolean}
    ): Promise<boolean> => {
      const activeSession = sessionRef.current;
      const baseIndex = driveIndexRef.current;
      if (!activeSession || !baseIndex) return false;

      const revertOnFailure = options?.revertOnFailure ?? true;
      if (!revertOnFailure) {
        batchHasUnrevertableRef.current = true;
      }

      const optimistic = updater(baseIndex);
      setDriveIndexSynced(optimistic);
      setSyncing(true);

      return indexSaveDebouncerRef.current.schedule();
    },
    [setDriveIndexSynced]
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
    setSessionSynced(newSession);
    setBooting(true);
    try {
      const loaded = await loadIndexOrReportBootIssue(newSession);
      if (loaded) {
        showToast(`Conectado ao canal ${STORAGE_CHANNEL_TITLE} com sucesso.`);
      }
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : 'Erro ao carregar índice do Telegram.'
      );
      await disconnectTelegramClient();
      await clearPersistentSessionOnly();
      setSessionSynced(null);
      setDriveIndexSynced(null);
      setBootIssue(null);
    } finally {
      setBooting(false);
    }
  };

  const handleRetryChannelSearch = async () => {
    const activeSession = sessionRef.current;
    if (!activeSession) return;
    setBootActionBusy(true);
    try {
      const loaded = await loadIndexOrReportBootIssue(activeSession, {
        forceDialogSearch: true,
      });
      if (loaded) {
        showToast(`Canal ${STORAGE_CHANNEL_TITLE} localizado com sucesso.`);
      } else {
        showToast(
          `Canal ${STORAGE_CHANNEL_TITLE} ainda não encontrado nos chats ativos ou arquivados.`
        );
      }
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : 'Erro ao buscar canal no Telegram.'
      );
    } finally {
      setBootActionBusy(false);
    }
  };

  const handleConfirmCreateChannel = async () => {
    const activeSession = sessionRef.current;
    if (!activeSession) return;
    setBootActionBusy(true);
    try {
      await createNewStorageChannel();
      const loaded = await loadIndexOrReportBootIssue(activeSession);
      if (loaded) {
        showToast(`Novo canal ${STORAGE_CHANNEL_TITLE} criado com sucesso.`);
      }
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : `Erro ao criar canal ${STORAGE_CHANNEL_TITLE}.`
      );
    } finally {
      setBootActionBusy(false);
    }
  };

  const handleRetryReadIndex = async () => {
    const activeSession = sessionRef.current;
    if (!activeSession) return;
    setBootActionBusy(true);
    try {
      const loaded = await loadIndexOrReportBootIssue(activeSession);
      if (loaded) {
        showToast('Índice carregado com sucesso.');
      }
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : 'Falha ao tentar ler o índice novamente.'
      );
    } finally {
      setBootActionBusy(false);
    }
  };

  const handleLogout = async () => {
    indexSaveDebouncerRef.current.cancel();
    batchHasUnrevertableRef.current = false;
    lastCommittedIndexRef.current = null;
    setSyncing(false);
    await disconnectTelegramClient();
    await clearPersistentSessionOnly();
    setSessionSynced(null);
    setDriveIndexSynced(null);
    setBootIssue(null);
    setSaveError(null);
    setCurrentTrack(null);
    setPlaybackQueue(null);
    setLightboxImage(null);
    setTransfers([]);
    setSettingsOpen(false);
    setInactivityModalOpen(false);
    setInactivityReminderWarning(null);
    setCurrentFolderId(null);
    setQuickFilter('all');
    setSearchQuery('');
    showToast('Sessão encerrada. Suas chaves API foram mantidas para reconexão.');
  };

  const handleNavigateHome = useCallback(() => {
    setCurrentFolderId(null);
    setQuickFilter('all');
    setSearchQuery('');
  }, []);

  const handleCreateFolder = (name: string, parentId: string | null) => {
    const nowIso = new Date().toISOString();
    const newFolder: DriveFolder = {
      id: `folder-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      parentId,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    void commitIndexChange((prev) => ({
      ...prev,
      lastActivityAt: nowIso,
      folders: [...prev.folders, newFolder],
    })).then((ok) => {
      if (ok) showToast(`Pasta "${name}" criada.`);
    });
  };

  const handleRenameFolder = (folderId: string, newName: string) => {
    const nowIso = new Date().toISOString();
    void commitIndexChange((prev) => ({
      ...prev,
      lastActivityAt: nowIso,
      folders: prev.folders.map((f) =>
        f.id === folderId ? {...f, name: newName, updatedAt: nowIso} : f
      ),
    })).then((ok) => {
      if (ok) showToast(`Pasta renomeada para "${newName}".`);
    });
  };

  const handleMoveFolder = (
    folderId: string,
    targetParentId: string | null
  ) => {
    const current = driveIndexRef.current;
    if (!current) return;
    if (isDescendantFolder(targetParentId, folderId, current.folders)) {
      showToast('Não é possível mover uma pasta para dentro dela mesma.');
      return;
    }
    const nowIso = new Date().toISOString();
    void commitIndexChange((prev) => ({
      ...prev,
      lastActivityAt: nowIso,
      folders: prev.folders.map((f) =>
        f.id === folderId
          ? {...f, parentId: targetParentId, updatedAt: nowIso}
          : f
      ),
    })).then((ok) => {
      if (ok) showToast('Pasta movida com sucesso.');
    });
  };

  // Soft-delete: moves folder subtree to 30-day Lixeira WITHOUT deleting Telegram messages yet
  const handleSoftDeleteFolder = (folderId: string) => {
    const current = driveIndexRef.current;
    if (!current || !sessionRef.current) return;
    const subtreeIds = collectSubtreeFolderIds(folderId, current.folders);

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

    const nowIso = new Date().toISOString();
    void commitIndexChange((prev) =>
      softDeleteFolder(prev, folderId, nowIso)
    ).then((ok) => {
      if (ok) showToast('Pasta movida para a Lixeira (30 dias).');
    });
  };

  const handleRestoreFolder = (folderId: string) => {
    const nowIso = new Date().toISOString();
    void commitIndexChange((prev) =>
      restoreFolder(prev, folderId, nowIso)
    ).then((ok) => {
      if (ok) showToast('Pasta restaurada da Lixeira.');
    });
  };

  // Permanent delete: writes tombstones first, then revokes Telegram messages ONLY after index save succeeds
  const handlePermanentDeleteFolder = (folderId: string) => {
    const nowIso = new Date().toISOString();
    let messageIdsToDelete: number[] = [];

    void commitIndexChange((prev) => {
      const result = permanentlyDeleteFolder(prev, folderId, nowIso);
      messageIdsToDelete = result.messageIdsToDelete;
      return result.nextIndex;
    }).then(async (ok) => {
      if (!ok) return;
      if (messageIdsToDelete.length > 0) {
        try {
          await deleteTelegramFileMessages(messageIdsToDelete);
        } catch {
          showToast(
            'Pasta removida do índice, mas algumas mensagens no Telegram não puderam ser apagadas.'
          );
          return;
        }
      }
      showToast('Pasta excluída permanentemente.');
    });
  };

  const handleRenameFile = (fileId: string, newName: string) => {
    const nowIso = new Date().toISOString();
    void commitIndexChange((prev) => ({
      ...prev,
      lastActivityAt: nowIso,
      files: prev.files.map((f) =>
        f.id === fileId ? {...f, name: newName, updatedAt: nowIso} : f
      ),
    })).then((ok) => {
      if (ok) {
        if (currentTrack?.id === fileId) {
          setCurrentTrack((prev) => (prev ? {...prev, name: newName} : null));
        }
        showToast(`Arquivo renomeado para "${newName}".`);
      }
    });
  };

  const handleMoveFile = (fileId: string, targetFolderId: string | null) => {
    const nowIso = new Date().toISOString();
    void commitIndexChange((prev) => ({
      ...prev,
      lastActivityAt: nowIso,
      files: prev.files.map((f) =>
        f.id === fileId
          ? {...f, folderId: targetFolderId, updatedAt: nowIso}
          : f
      ),
    })).then((ok) => {
      if (ok) showToast('Arquivo movido com sucesso.');
    });
  };

  // Soft-delete: moves file to 30-day Lixeira WITHOUT deleting Telegram messages yet
  const handleSoftDeleteFile = (fileId: string) => {
    if (!driveIndexRef.current || !sessionRef.current) return;
    if (currentTrack?.id === fileId) {
      setCurrentTrack(null);
    }
    const nowIso = new Date().toISOString();
    void commitIndexChange((prev) => softDeleteFile(prev, fileId, nowIso)).then(
      (ok) => {
        if (ok) showToast('Arquivo movido para a Lixeira (30 dias).');
      }
    );
  };

  const handleRestoreFile = (fileId: string) => {
    const nowIso = new Date().toISOString();
    void commitIndexChange((prev) => restoreFile(prev, fileId, nowIso)).then(
      (ok) => {
        if (ok) showToast('Arquivo restaurado da Lixeira.');
      }
    );
  };

  // Permanent delete: writes tombstone first, then revokes Telegram messages ONLY after index save succeeds
  const handlePermanentDeleteFile = (fileId: string) => {
    const nowIso = new Date().toISOString();
    let messageIdsToDelete: number[] = [];

    void commitIndexChange((prev) => {
      const result = permanentlyDeleteFile(prev, fileId, nowIso);
      messageIdsToDelete = result.messageIdsToDelete;
      return result.nextIndex;
    }).then(async (ok) => {
      if (!ok) return;
      if (messageIdsToDelete.length > 0) {
        try {
          await deleteTelegramFileMessages(messageIdsToDelete);
        } catch {
          showToast(
            'Arquivo removido do índice, mas a mensagem no Telegram não pôde ser apagada.'
          );
          return;
        }
      }
      showToast('Arquivo excluído permanentemente.');
    });
  };

  const handleEmptyTrash = () => {
    const nowIso = new Date().toISOString();
    let messageIdsToDelete: number[] = [];

    void commitIndexChange((prev) => {
      const result = emptyTrash(prev, nowIso);
      messageIdsToDelete = result.messageIdsToDelete;
      return result.nextIndex;
    }).then(async (ok) => {
      if (!ok) return;
      if (messageIdsToDelete.length > 0) {
        try {
          await deleteTelegramFileMessages(messageIdsToDelete);
        } catch {
          showToast(
            'Lixeira esvaziada no índice, mas algumas mensagens no Telegram não puderam ser apagadas.'
          );
          return;
        }
      }
      showToast('Lixeira esvaziada permanentemente.');
    });
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const activeSession = sessionRef.current;
    const startIndex = driveIndexRef.current;
    if (!activeSession || !startIndex) return;
    const filesArray = Array.from(fileList);
    if (filesArray.length === 0) return;

    const targetFolderId = quickFilter === 'all' ? currentFolderId : null;
    const folderPath = getFolderPath(targetFolderId, startIndex.folders);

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

    const uploadedNames: string[] = [];
    let lastSavePromise: Promise<boolean> | null = null;

    for (const {file, taskId} of queuedItems) {
      let uploaded: DriveFile;
      try {
        uploaded = await uploadFileToDrive({
          file,
          folderId: targetFolderId,
          folderPath,
          taskId,
          uploadChunkToTelegram: uploadChunkBlobToTelegram,
          deleteUploadedChunks: deleteTelegramFileMessages,
          onTaskUpdate: upsertTransfer,
        });
      } catch (err) {
        showToast(
          err instanceof Error
            ? `Erro no envio de ${file.name}: ${err.message}`
            : `Falha ao enviar ${file.name}.`
        );
        continue;
      }

      // Immediately mark this transfer completed so the active counter ("em andamento") decrements right away
      setTransfers((prev) =>
        prev.map((t) =>
          t.id === taskId
            ? {
                ...t,
                status: 'completed',
                transferredBytes: Math.max(1, t.totalBytes),
                speedBps: 0,
              }
            : t
        )
      );

      // Register THIS individual file in driveIndex immediately and schedule a debounced Telegram save
      // (rapid multi-file batches coalesce into a single editMessage; slow uploads save 2.5s after each file)
      uploadedNames.push(uploaded.name);
      lastSavePromise = commitIndexChange(
        (prev) => {
          if (prev.files.some((f) => f.id === uploaded.id)) {
            return prev;
          }
          const folderStillActive =
            targetFolderId !== null &&
            prev.folders.some(
              (folder) => folder.id === targetFolderId && !isTrashedItem(folder)
            );
          const resolvedEntry: DriveFile = {
            ...uploaded,
            folderId: folderStillActive ? targetFolderId : null,
          };
          return {
            ...prev,
            lastActivityAt: new Date().toISOString(),
            files: [...prev.files, resolvedEntry],
          };
        },
        {revertOnFailure: false}
      );
    }

    if (lastSavePromise) {
      const saved = await lastSavePromise;
      if (saved && uploadedNames.length > 0) {
        showToast(
          uploadedNames.length === 1
            ? `"${uploadedNames[0]}" enviado sem compressão.`
            : `${uploadedNames.length} arquivos enviados sem compressão.`
        );
      }
    }
  };

  const handleDownloadFile = async (file: DriveFile) => {
    if (!sessionRef.current) return;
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
    indexSaveDebouncerRef.current.cancel();
    batchHasUnrevertableRef.current = false;
    await saveQueueRef.current.enqueue(async () => {
      const current = driveIndexRef.current;
      if (!sessionRef.current || !current) return;
      const guard = resolveGuardConfig(current, loadLocalGuardConfig());
      const rebuilt = await rebuildIndexFromTelegramHistory({
        lastConfirmedAt: guard.lastConfirmedAt,
        checkInIntervalDays: guard.checkInIntervalDays,
        scheduledReminderMsgId: guard.scheduledReminderMsgId,
      });
      lastCommittedIndexRef.current = rebuilt;
      setDriveIndexSynced(rebuilt);
      setSaveError(null);
      setCurrentFolderId(null);
      setQuickFilter('all');
      setSearchQuery('');
    });
  };

  const handleSelectCheckInInterval = useCallback(
    (intervalDays: CheckInIntervalDays) => {
      const current = driveIndexRef.current;
      if (!current) return;
      const resolved = resolveGuardConfig(current, loadLocalGuardConfig());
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
    [commitIndexChange]
  );

  const handleConfirmActivity = async (intervalDays: CheckInIntervalDays) => {
    const current = driveIndexRef.current;
    if (!sessionRef.current || !current) return;
    const nowIso = new Date().toISOString();
    const nextCheckInDate = computeNextCheckInDate(nowIso, intervalDays);

    let scheduledMsgId: number | null = null;
    let scheduleFailureDetail: string | null = null;

    try {
      scheduledMsgId = await rescheduleTelegramInactivityReminder(
        nextCheckInDate,
        current.scheduledReminderMsgId
      );
    } catch (err) {
      scheduleFailureDetail =
        err instanceof Error ? err.message : 'erro inesperado no Telegram';
    }

    // Always persist lastConfirmedAt & interval even if Telegram scheduling failed
    saveLocalGuardConfig({
      lastConfirmedAt: nowIso,
      checkInIntervalDays: intervalDays,
      scheduledReminderMsgId: scheduledMsgId,
    });

    const saved = await commitIndexChange((prev) => ({
      ...prev,
      lastActivityAt: nowIso,
      lastConfirmedAt: nowIso,
      checkInIntervalDays: intervalDays,
      scheduledReminderMsgId: scheduledMsgId,
    }));

    await scheduleCapacitorInactivityNotification(nextCheckInDate, intervalDays);

    if (scheduleFailureDetail) {
      setInactivityReminderWarning(
        `Check-in salvo no NinjaDrive (${
          saved ? 'índice e dispositivo' : 'dispositivo local'
        }), mas o lembrete agendado nas Mensagens Salvas do Telegram falhou (${scheduleFailureDetail}).`
      );
      showToast(
        'Check-in salvo, mas houve falha ao agendar o lembrete no Telegram.'
      );
      return;
    }

    setInactivityReminderWarning(null);
    if (saved) {
      setInactivityModalOpen(false);
      showToast('Atividade confirmada! Próxima cobrança agendada no Telegram.');
    }
  };

  const handleRetryScheduleReminder = async (
    intervalDays: CheckInIntervalDays
  ) => {
    const current = driveIndexRef.current;
    if (!sessionRef.current || !current) return;

    const resolved = resolveGuardConfig(current, loadLocalGuardConfig());
    const nextCheckInDate = computeNextCheckInDate(
      resolved.lastConfirmedAt,
      intervalDays
    );

    const scheduledMsgId = await rescheduleTelegramInactivityReminder(
      nextCheckInDate,
      resolved.scheduledReminderMsgId
    );

    saveLocalGuardConfig({
      lastConfirmedAt: resolved.lastConfirmedAt,
      checkInIntervalDays: intervalDays,
      scheduledReminderMsgId: scheduledMsgId,
    });

    const saved = await commitIndexChange((prev) => ({
      ...prev,
      checkInIntervalDays: intervalDays,
      scheduledReminderMsgId: scheduledMsgId,
    }));

    await scheduleCapacitorInactivityNotification(nextCheckInDate, intervalDays);
    setInactivityReminderWarning(null);
    if (saved) {
      showToast('Lembrete agendado no Telegram com sucesso!');
    }
  };

  const handleTestInactivityAlert = async (
    intervalDays: CheckInIntervalDays
  ) => {
    if (!sessionRef.current || !driveIndexRef.current) return;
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
    const activeFiles = driveIndex.files.filter((f) => !isTrashedItem(f));
    if (playbackQueue && playbackQueue.length > 0) {
      const byId = new Map(activeFiles.map((f) => [f.id, f]));
      const synced = playbackQueue
        .map((item) => byId.get(item.id))
        .filter((f): f is DriveFile => f !== undefined && isAudioFile(f));
      if (synced.some((f) => f.id === currentTrack.id)) {
        return synced;
      }
    }
    const sameFolder = activeFiles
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

  // Blocking Safe-Boot Screen: Missing Storage Channel (never auto-creates)
  if (session && bootIssue?.type === 'channel-missing') {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[#0B0F17] px-4 py-6 text-slate-100">
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="channel-missing-title"
          className="w-full max-w-md rounded-2xl border border-[#1F2A3D] bg-[#111827] p-6 shadow-2xl"
        >
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-500/35 bg-amber-500/15 text-amber-400">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h1
                id="channel-missing-title"
                className="font-display text-base font-semibold text-slate-100"
              >
                Canal de armazenamento não encontrado
              </h1>
              <p className="text-xs text-slate-400">{session.userLabel}</p>
            </div>
          </div>

          <p className="mt-4 text-xs leading-relaxed text-slate-300">
            Nenhum canal{' '}
            <span className="font-mono text-slate-100">
              {STORAGE_CHANNEL_TITLE}
            </span>{' '}
            encontrado. Deseja criar um novo agora?
          </p>
          <p className="mt-2 text-xs leading-relaxed text-slate-400">
            Se você já usa o NinjaDrive nesta conta, tente buscar novamente nos
            seus chats ativos e arquivados antes de criar um novo canal, para
            evitar duplicidade.
          </p>

          <div className="mt-6 flex flex-col gap-2.5">
            <button
              type="button"
              disabled={bootActionBusy}
              onClick={() => void handleRetryChannelSearch()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-sky-500 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50 transition-colors"
            >
              <RefreshCw
                className={`h-4 w-4 ${bootActionBusy ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Tentar buscar novamente</span>
            </button>

            <button
              type="button"
              disabled={bootActionBusy}
              onClick={() => void handleConfirmCreateChannel()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-[#1F2A3D] bg-[#161F30] px-4 py-2.5 text-xs font-medium text-slate-100 hover:bg-slate-800 disabled:opacity-50 transition-colors"
            >
              <FolderPlus className="h-4 w-4 text-sky-400" aria-hidden="true" />
              <span>Criar novo canal</span>
            </button>

            <button
              type="button"
              disabled={bootActionBusy}
              onClick={() => void handleLogout()}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/10 transition-colors"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Sair da conta</span>
            </button>
          </div>
        </div>

        {toastMessage && (
          <div
            role="status"
            className="fixed left-1/2 top-4 z-50 w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 rounded-lg border border-sky-500/35 bg-[#161F30] px-4 py-2.5 text-center text-xs font-medium text-slate-100 shadow-xl"
          >
            {toastMessage}
          </div>
        )}
      </div>
    );
  }

  // Blocking Fail-Safe Screen: Pinned index.json exists but failed download/parse (never falls back to empty)
  if (session && bootIssue?.type === 'index-read-failed') {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[#0B0F17] px-4 py-6 text-slate-100">
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="index-read-failed-title"
          className="w-full max-w-md rounded-2xl border border-rose-500/35 bg-[#111827] p-6 shadow-2xl"
        >
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-rose-500/35 bg-rose-500/15 text-rose-400">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h1
                id="index-read-failed-title"
                className="font-display text-base font-semibold text-rose-200"
              >
                Falha ao ler o índice no Telegram — nenhum dado foi alterado
              </h1>
              <p className="text-xs text-slate-400">{session.userLabel}</p>
            </div>
          </div>

          <p className="mt-4 rounded-lg border border-[#1F2A3D] bg-[#0B0F17] px-3.5 py-2.5 text-xs leading-relaxed text-slate-300">
            {bootIssue.message}
          </p>
          <p className="mt-2.5 text-xs leading-relaxed text-slate-400">
            Para proteger seus arquivos, o NinjaDrive não criou um índice vazio
            nem sobrescreveu o{' '}
            <span className="font-mono text-slate-300">index.json</span> fixado.
            Verifique sua conexão e tente novamente.
          </p>

          <div className="mt-6 flex flex-col gap-2.5">
            <button
              type="button"
              disabled={bootActionBusy}
              onClick={() => void handleRetryReadIndex()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-sky-500 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50 transition-colors"
            >
              <RefreshCw
                className={`h-4 w-4 ${bootActionBusy ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Tentar novamente</span>
            </button>

            <button
              type="button"
              disabled={bootActionBusy}
              onClick={() => void handleLogout()}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/10 transition-colors"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Sair da conta</span>
            </button>
          </div>
        </div>

        {toastMessage && (
          <div
            role="status"
            className="fixed left-1/2 top-4 z-50 w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 rounded-lg border border-sky-500/35 bg-[#161F30] px-4 py-2.5 text-center text-xs font-medium text-slate-100 shadow-xl"
          >
            {toastMessage}
          </div>
        )}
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

  const activeFolderCount = driveIndex.folders.filter(
    (f) => !isTrashedItem(f)
  ).length;
  const activeFileCount = driveIndex.files.filter(
    (f) => !isTrashedItem(f)
  ).length;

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
          onNavigateHome={handleNavigateHome}
          onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
          onCloseMobile={() => setMobileSidebarOpen(false)}
          onOpenSettings={() => setSettingsOpen(true)}
          onLogout={() => void handleLogout()}
        />

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* Top Workspace Header — Clean title on left and Inactivity status pill on right */}
          <header className="flex items-center justify-between gap-2 border-b border-[#1F2A3D] bg-[#0B0F17] px-3 py-2.5 sm:px-6 sm:py-3">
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
                  <RefreshCw
                    className="h-3 w-3 animate-spin"
                    aria-hidden="true"
                  />
                  <span>Sincronizando...</span>
                </span>
              )}
            </div>

            {/* Right: Compact Clickable Inactivity Status Pill */}
            <div className="flex items-center justify-end min-w-0 shrink-0">
              <InactivityBadge
                status={inactivityStatus}
                onClick={() => setInactivityModalOpen(true)}
              />
            </div>
          </header>

          {/* Persistent Index Save Error Banner (never auto-dismisses) */}
          {saveError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 border-b border-rose-500/40 bg-rose-500/15 px-4 py-2.5 sm:px-6 text-xs text-rose-100"
            >
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle
                  className="h-4 w-4 shrink-0 text-rose-400"
                  aria-hidden="true"
                />
                <span className="leading-snug">{saveError.message}</span>
              </div>
              <button
                type="button"
                disabled={syncing}
                onClick={saveError.retry}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Tentar salvar índice novamente</span>
              </button>
            </div>
          )}

          {/* File Explorer Viewport */}
          <FileExplorer
            folders={driveIndex.folders}
            files={driveIndex.files}
            currentFolderId={currentFolderId}
            quickFilter={quickFilter}
            searchQuery={searchQuery}
            activeAudioId={currentTrack?.id || null}
            onNavigateFolder={setCurrentFolderId}
            onClearFilter={() => setQuickFilter('all')}
            onSearchQueryChange={setSearchQuery}
            onCreateFolder={handleCreateFolder}
            onRenameFolder={handleRenameFolder}
            onMoveFolder={handleMoveFolder}
            onDeleteFolder={handleSoftDeleteFolder}
            onRestoreFolder={handleRestoreFolder}
            onPermanentDeleteFolder={handlePermanentDeleteFolder}
            onUploadFiles={(list) => void handleUploadFiles(list)}
            onPlayAudio={handlePlayAudio}
            onPreviewImage={(file) => setLightboxImage(file)}
            onDownloadFile={(file) => void handleDownloadFile(file)}
            onRenameFile={handleRenameFile}
            onMoveFile={handleMoveFile}
            onDeleteFile={handleSoftDeleteFile}
            onRestoreFile={handleRestoreFile}
            onPermanentDeleteFile={handlePermanentDeleteFile}
            onEmptyTrash={handleEmptyTrash}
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
        reminderWarning={inactivityReminderWarning}
        onClose={() => setInactivityModalOpen(false)}
        onSelectInterval={handleSelectCheckInInterval}
        onConfirmActivity={handleConfirmActivity}
        onRetryScheduleReminder={handleRetryScheduleReminder}
        onTestAlert={handleTestInactivityAlert}
      />

      {/* Settings & Disaster Recovery Modal */}
      <SettingsModal
        isOpen={settingsOpen}
        session={session}
        folderCount={activeFolderCount}
        fileCount={activeFileCount}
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

      {/* Full-Resolution Uncompressed Image Lightbox Modal */}
      <ImageLightboxModal
        file={lightboxImage}
        onClose={() => setLightboxImage(null)}
        onDownloadFile={(file) => void handleDownloadFile(file)}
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
