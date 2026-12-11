import React, {useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  ChevronRight,
  Download,
  File,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  Image as ImageIcon,
  LayoutGrid,
  List,
  MoreVertical,
  Music,
  Pencil,
  Play,
  RotateCcw,
  Search,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  DriveFile,
  DriveFolder,
  QuickFilter,
  ViewMode,
} from '../types/drive';
import {formatBytes} from '../services/chunkTransfer';
import {
  TRASH_RETENTION_DAYS,
  getBreadcrumbs,
  getDaysInTrash,
  isAudioFile,
  isDescendantFolder,
  isExpiredInTrash,
  isImageFile,
  isTrashedItem,
  matchesQuickFilter,
} from '../services/driveIndex';

interface FileExplorerProps {
  folders: DriveFolder[];
  files: DriveFile[];
  currentFolderId: string | null;
  quickFilter: QuickFilter;
  searchQuery: string;
  activeAudioId: string | null;
  onNavigateFolder: (folderId: string | null) => void;
  onClearFilter: () => void;
  onSearchQueryChange: (query: string) => void;
  onCreateFolder: (name: string, parentId: string | null) => void;
  onRenameFolder: (folderId: string, newName: string) => void;
  onMoveFolder: (folderId: string, targetParentId: string | null) => void;
  onDeleteFolder: (folderId: string) => void;
  onRestoreFolder: (folderId: string) => void;
  onPermanentDeleteFolder: (folderId: string) => void;
  onUploadFiles: (fileList: FileList | File[]) => void;
  onPlayAudio: (file: DriveFile, queue?: DriveFile[]) => void;
  onPreviewImage: (file: DriveFile) => void;
  onDownloadFile: (file: DriveFile) => void;
  onRenameFile: (fileId: string, newName: string) => void;
  onMoveFile: (fileId: string, targetFolderId: string | null) => void;
  onDeleteFile: (fileId: string) => void;
  onRestoreFile: (fileId: string) => void;
  onPermanentDeleteFile: (fileId: string) => void;
  onEmptyTrash: () => void;
  onSendFolderToTelegram: (folder: DriveFolder) => void;
  onSendFileToTelegram: (file: DriveFile) => void;
}

type ModalState =
  | {type: 'none'}
  | {type: 'new-folder'}
  | {type: 'rename'; kind: 'folder' | 'file'; id: string; currentName: string}
  | {type: 'move'; kind: 'folder' | 'file'; id: string; currentName: string; currentParentId: string | null}
  | {type: 'delete'; kind: 'folder' | 'file'; id: string; name: string}
  | {type: 'permanent-delete'; kind: 'folder' | 'file'; id: string; name: string}
  | {type: 'empty-trash'}
  | {type: 'preview'; file: DriveFile};

function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

function formatTrashAge(trashedAt?: string): string {
  const days = getDaysInTrash(trashedAt);
  if (days <= 0) return 'Na lixeira hoje';
  if (days === 1) return 'Na lixeira há 1 dia';
  return `Na lixeira há ${days} dias`;
}

function getFileTypeLabel(file: DriveFile): string {
  const ext = file.name.split('.').pop()?.toUpperCase();
  if (ext && ext.length <= 5) return ext;
  if (isAudioFile(file)) return 'Áudio';
  if (isImageFile(file)) return 'Imagem';
  return 'Arquivo';
}

export const FileExplorer: React.FC<FileExplorerProps> = ({
  folders,
  files,
  currentFolderId,
  quickFilter,
  searchQuery,
  activeAudioId,
  onNavigateFolder,
  onClearFilter,
  onSearchQueryChange,
  onCreateFolder,
  onRenameFolder,
  onMoveFolder,
  onDeleteFolder,
  onRestoreFolder,
  onPermanentDeleteFolder,
  onUploadFiles,
  onPlayAudio,
  onPreviewImage,
  onDownloadFile,
  onRenameFile,
  onMoveFile,
  onDeleteFile,
  onRestoreFile,
  onPermanentDeleteFile,
  onEmptyTrash,
  onSendFolderToTelegram,
  onSendFileToTelegram,
}) => {
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [isDragging, setIsDragging] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalState>({type: 'none'});
  const [inputValue, setInputValue] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [moveTargetId, setMoveTargetId] = useState<string>('__root__');
  const [brokenImages, setBrokenImages] = useState<Set<string>>(() => new Set());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isTrashView = quickFilter === 'trash';

  const activeFolders = useMemo(
    () => folders.filter((f) => !isTrashedItem(f)),
    [folders]
  );

  const trashedFolderIds = useMemo(
    () => new Set(folders.filter((f) => isTrashedItem(f)).map((f) => f.id)),
    [folders]
  );

  const breadcrumbs = useMemo(
    () => getBreadcrumbs(currentFolderId, activeFolders),
    [currentFolderId, activeFolders]
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const visibleFolders = useMemo(() => {
    if (isTrashView) {
      const topTrashed = folders.filter(
        (f) =>
          isTrashedItem(f) &&
          !(f.parentId && trashedFolderIds.has(f.parentId)) &&
          (!normalizedQuery || f.name.toLowerCase().includes(normalizedQuery))
      );
      return [...topTrashed].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    }

    // When a media-type quick filter is active (Músicas, Fotos, Documentos), show matching files directly
    if (quickFilter !== 'all' && !normalizedQuery) {
      return [];
    }
    const base = normalizedQuery
      ? activeFolders.filter((f) =>
          f.name.toLowerCase().includes(normalizedQuery)
        )
      : activeFolders.filter((f) => (f.parentId ?? null) === currentFolderId);

    return [...base].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [
    folders,
    activeFolders,
    trashedFolderIds,
    currentFolderId,
    quickFilter,
    isTrashView,
    normalizedQuery,
  ]);

  const visibleFiles = useMemo(() => {
    if (isTrashView) {
      const standaloneTrashed = files.filter(
        (f) =>
          isTrashedItem(f) &&
          !(f.folderId && trashedFolderIds.has(f.folderId)) &&
          (!normalizedQuery || f.name.toLowerCase().includes(normalizedQuery))
      );
      return [...standaloneTrashed].sort((a, b) =>
        a.name.localeCompare(b.name, 'pt-BR')
      );
    }

    let base = files.filter((f) => !isTrashedItem(f));
    if (normalizedQuery) {
      base = base.filter(
        (f) =>
          f.name.toLowerCase().includes(normalizedQuery) &&
          matchesQuickFilter(f, quickFilter)
      );
    } else if (quickFilter !== 'all') {
      base = base.filter((f) => matchesQuickFilter(f, quickFilter));
    } else {
      base = base.filter((f) => (f.folderId ?? null) === currentFolderId);
    }
    return [...base].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [
    files,
    trashedFolderIds,
    currentFolderId,
    quickFilter,
    isTrashView,
    normalizedQuery,
  ]);

  const totalTrashCount = useMemo(() => {
    const topFolders = folders.filter(
      (f) =>
        isTrashedItem(f) && !(f.parentId && trashedFolderIds.has(f.parentId))
    ).length;
    const standaloneFiles = files.filter(
      (f) =>
        isTrashedItem(f) && !(f.folderId && trashedFolderIds.has(f.folderId))
    ).length;
    return topFolders + standaloneFiles;
  }, [folders, files, trashedFolderIds]);

  const expiredTrashCount = useMemo(() => {
    const expiredFolders = folders.filter(
      (f) =>
        isTrashedItem(f) &&
        !(f.parentId && trashedFolderIds.has(f.parentId)) &&
        isExpiredInTrash(f.trashedAt)
    ).length;
    const expiredFiles = files.filter(
      (f) =>
        isTrashedItem(f) &&
        !(f.folderId && trashedFolderIds.has(f.folderId)) &&
        isExpiredInTrash(f.trashedAt)
    ).length;
    return expiredFolders + expiredFiles;
  }, [folders, files, trashedFolderIds]);

  const currentFolderAudioFiles = useMemo(
    () =>
      isTrashView ? [] : visibleFiles.filter((file) => isAudioFile(file)),
    [visibleFiles, isTrashView]
  );

  const folderItemCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const f of folders) {
      if (!f.parentId) continue;
      if (isTrashView ? isTrashedItem(f) : !isTrashedItem(f)) {
        counts.set(f.parentId, (counts.get(f.parentId) || 0) + 1);
      }
    }
    for (const file of files) {
      if (!file.folderId) continue;
      if (isTrashView ? isTrashedItem(file) : !isTrashedItem(file)) {
        counts.set(file.folderId, (counts.get(file.folderId) || 0) + 1);
      }
    }
    return counts;
  }, [folders, files, isTrashView]);

  const filterTitleMap: Record<QuickFilter, string> = {
    all: 'Meu Drive',
    audio: 'Músicas',
    photos: 'Fotos',
    documents: 'Documentos',
    trash: 'Lixeira',
  };

  const openNewFolderModal = () => {
    setInputValue('');
    setInputError(null);
    setModal({type: 'new-folder'});
  };

  const openRenameModal = (
    kind: 'folder' | 'file',
    id: string,
    currentName: string
  ) => {
    setOpenMenuId(null);
    setInputValue(currentName);
    setInputError(null);
    setModal({type: 'rename', kind, id, currentName});
  };

  const openMoveModal = (
    kind: 'folder' | 'file',
    id: string,
    currentName: string,
    currentParentId: string | null
  ) => {
    setOpenMenuId(null);
    setMoveTargetId(currentParentId ?? '__root__');
    setModal({type: 'move', kind, id, currentName, currentParentId});
  };

  const openDeleteModal = (
    kind: 'folder' | 'file',
    id: string,
    name: string
  ) => {
    setOpenMenuId(null);
    setModal({type: 'delete', kind, id, name});
  };

  const openPermanentDeleteModal = (
    kind: 'folder' | 'file',
    id: string,
    name: string
  ) => {
    setOpenMenuId(null);
    setModal({type: 'permanent-delete', kind, id, name});
  };

  const handleOpenFile = (file: DriveFile) => {
    setOpenMenuId(null);
    if (isTrashView) return;
    if (isAudioFile(file)) {
      onPlayAudio(file, currentFolderAudioFiles);
    } else if (isImageFile(file)) {
      onPreviewImage(file);
    } else {
      setModal({type: 'preview', file});
    }
  };

  const handleModalSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (modal.type === 'new-folder') {
      const trimmed = inputValue.trim();
      if (!trimmed) {
        setInputError('Informe um nome para a pasta.');
        return;
      }
      onCreateFolder(trimmed, quickFilter === 'all' ? currentFolderId : null);
      setModal({type: 'none'});
      return;
    }

    if (modal.type === 'rename') {
      const trimmed = inputValue.trim();
      if (!trimmed) {
        setInputError('O nome não pode ficar em branco.');
        return;
      }
      if (modal.kind === 'folder') {
        onRenameFolder(modal.id, trimmed);
      } else {
        onRenameFile(modal.id, trimmed);
      }
      setModal({type: 'none'});
      return;
    }

    if (modal.type === 'move') {
      const targetId = moveTargetId === '__root__' ? null : moveTargetId;
      if (modal.kind === 'folder') {
        onMoveFolder(modal.id, targetId);
      } else {
        onMoveFile(modal.id, targetId);
      }
      setModal({type: 'none'});
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (isTrashView) return;
    e.preventDefault();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    if (isTrashView) return;
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onUploadFiles(e.dataTransfer.files);
    }
  };

  const renderFileIcon = (file: DriveFile, sizeClass: string = 'h-5 w-5') => {
    if (isAudioFile(file)) {
      return <Music className={`${sizeClass} text-sky-400`} aria-hidden="true" />;
    }
    if (isImageFile(file)) {
      return (
        <ImageIcon className={`${sizeClass} text-emerald-400`} aria-hidden="true" />
      );
    }
    if (file.mimeType.startsWith('text/') || file.name.endsWith('.pdf')) {
      return (
        <FileText className={`${sizeClass} text-amber-400`} aria-hidden="true" />
      );
    }
    return <File className={`${sizeClass} text-slate-400`} aria-hidden="true" />;
  };

  const availableMoveFolders = useMemo(() => {
    if (modal.type !== 'move') return [];
    return activeFolders
      .filter((f) => {
        if (modal.kind === 'folder') {
          return !isDescendantFolder(f.id, modal.id, activeFolders);
        }
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [modal, activeFolders]);

  return (
    <div
      className="relative flex flex-1 flex-col overflow-hidden"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onClick={() => {
        if (openMenuId) setOpenMenuId(null);
      }}
    >
      {/* Hidden universal multi-file input (no accept filter so Android & desktop allow any format) */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        aria-label="Selecionar arquivos para upload"
        onChange={(e) => {
          const pickedFiles = e.target.files ? Array.from(e.target.files) : [];
          if (pickedFiles.length > 0) {
            onUploadFiles(pickedFiles);
            e.target.value = '';
          }
        }}
      />

      {/* Drag-and-Drop Overlay */}
      {isDragging && !isTrashView && (
        <div className="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-sky-400 bg-[#0B0F17]/90 backdrop-blur-xs">
          <Upload className="h-10 w-10 text-sky-400" aria-hidden="true" />
          <p className="mt-3 font-display text-base font-semibold text-slate-100">
            Solte os arquivos para enviar ao NinjaDrive
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Qualidade original garantida · Divisão automática acima de 256 MB
          </p>
        </div>
      )}

      {/* Workspace Action Toolbar */}
      <div className="border-b border-[#1F2A3D] bg-[#0B0F17] px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Breadcrumbs */}
          <nav
            aria-label="Caminho atual"
            className="flex min-w-0 items-center gap-1 text-sm"
          >
            <button
              type="button"
              onClick={() => {
                onClearFilter();
                onNavigateFolder(null);
              }}
              className={`rounded-md px-2 py-1 font-medium transition-colors whitespace-nowrap ${
                currentFolderId === null && quickFilter === 'all'
                  ? 'text-slate-100'
                  : isTrashView
                    ? 'text-rose-300 hover:bg-[#161F30]'
                    : 'text-slate-400 hover:bg-[#161F30] hover:text-slate-100'
              }`}
            >
              {quickFilter === 'all' ? 'Meu Drive' : filterTitleMap[quickFilter]}
            </button>

            {quickFilter === 'all' &&
              breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                return (
                  <React.Fragment key={crumb.id}>
                    <ChevronRight
                      className="h-4 w-4 shrink-0 text-slate-600"
                      aria-hidden="true"
                    />
                    <button
                      type="button"
                      onClick={() => onNavigateFolder(crumb.id)}
                      className={`truncate max-w-[160px] rounded-md px-2 py-1 font-medium transition-colors ${
                        isLast
                          ? 'text-slate-100'
                          : 'text-slate-400 hover:bg-[#161F30] hover:text-slate-100'
                      }`}
                    >
                      {crumb.name}
                    </button>
                  </React.Fragment>
                );
              })}
          </nav>

          {/* Search + View Toggle + Primary Actions */}
          <div className="flex flex-col gap-2.5 w-full sm:flex-row sm:flex-wrap sm:items-center sm:w-auto">
            <div className="relative w-full sm:w-64">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Buscar arquivos e pastas"
                placeholder={
                  isTrashView ? 'Buscar na Lixeira...' : 'Buscar no NinjaDrive...'
                }
                value={searchQuery}
                onChange={(e) => onSearchQueryChange(e.target.value)}
                className="w-full rounded-lg border border-[#1F2A3D] bg-[#111827] py-2 pl-9 pr-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => onSearchQueryChange('')}
                  aria-label="Limpar busca"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 w-full sm:w-auto">
              {/* Grid / List View Switch */}
              <div
                role="group"
                aria-label="Alternar visualização"
                className="flex items-center rounded-lg border border-[#1F2A3D] bg-[#111827] p-0.5 shrink-0"
              >
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  aria-label="Visualização em grade"
                  aria-pressed={viewMode === 'grid'}
                  className={`rounded-md p-1.5 transition-colors ${
                    viewMode === 'grid'
                      ? 'bg-[#1E293B] text-sky-400'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <LayoutGrid className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  aria-label="Visualização em lista"
                  aria-pressed={viewMode === 'list'}
                  className={`rounded-md p-1.5 transition-colors ${
                    viewMode === 'list'
                      ? 'bg-[#1E293B] text-sky-400'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <List className="h-4 w-4" />
                </button>
              </div>

              {isTrashView ? (
                totalTrashCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setModal({type: 'empty-trash'})}
                    className="inline-flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Esvaziar Lixeira</span>
                  </button>
                )
              ) : (
                <>
                  {currentFolderAudioFiles.length >= 2 && (
                    <button
                      type="button"
                      onClick={() =>
                        onPlayAudio(
                          currentFolderAudioFiles[0],
                          currentFolderAudioFiles
                        )
                      }
                      className="inline-flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-lg border border-sky-500/35 bg-sky-500/10 px-2.5 sm:px-3 py-2 text-xs font-medium text-sky-300 hover:bg-sky-500/20 hover:text-sky-200 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                    >
                      <Play
                        className="h-3.5 w-3.5 fill-current shrink-0"
                        aria-hidden="true"
                      />
                      <span>Tocar tudo</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={openNewFolderModal}
                    className="inline-flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-lg border border-[#1F2A3D] bg-[#111827] px-2.5 sm:px-3 py-2 text-xs font-medium text-slate-100 hover:bg-[#161F30] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  >
                    <FolderPlus
                      className="h-4 w-4 text-sky-400 shrink-0"
                      aria-hidden="true"
                    />
                    <span>+ Nova Pasta</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-lg bg-sky-500 px-2.5 sm:px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
                  >
                    <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Upload</span>
                    <span className="hidden sm:inline">de Arquivos</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Main Content Area */}
      <main className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        {isTrashView && (
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#1F2A3D] bg-[#111827] px-4 py-3 text-xs text-slate-300">
            <div className="flex items-start gap-2.5">
              <Trash2
                className="h-4 w-4 shrink-0 text-rose-400 mt-0.5"
                aria-hidden="true"
              />
              <p className="leading-relaxed">
                Itens na Lixeira preservam suas mensagens intactas no Telegram até
                você escolher <strong className="text-slate-100">Excluir permanentemente</strong>{' '}
                ou <strong className="text-slate-100">Esvaziar Lixeira</strong>.
                Itens com mais de {TRASH_RETENTION_DAYS} dias recebem aviso para
                limpeza.
              </p>
            </div>
            {expiredTrashCount > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-200 whitespace-nowrap">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                {expiredTrashCount}{' '}
                {expiredTrashCount === 1
                  ? 'item com 30+ dias'
                  : 'itens com 30+ dias'}
              </span>
            )}
          </div>
        )}

        {visibleFolders.length === 0 && visibleFiles.length === 0 ? (
          <div className="mx-auto flex max-w-md flex-col items-center justify-center rounded-xl border border-dashed border-[#1F2A3D] bg-[#111827]/50 px-6 py-14 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#1F2A3D] bg-[#161F30] text-slate-400">
              {normalizedQuery ? (
                <Search className="h-5 w-5" aria-hidden="true" />
              ) : isTrashView ? (
                <Trash2 className="h-5 w-5" aria-hidden="true" />
              ) : (
                <Folder className="h-5 w-5" aria-hidden="true" />
              )}
            </div>
            <h2 className="mt-4 font-display text-base font-semibold text-slate-100">
              {normalizedQuery
                ? 'Nenhum resultado encontrado'
                : isTrashView
                  ? 'A Lixeira está vazia'
                  : 'Esta pasta está vazia'}
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              {normalizedQuery
                ? `Não encontramos arquivos ou pastas correspondentes a "${searchQuery}".`
                : isTrashView
                  ? 'Arquivos e pastas movidos para a Lixeira aparecem aqui por 30 dias antes da exclusão permanente no Telegram.'
                  : 'Arraste arquivos para esta área ou use os botões abaixo para organizar sua nuvem pessoal sem compressão.'}
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2.5">
              {normalizedQuery ? (
                <button
                  type="button"
                  onClick={() => onSearchQueryChange('')}
                  className="rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 transition-colors"
                >
                  Limpar busca
                </button>
              ) : isTrashView ? (
                <button
                  type="button"
                  onClick={() => {
                    onClearFilter();
                    onNavigateFolder(null);
                  }}
                  className="rounded-lg border border-[#1F2A3D] bg-[#161F30] px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors"
                >
                  Voltar para Meu Drive
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={openNewFolderModal}
                    className="rounded-lg border border-[#1F2A3D] bg-[#161F30] px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors"
                  >
                    + Nova Pasta
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 transition-colors"
                  >
                    Upload de Arquivos
                  </button>
                </>
              )}
            </div>
          </div>
        ) : viewMode === 'grid' ? (
          <div className="space-y-8">
            {/* Folders Grid */}
            {visibleFolders.length > 0 && (
              <section aria-label="Pastas">
                <h2 className="text-xs font-medium text-slate-400">
                  Pastas ({visibleFolders.length})
                </h2>
                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
                  {visibleFolders.map((folder) => {
                    const count = folderItemCounts.get(folder.id) || 0;
                    const menuKey = `folder:${folder.id}`;
                    const menuOpen = openMenuId === menuKey;
                    const expired =
                      isTrashView && isExpiredInTrash(folder.trashedAt);

                    return (
                      <div
                        key={folder.id}
                        className={`group relative flex flex-col justify-between gap-2.5 rounded-xl border bg-[#111827] px-4 py-3.5 transition-colors ${
                          expired
                            ? 'border-amber-500/45'
                            : 'border-[#1F2A3D] hover:border-slate-600'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          {isTrashView ? (
                            <div className="flex min-w-0 flex-1 items-center gap-3 text-left">
                              <Folder
                                className="h-5 w-5 shrink-0 text-slate-400"
                                aria-hidden="true"
                              />
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium text-slate-100">
                                  {folder.name}
                                </p>
                                <p className="mt-0.5 truncate whitespace-nowrap text-xs text-slate-400 font-mono tabular-nums">
                                  {count} {count === 1 ? 'item' : 'itens'} ·{' '}
                                  {formatTrashAge(folder.trashedAt)}
                                </p>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              aria-label={`Abrir pasta ${folder.name}`}
                              onClick={() => {
                                onClearFilter();
                                onNavigateFolder(folder.id);
                              }}
                              className="flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 rounded-lg"
                            >
                              <Folder
                                className="h-5 w-5 shrink-0 text-sky-400"
                                aria-hidden="true"
                              />
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium text-slate-100">
                                  {folder.name}
                                </p>
                                <p className="mt-0.5 truncate whitespace-nowrap text-xs text-slate-400 font-mono tabular-nums">
                                  {count} {count === 1 ? 'item' : 'itens'} ·{' '}
                                  {formatShortDate(folder.createdAt)}
                                </p>
                              </div>
                            </button>
                          )}

                          {!isTrashView && (
                            <div className="relative shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setOpenMenuId(menuOpen ? null : menuKey);
                                }}
                                aria-label={`Ações da pasta ${folder.name}`}
                                aria-expanded={menuOpen}
                                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors"
                              >
                                <MoreVertical className="h-4 w-4" />
                              </button>

                              {menuOpen && (
                                <div
                                  role="menu"
                                  onClick={(e) => e.stopPropagation()}
                                  className="absolute right-0 top-9 z-30 w-44 rounded-lg border border-[#1F2A3D] bg-[#161F30] py-1 shadow-xl"
                                >
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      onClearFilter();
                                      onNavigateFolder(folder.id);
                                    }}
                                    className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800"
                                  >
                                    <Folder className="h-3.5 w-3.5 text-sky-400" />
                                    <span>Abrir</span>
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      onSendFolderToTelegram(folder);
                                    }}
                                    className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800"
                                  >
                                    <Send className="h-3.5 w-3.5 text-sky-400" />
                                    <span>Enviar no Telegram</span>
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() =>
                                      openRenameModal(
                                        'folder',
                                        folder.id,
                                        folder.name
                                      )
                                    }
                                    className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800"
                                  >
                                    <Pencil className="h-3.5 w-3.5 text-slate-400" />
                                    <span>Renomear</span>
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() =>
                                      openMoveModal(
                                        'folder',
                                        folder.id,
                                        folder.name,
                                        folder.parentId
                                      )
                                    }
                                    className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800"
                                  >
                                    <FolderInput className="h-3.5 w-3.5 text-slate-400" />
                                    <span>Mover para pasta</span>
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() =>
                                      openDeleteModal(
                                        'folder',
                                        folder.id,
                                        folder.name
                                      )
                                    }
                                    className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs text-rose-300 hover:bg-rose-500/15"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                    <span>Excluir</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>

                        {isTrashView && (
                          <div className="space-y-2 border-t border-[#1F2A3D] pt-2.5">
                            {expired && (
                              <span className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-200">
                                <AlertTriangle
                                  className="h-3 w-3"
                                  aria-hidden="true"
                                />
                                30+ dias · Pronto para excluir
                              </span>
                            )}
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => onRestoreFolder(folder.id)}
                                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-sky-500/35 bg-sky-500/10 px-2.5 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/20 transition-colors"
                              >
                                <RotateCcw
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                                <span>Restaurar</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  openPermanentDeleteModal(
                                    'folder',
                                    folder.id,
                                    folder.name
                                  )
                                }
                                aria-label={`Excluir pasta ${folder.name} permanentemente`}
                                className="inline-flex items-center justify-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20 transition-colors"
                              >
                                <Trash2
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                                <span>Excluir</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Files Grid */}
            {visibleFiles.length > 0 && (
              <section aria-label="Arquivos">
                <h2 className="text-xs font-medium text-slate-400">
                  Arquivos ({visibleFiles.length})
                </h2>
                <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
                  {visibleFiles.map((file) => {
                    const audio = isAudioFile(file);
                    const image = isImageFile(file);
                    const isPlayingThis = activeAudioId === file.id;
                    const menuKey = `file:${file.id}`;
                    const menuOpen = openMenuId === menuKey;
                    const thumbSrc = file.thumbnail || file.previewUrl;
                    const showPhotoThumb =
                      Boolean(thumbSrc) && !brokenImages.has(file.id);
                    const expired =
                      isTrashView && isExpiredInTrash(file.trashedAt);

                    return (
                      <article
                        key={file.id}
                        className={`group relative flex flex-col rounded-xl border bg-[#111827] transition-colors ${
                          isPlayingThis
                            ? 'border-sky-500/60'
                            : file.incomplete || expired
                              ? 'border-amber-500/45'
                              : 'border-[#1F2A3D] hover:border-slate-600'
                        }`}
                      >
                        {/* Thumbnail / Visual Preview Area */}
                        <button
                          type="button"
                          disabled={isTrashView}
                          onClick={() => handleOpenFile(file)}
                          aria-label={
                            isTrashView
                              ? `Arquivo na lixeira ${file.name}`
                              : audio
                                ? `Tocar áudio ${file.name}`
                                : image
                                  ? `Visualizar imagem ${file.name}`
                                  : `Abrir arquivo ${file.name}`
                          }
                          className="relative aspect-4/3 w-full overflow-hidden rounded-t-[11px] bg-[#0B0F17] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400 disabled:cursor-default"
                        >
                          {showPhotoThumb ? (
                            <img
                              src={thumbSrc}
                              alt={file.name}
                              loading="lazy"
                              decoding="async"
                              onError={() =>
                                setBrokenImages((prev) =>
                                  new Set(prev).add(file.id)
                                )
                              }
                              className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                            />
                          ) : audio ? (
                            <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-gradient-to-br from-[#0F172A] via-[#111827] to-[#0B1220] p-4">
                              <div className="flex h-12 w-12 items-center justify-center rounded-full border border-sky-500/35 bg-sky-500/15 text-sky-400 transition-transform duration-150 group-hover:scale-105">
                                <Play className="h-5 w-5 fill-current translate-x-0.5" />
                              </div>
                              <div
                                className="flex items-end gap-1 h-5"
                                aria-hidden="true"
                              >
                                {[35, 75, 55, 95, 60, 80, 45, 70, 40].map(
                                  (height, idx) => (
                                    <span
                                      key={idx}
                                      className={`w-1 rounded-full ${
                                        isPlayingThis
                                          ? 'bg-sky-400'
                                          : 'bg-slate-700 group-hover:bg-sky-500/60'
                                      }`}
                                      style={{height: `${height}%`}}
                                    />
                                  )
                                )}
                              </div>
                            </div>
                          ) : (
                            <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#0E1524] p-4">
                              {renderFileIcon(file, 'h-9 w-9')}
                              <span className="font-mono text-[11px] text-slate-400">
                                {getFileTypeLabel(file)}
                              </span>
                            </div>
                          )}

                          {file.incomplete && (
                            <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1 rounded-md border border-amber-500/50 bg-[#0B0F17]/90 px-2 py-0.5 text-[10px] font-semibold text-amber-300 shadow">
                              <AlertTriangle
                                className="h-3 w-3 shrink-0"
                                aria-hidden="true"
                              />
                              Incompleto · {file.messageIds.length}/
                              {file.expectedParts ?? '?'} partes
                            </span>
                          )}
                        </button>

                        {/* Card Footer Details */}
                        <div className="flex flex-col gap-2.5 p-3.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              {isTrashView ? (
                                <p
                                  className="truncate text-sm font-medium text-slate-100"
                                  title={file.name}
                                >
                                  {file.name}
                                </p>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleOpenFile(file)}
                                  className="block w-full truncate text-left text-sm font-medium text-slate-100 hover:text-sky-300 transition-colors"
                                  title={file.name}
                                >
                                  {file.name}
                                </button>
                              )}
                              <p className="mt-1 truncate font-mono text-[11px] tabular-nums text-slate-400">
                                <span>{getFileTypeLabel(file)}</span>
                                <span aria-hidden="true"> · </span>
                                <span>{formatBytes(file.size)}</span>
                                {isTrashView ? (
                                  <>
                                    <span aria-hidden="true"> · </span>
                                    <span>{formatTrashAge(file.trashedAt)}</span>
                                  </>
                                ) : (
                                  file.isChunked && (
                                    <>
                                      <span aria-hidden="true"> · </span>
                                      <span
                                        className={
                                          file.incomplete
                                            ? 'text-amber-300'
                                            : 'text-sky-400'
                                        }
                                      >
                                        {file.incomplete
                                          ? `${file.messageIds.length}/${file.expectedParts ?? '?'} partes`
                                          : `${file.messageIds.length} partes`}
                                      </span>
                                    </>
                                  )
                                )}
                              </p>
                            </div>

                            {!isTrashView && (
                              <div className="relative shrink-0">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setOpenMenuId(menuOpen ? null : menuKey);
                                  }}
                                  aria-label={`Ações do arquivo ${file.name}`}
                                  aria-expanded={menuOpen}
                                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors"
                                >
                                  <MoreVertical className="h-4 w-4" />
                                </button>

                                {menuOpen && (
                                  <div
                                    role="menu"
                                    onClick={(e) => e.stopPropagation()}
                                    className="absolute right-0 bottom-9 z-30 w-44 rounded-lg border border-[#1F2A3D] bg-[#161F30] py-1 shadow-xl"
                                  >
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => handleOpenFile(file)}
                                      className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800"
                                    >
                                      {audio ? (
                                        <Play className="h-3.5 w-3.5 text-sky-400" />
                                      ) : (
                                        <FileText className="h-3.5 w-3.5 text-sky-400" />
                                      )}
                                      <span>
                                        {audio ? 'Tocar agora' : 'Abrir'}
                                      </span>
                                    </button>
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenMenuId(null);
                                        onSendFileToTelegram(file);
                                      }}
                                      className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800"
                                    >
                                      <Send className="h-3.5 w-3.5 text-sky-400" />
                                      <span>Enviar no Telegram</span>
                                    </button>
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenMenuId(null);
                                        onDownloadFile(file);
                                      }}
                                      className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800"
                                    >
                                      <Download className="h-3.5 w-3.5 text-emerald-400" />
                                      <span>Baixar</span>
                                    </button>
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() =>
                                        openRenameModal(
                                          'file',
                                          file.id,
                                          file.name
                                        )
                                      }
                                      className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800"
                                    >
                                      <Pencil className="h-3.5 w-3.5 text-slate-400" />
                                      <span>Renomear</span>
                                    </button>
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() =>
                                        openMoveModal(
                                          'file',
                                          file.id,
                                          file.name,
                                          file.folderId
                                        )
                                      }
                                      className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800"
                                    >
                                      <FolderInput className="h-3.5 w-3.5 text-slate-400" />
                                      <span>Mover para pasta</span>
                                    </button>
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() =>
                                        openDeleteModal(
                                          'file',
                                          file.id,
                                          file.name
                                        )
                                      }
                                      className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs text-rose-300 hover:bg-rose-500/15"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                      <span>Excluir</span>
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>

                          {isTrashView && (
                            <div className="space-y-2 border-t border-[#1F2A3D] pt-2.5">
                              {expired && (
                                <span className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-200">
                                  <AlertTriangle
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                  />
                                  30+ dias · Pronto para excluir
                                </span>
                              )}
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => onRestoreFile(file.id)}
                                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-sky-500/35 bg-sky-500/10 px-2.5 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/20 transition-colors"
                                >
                                  <RotateCcw
                                    className="h-3.5 w-3.5"
                                    aria-hidden="true"
                                  />
                                  <span>Restaurar</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    openPermanentDeleteModal(
                                      'file',
                                      file.id,
                                      file.name
                                    )
                                  }
                                  aria-label={`Excluir arquivo ${file.name} permanentemente`}
                                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20 transition-colors"
                                >
                                  <Trash2
                                    className="h-3.5 w-3.5"
                                    aria-hidden="true"
                                  />
                                  <span>Excluir</span>
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        ) : (
          /* List View (High-Density Data Grid) */
          <div className="overflow-x-auto rounded-xl border border-[#1F2A3D] bg-[#111827]">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#1F2A3D] text-slate-400">
                  <th className="py-3 pl-4 pr-3 font-medium">Nome</th>
                  <th className="hidden sm:table-cell px-3 py-3 font-medium">Tipo</th>
                  <th className="px-3 py-3 text-right font-medium">Tamanho</th>
                  <th className="hidden md:table-cell px-3 py-3 text-right font-medium">
                    {isTrashView ? 'Na Lixeira' : 'Adicionado'}
                  </th>
                  <th className="py-3 pl-3 pr-4 text-right font-medium">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1F2A3D]">
                {visibleFolders.map((folder) => {
                  const count = folderItemCounts.get(folder.id) || 0;
                  const expired =
                    isTrashView && isExpiredInTrash(folder.trashedAt);
                  return (
                    <tr
                      key={folder.id}
                      className="hover:bg-[#161F30] transition-colors"
                    >
                      <td className="py-2.5 pl-4 pr-3">
                        <div className="flex flex-wrap items-center gap-2">
                          {isTrashView ? (
                            <span className="flex items-center gap-2.5 font-medium text-slate-100">
                              <Folder className="h-4 w-4 shrink-0 text-slate-400" />
                              <span className="truncate max-w-[260px] sm:max-w-md">
                                {folder.name}
                              </span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                onClearFilter();
                                onNavigateFolder(folder.id);
                              }}
                              className="flex items-center gap-2.5 text-left font-medium text-slate-100 hover:text-sky-300"
                            >
                              <Folder className="h-4 w-4 shrink-0 text-sky-400" />
                              <span className="truncate max-w-[260px] sm:max-w-md">
                                {folder.name}
                              </span>
                            </button>
                          )}
                          {expired && (
                            <span className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                              <AlertTriangle
                                className="h-3 w-3"
                                aria-hidden="true"
                              />
                              30+ dias
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="hidden sm:table-cell px-3 py-2.5 text-slate-400">
                        Pasta
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-400">
                        {count} {count === 1 ? 'item' : 'itens'}
                      </td>
                      <td className="hidden md:table-cell px-3 py-2.5 text-right font-mono tabular-nums text-slate-400">
                        {isTrashView
                          ? formatTrashAge(folder.trashedAt)
                          : formatShortDate(folder.createdAt)}
                      </td>
                      <td className="py-2.5 pl-3 pr-4 text-right">
                        {isTrashView ? (
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => onRestoreFolder(folder.id)}
                              aria-label={`Restaurar pasta ${folder.name}`}
                              className="inline-flex items-center gap-1 rounded border border-sky-500/35 bg-sky-500/10 px-2 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/20"
                            >
                              <RotateCcw className="h-3 w-3" aria-hidden="true" />
                              <span>Restaurar</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openPermanentDeleteModal(
                                  'folder',
                                  folder.id,
                                  folder.name
                                )
                              }
                              aria-label={`Excluir pasta ${folder.name} permanentemente`}
                              className="inline-flex items-center gap-1 rounded border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                              <span className="hidden sm:inline">
                                Excluir permanentemente
                              </span>
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => onSendFolderToTelegram(folder)}
                              aria-label={`Enviar pasta ${folder.name} no Telegram`}
                              className="rounded p-1.5 text-sky-400 hover:bg-sky-500/15"
                            >
                              <Send className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openRenameModal('folder', folder.id, folder.name)
                              }
                              aria-label={`Renomear pasta ${folder.name}`}
                              className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openMoveModal(
                                  'folder',
                                  folder.id,
                                  folder.name,
                                  folder.parentId
                                )
                              }
                              aria-label={`Mover pasta ${folder.name}`}
                              className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                            >
                              <FolderInput className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openDeleteModal('folder', folder.id, folder.name)
                              }
                              aria-label={`Excluir pasta ${folder.name}`}
                              className="rounded p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}

                {visibleFiles.map((file) => {
                  const audio = isAudioFile(file);
                  const expired =
                    isTrashView && isExpiredInTrash(file.trashedAt);
                  const thumbSrc = file.thumbnail || file.previewUrl;
                  const showListThumb =
                    Boolean(thumbSrc) && !brokenImages.has(file.id);
                  return (
                    <tr
                      key={file.id}
                      className="hover:bg-[#161F30] transition-colors"
                    >
                      <td className="py-2.5 pl-4 pr-3">
                        <div className="flex flex-wrap items-center gap-2">
                          {isTrashView ? (
                            <span className="flex items-center gap-2.5 font-medium text-slate-100">
                              {showListThumb ? (
                                <img
                                  src={thumbSrc}
                                  alt={file.name}
                                  loading="lazy"
                                  className="h-7 w-7 shrink-0 rounded object-cover border border-[#1F2A3D]"
                                />
                              ) : (
                                renderFileIcon(file, 'h-4 w-4 shrink-0')
                              )}
                              <span className="truncate max-w-[220px] sm:max-w-md">
                                {file.name}
                              </span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleOpenFile(file)}
                              className="flex items-center gap-2.5 text-left font-medium text-slate-100 hover:text-sky-300"
                            >
                              {showListThumb ? (
                                <img
                                  src={thumbSrc}
                                  alt={file.name}
                                  loading="lazy"
                                  className="h-7 w-7 shrink-0 rounded object-cover border border-[#1F2A3D]"
                                />
                              ) : (
                                renderFileIcon(file, 'h-4 w-4 shrink-0')
                              )}
                              <span className="truncate max-w-[220px] sm:max-w-md">
                                {file.name}
                              </span>
                            </button>
                          )}
                          {file.incomplete && (
                            <span className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                              <AlertTriangle
                                className="h-3 w-3"
                                aria-hidden="true"
                              />
                              Incompleto ({file.messageIds.length}/
                              {file.expectedParts ?? '?'})
                            </span>
                          )}
                          {expired && (
                            <span className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                              <AlertTriangle
                                className="h-3 w-3"
                                aria-hidden="true"
                              />
                              30+ dias
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="hidden sm:table-cell px-3 py-2.5 font-mono text-slate-400">
                        {getFileTypeLabel(file)}
                        {file.isChunked ? ` · ${file.messageIds.length}p` : ''}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-300">
                        {formatBytes(file.size)}
                      </td>
                      <td className="hidden md:table-cell px-3 py-2.5 text-right font-mono tabular-nums text-slate-400">
                        {isTrashView
                          ? formatTrashAge(file.trashedAt)
                          : formatShortDate(file.createdAt)}
                      </td>
                      <td className="py-2.5 pl-3 pr-4 text-right">
                        {isTrashView ? (
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => onRestoreFile(file.id)}
                              aria-label={`Restaurar arquivo ${file.name}`}
                              className="inline-flex items-center gap-1 rounded border border-sky-500/35 bg-sky-500/10 px-2 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/20"
                            >
                              <RotateCcw className="h-3 w-3" aria-hidden="true" />
                              <span>Restaurar</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openPermanentDeleteModal(
                                  'file',
                                  file.id,
                                  file.name
                                )
                              }
                              aria-label={`Excluir arquivo ${file.name} permanentemente`}
                              className="inline-flex items-center gap-1 rounded border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                              <span className="hidden sm:inline">
                                Excluir permanentemente
                              </span>
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center justify-end gap-1">
                            {audio && (
                              <button
                                type="button"
                                onClick={() =>
                                  onPlayAudio(file, currentFolderAudioFiles)
                                }
                                aria-label={`Tocar ${file.name}`}
                                className="rounded p-1.5 text-sky-400 hover:bg-sky-500/15"
                              >
                                <Play className="h-3.5 w-3.5 fill-current" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onSendFileToTelegram(file)}
                              aria-label={`Enviar ${file.name} no Telegram`}
                              className="rounded p-1.5 text-sky-400 hover:bg-sky-500/15"
                            >
                              <Send className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDownloadFile(file)}
                              aria-label={`Baixar ${file.name}`}
                              className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-emerald-300"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openRenameModal('file', file.id, file.name)
                              }
                              aria-label={`Renomear ${file.name}`}
                              className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openMoveModal(
                                  'file',
                                  file.id,
                                  file.name,
                                  file.folderId
                                )
                              }
                              aria-label={`Mover ${file.name}`}
                              className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                            >
                              <FolderInput className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openDeleteModal('file', file.id, file.name)
                              }
                              aria-label={`Excluir ${file.name}`}
                              className="rounded p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </main>

      {/* Modals */}
      {(modal.type === 'new-folder' || modal.type === 'rename') && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="folder-form-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModal({type: 'none'});
          }}
        >
          <form
            onSubmit={handleModalSubmit}
            className="w-full max-w-md rounded-xl border border-[#1F2A3D] bg-[#111827] p-6 shadow-2xl"
          >
            <h3
              id="folder-form-modal-title"
              className="text-base font-semibold text-slate-100"
            >
              {modal.type === 'new-folder'
                ? 'Criar nova pasta'
                : `Renomear ${modal.kind === 'folder' ? 'pasta' : 'arquivo'}`}
            </h3>
            <label
              htmlFor="explorer-name-input"
              className="mt-4 block text-xs font-medium text-slate-300"
            >
              Nome
            </label>
            <input
              id="explorer-name-input"
              type="text"
              autoFocus
              value={inputValue}
              onChange={(e) => {
                setInputValue(e.target.value);
                setInputError(null);
              }}
              placeholder={
                modal.type === 'new-folder' ? 'Ex: Sets 2026' : 'Novo nome'
              }
              className="mt-1.5 w-full rounded-lg border border-[#1F2A3D] bg-[#0B0F17] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
            />
            {inputError && (
              <p role="alert" className="mt-2 text-xs text-rose-400">
                {inputError}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setModal({type: 'none'})}
                className="rounded-lg border border-[#1F2A3D] bg-[#161F30] px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                {modal.type === 'new-folder' ? 'Criar pasta' : 'Salvar nome'}
              </button>
            </div>
          </form>
        </div>
      )}

      {modal.type === 'move' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="move-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModal({type: 'none'});
          }}
        >
          <form
            onSubmit={handleModalSubmit}
            className="w-full max-w-md rounded-xl border border-[#1F2A3D] bg-[#111827] p-6 shadow-2xl"
          >
            <h3
              id="move-modal-title"
              className="text-base font-semibold text-slate-100"
            >
              Mover "{modal.currentName}"
            </h3>
            <label
              htmlFor="move-destination-select"
              className="mt-4 block text-xs font-medium text-slate-300"
            >
              Pasta de destino
            </label>
            <select
              id="move-destination-select"
              value={moveTargetId}
              onChange={(e) => setMoveTargetId(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-[#1F2A3D] bg-[#0B0F17] px-3.5 py-2.5 text-sm text-slate-100 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
            >
              <option value="__root__">Meu Drive (Raiz)</option>
              {availableMoveFolders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setModal({type: 'none'})}
                className="rounded-lg border border-[#1F2A3D] bg-[#161F30] px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                Mover aqui
              </button>
            </div>
          </form>
        </div>
      )}

      {modal.type === 'delete' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModal({type: 'none'});
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-[#1F2A3D] bg-[#111827] p-6 shadow-2xl">
            <h3
              id="delete-modal-title"
              className="text-base font-semibold text-slate-100"
            >
              Mover {modal.kind === 'folder' ? 'pasta' : 'arquivo'} para a Lixeira?
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              <strong className="text-slate-200">{modal.name}</strong> será movido
              para a <strong className="text-slate-200">Lixeira</strong> e ficará
              disponível para restauração por {TRASH_RETENTION_DAYS} dias.
              {modal.kind === 'folder' &&
                ' Todas as subpastas e arquivos dentro dela também irão para a Lixeira.'}{' '}
              As mensagens no Telegram não serão apagadas ainda.
            </p>
            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setModal({type: 'none'})}
                className="rounded-lg border border-[#1F2A3D] bg-[#161F30] px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  if (modal.kind === 'folder') {
                    onDeleteFolder(modal.id);
                  } else {
                    onDeleteFile(modal.id);
                  }
                  setModal({type: 'none'});
                }}
                className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500"
              >
                Mover para a Lixeira
              </button>
            </div>
          </div>
        </div>
      )}

      {modal.type === 'permanent-delete' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="perm-delete-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModal({type: 'none'});
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-rose-500/35 bg-[#111827] p-6 shadow-2xl">
            <h3
              id="perm-delete-modal-title"
              className="text-base font-semibold text-rose-200"
            >
              Excluir permanentemente?
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              Esta ação apagará{' '}
              <strong className="text-slate-100">{modal.name}</strong> e removerá
              definitivamente suas mensagens do canal privado no Telegram.
              {modal.kind === 'folder' &&
                ' Todas as subpastas e arquivos dentro dela serão apagados permanentemente.'}{' '}
              Não será possível desfazer.
            </p>
            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setModal({type: 'none'})}
                className="rounded-lg border border-[#1F2A3D] bg-[#161F30] px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  if (modal.kind === 'folder') {
                    onPermanentDeleteFolder(modal.id);
                  } else {
                    onPermanentDeleteFile(modal.id);
                  }
                  setModal({type: 'none'});
                }}
                className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500"
              >
                Excluir permanentemente
              </button>
            </div>
          </div>
        </div>
      )}

      {modal.type === 'empty-trash' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="empty-trash-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModal({type: 'none'});
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-rose-500/35 bg-[#111827] p-6 shadow-2xl">
            <h3
              id="empty-trash-modal-title"
              className="text-base font-semibold text-rose-200"
            >
              Esvaziar toda a Lixeira?
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              Todos os {totalTrashCount}{' '}
              {totalTrashCount === 1 ? 'item' : 'itens'} na Lixeira e suas
              respectivas mensagens no canal privado do Telegram serão apagados
              definitivamente. Esta ação não pode ser desfeita.
            </p>
            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setModal({type: 'none'})}
                className="rounded-lg border border-[#1F2A3D] bg-[#161F30] px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  onEmptyTrash();
                  setModal({type: 'none'});
                }}
                className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500"
              >
                Esvaziar Lixeira
              </button>
            </div>
          </div>
        </div>
      )}

      {modal.type === 'preview' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="preview-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModal({type: 'none'});
          }}
        >
          <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[#1F2A3D] bg-[#111827] shadow-2xl">
            <div className="flex items-center justify-between gap-4 border-b border-[#1F2A3D] px-5 py-3.5">
              <div className="min-w-0">
                <h3
                  id="preview-modal-title"
                  className="truncate text-sm font-semibold text-slate-100"
                >
                  {modal.file.name}
                </h3>
                <p className="font-mono text-[11px] tabular-nums text-slate-400">
                  {getFileTypeLabel(modal.file)} · {formatBytes(modal.file.size)}{' '}
                  · Qualidade original sem compressão
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onDownloadFile(modal.file)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Baixar</span>
                </button>
                <button
                  type="button"
                  onClick={() => setModal({type: 'none'})}
                  aria-label="Fechar visualização"
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {modal.file.incomplete && (
              <div
                role="alert"
                className="flex items-center gap-2 border-b border-amber-500/35 bg-amber-500/10 px-5 py-2.5 text-xs text-amber-200"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                <span>
                  Arquivo incompleto: apenas {modal.file.messageIds.length} de{' '}
                  {modal.file.expectedParts ?? '?'} partes foram encontradas no
                  canal do Telegram.
                </span>
              </div>
            )}

            <div className="flex-1 overflow-auto bg-[#0B0F17] p-5">
              {isImageFile(modal.file) && modal.file.previewUrl ? (
                <img
                  src={modal.file.previewUrl}
                  alt={modal.file.name}
                  referrerPolicy="no-referrer"
                  className="mx-auto max-h-[65vh] rounded-lg object-contain"
                />
              ) : (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  {renderFileIcon(modal.file, 'h-12 w-12')}
                  <p className="mt-3 text-sm font-medium text-slate-200">
                    Prévia direta indisponível para este formato
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    Clique em Baixar acima para recuperar o arquivo íntegro do
                    Telegram.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
