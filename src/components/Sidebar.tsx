import React, {useMemo, useState} from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  Layers,
  LogOut,
  Music,
  PanelLeftClose,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import type {DriveFile, DriveFolder, QuickFilter} from '../types/drive';
import {formatBytes} from '../services/chunkTransfer';
import {isTrashedItem, matchesQuickFilter} from '../services/driveIndex';
import {PWAInstallButton} from './PWAInstallButton';

interface SidebarProps {
  folders: DriveFolder[];
  files: DriveFile[];
  currentFolderId: string | null;
  quickFilter: QuickFilter;
  isCollapsed: boolean;
  mobileOpen: boolean;
  userLabel: string;
  onSelectFolder: (folderId: string | null) => void;
  onSelectFilter: (filter: QuickFilter) => void;
  onNavigateHome: () => void;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
  onOpenSettings: () => void;
  onLogout: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  folders,
  files,
  currentFolderId,
  quickFilter,
  isCollapsed,
  mobileOpen,
  userLabel,
  onSelectFolder,
  onSelectFilter,
  onNavigateHome,
  onToggleCollapse,
  onCloseMobile,
  onOpenSettings,
  onLogout,
}) => {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const activeFolders = useMemo(
    () => folders.filter((f) => !isTrashedItem(f)),
    [folders]
  );

  const activeFiles = useMemo(
    () => files.filter((f) => !isTrashedItem(f)),
    [files]
  );

  const trashCount = useMemo(() => {
    const trashedFolderIds = new Set(
      folders.filter((f) => isTrashedItem(f)).map((f) => f.id)
    );
    const topTrashedFolders = folders.filter(
      (f) =>
        isTrashedItem(f) &&
        !(f.parentId && trashedFolderIds.has(f.parentId))
    ).length;
    const standaloneTrashedFiles = files.filter(
      (f) =>
        isTrashedItem(f) &&
        !(f.folderId && trashedFolderIds.has(f.folderId))
    ).length;
    return topTrashedFolders + standaloneTrashedFiles;
  }, [folders, files]);

  const childrenByParent = useMemo(() => {
    const map = new Map<string | null, DriveFolder[]>();
    for (const folder of activeFolders) {
      const key = folder.parentId ?? null;
      const list = map.get(key) || [];
      list.push(folder);
      map.set(key, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    }
    return map;
  }, [activeFolders]);

  const filterCounts = useMemo(
    () => ({
      all: activeFiles.length,
      audio: activeFiles.filter((f) => matchesQuickFilter(f, 'audio')).length,
      photos: activeFiles.filter((f) => matchesQuickFilter(f, 'photos')).length,
      documents: activeFiles.filter((f) => matchesQuickFilter(f, 'documents'))
        .length,
      trash: trashCount,
    }),
    [activeFiles, trashCount]
  );

  const totalIndexedBytes = useMemo(
    () => activeFiles.reduce((acc, f) => acc + f.size, 0),
    [activeFiles]
  );

  const toggleExpand = (folderId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) {
        next.delete(folderId);
      } else {
        next.add(folderId);
      }
      return next;
    });
  };

  const renderFolderTree = (parentId: string | null, depth: number) => {
    const children = childrenByParent.get(parentId) || [];
    if (children.length === 0) return null;

    return (
      <ul className="space-y-0.5">
        {children.map((folder) => {
          const nested = childrenByParent.get(folder.id) || [];
          const hasChildren = nested.length > 0;
          const isExpanded = expandedIds.has(folder.id);
          const isActive =
            quickFilter === 'all' && currentFolderId === folder.id;

          return (
            <li key={folder.id}>
              <div
                className={`group flex items-center rounded-lg transition-colors ${
                  isActive
                    ? 'bg-sky-500/15 text-sky-300'
                    : 'text-slate-300 hover:bg-[#161F30] hover:text-slate-100'
                }`}
                style={{paddingLeft: `${depth * 14 + 6}px`}}
              >
                {hasChildren ? (
                  <button
                    type="button"
                    onClick={() => toggleExpand(folder.id)}
                    aria-expanded={isExpanded}
                    aria-label={
                      isExpanded
                        ? `Recolher pasta ${folder.name}`
                        : `Expandir pasta ${folder.name}`
                    }
                    className="flex h-7 w-6 shrink-0 items-center justify-center rounded text-slate-400 hover:text-slate-100"
                  >
                    {isExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </button>
                ) : (
                  <span className="w-6 shrink-0" aria-hidden="true" />
                )}

                <button
                  type="button"
                  onClick={() => {
                    onSelectFilter('all');
                    onSelectFolder(folder.id);
                    onCloseMobile();
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 py-2 pr-2.5 text-left text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 rounded-lg"
                >
                  {isActive ? (
                    <FolderOpen
                      className="h-4 w-4 shrink-0 text-sky-400"
                      aria-hidden="true"
                    />
                  ) : (
                    <Folder
                      className="h-4 w-4 shrink-0 text-slate-400 group-hover:text-slate-200"
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate">{folder.name}</span>
                </button>
              </div>
              {hasChildren && isExpanded && renderFolderTree(folder.id, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  };

  const filterItems: Array<{
    id: QuickFilter;
    label: string;
    icon: React.FC<{className?: string}>;
    count: number;
  }> = [
    {id: 'all', label: 'Todos', icon: Layers, count: filterCounts.all},
    {id: 'audio', label: 'Músicas', icon: Music, count: filterCounts.audio},
    {id: 'photos', label: 'Fotos', icon: ImageIcon, count: filterCounts.photos},
    {
      id: 'documents',
      label: 'Documentos',
      icon: FileText,
      count: filterCounts.documents,
    },
    {
      id: 'trash',
      label: 'Lixeira',
      icon: Trash2,
      count: filterCounts.trash,
    },
  ];

  const sidebarContent = (
    <div className="flex h-full flex-col bg-[#0F1521] border-r border-[#1F2A3D]">
      {/* Sidebar Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[#1F2A3D] px-4 py-3.5">
        <button
          type="button"
          onClick={() => {
            onNavigateHome();
            onCloseMobile();
          }}
          aria-label="Ir para o início do NinjaDrive"
          className="flex min-w-0 items-center gap-2.5 text-left cursor-pointer hover:opacity-85 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 rounded-lg"
        >
          <img
            src={`${import.meta.env.BASE_URL}icone_ninja.png`}
            alt="NinjaDrive"
            className="w-8 h-8 rounded-lg object-contain shrink-0"
          />
          <img
            src={`${import.meta.env.BASE_URL}daninja-logo.png`}
            alt="DANINJA"
            className="h-7 w-auto max-w-[130px] object-contain mix-blend-lighten select-none"
          />
        </button>

        <button
          type="button"
          onClick={mobileOpen ? onCloseMobile : onToggleCollapse}
          aria-label={mobileOpen ? 'Fechar menu lateral' : 'Recolher barra lateral'}
          className="rounded-lg p-1.5 text-slate-400 hover:bg-[#161F30] hover:text-slate-100 transition-colors"
        >
          {mobileOpen ? (
            <X className="h-4 w-4" />
          ) : (
            <PanelLeftClose className="h-4 w-4" />
          )}
        </button>
      </div>

      {/* Scrollable Navigation */}
      <div className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
        {/* Quick Filters */}
        <nav aria-label="Filtros rápidos">
          <p className="px-2.5 text-[11px] font-medium text-slate-500">
            Biblioteca
          </p>
          <div className="mt-2 space-y-0.5">
            {filterItems.map((item) => {
              const Icon = item.icon;
              const isSelected =
                quickFilter === item.id &&
                (item.id !== 'all' || currentFolderId === null);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onSelectFilter(item.id);
                    if (item.id === 'all' || item.id === 'trash') {
                      onSelectFolder(null);
                    }
                    onCloseMobile();
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                    isSelected
                      ? item.id === 'trash'
                        ? 'bg-rose-500/15 text-rose-300'
                        : 'bg-sky-500/15 text-sky-300'
                      : 'text-slate-300 hover:bg-[#161F30] hover:text-slate-100'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        isSelected
                          ? item.id === 'trash'
                            ? 'text-rose-400'
                            : 'text-sky-400'
                          : 'text-slate-400'
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-slate-500">
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Nested Folder Tree */}
        <nav aria-label="Árvore de pastas">
          <div className="flex items-center justify-between px-2.5">
            <p className="text-[11px] font-medium text-slate-500">Pastas</p>
            <button
              type="button"
              onClick={() => {
                onSelectFilter('all');
                onSelectFolder(null);
                onCloseMobile();
              }}
              className="text-[11px] text-sky-400 hover:text-sky-300 transition-colors"
            >
              Raiz
            </button>
          </div>
          <div className="mt-2">
            {activeFolders.length === 0 ? (
              <p className="px-2.5 py-2 text-xs text-slate-500">
                Nenhuma pasta criada ainda.
              </p>
            ) : (
              renderFolderTree(null, 0)
            )}
          </div>
        </nav>
      </div>

      {/* Storage Stats & Footer Controls */}
      <div className="border-t border-[#1F2A3D] p-4 space-y-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <HardDrive className="h-3.5 w-3.5 text-sky-400 shrink-0" aria-hidden="true" />
            <span>Ilimitado via Telegram</span>
          </div>
          <p className="font-mono text-[11px] tabular-nums text-slate-400">
            {activeFiles.length} {activeFiles.length === 1 ? 'arquivo' : 'arquivos'} ·{' '}
            {formatBytes(totalIndexedBytes)}
          </p>
          <p className="truncate text-[11px] text-slate-500">{userLabel}</p>
        </div>

        <PWAInstallButton compact />

        <div className="space-y-2 pt-1">
          <button
            type="button"
            onClick={() => {
              onOpenSettings();
              onCloseMobile();
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#1F2A3D] bg-[#161F30] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Settings className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Configurações</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onCloseMobile();
              onLogout();
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-300 hover:border-rose-500/50 hover:bg-rose-500/20 hover:text-rose-200 transition-colors whitespace-nowrap"
          >
            <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Sair da conta</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Sidebar */}
      {!isCollapsed && (
        <aside className="hidden lg:block w-64 shrink-0 h-full">
          {sidebarContent}
        </aside>
      )}

      {/* Mobile Slide-Over Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden bg-black/70 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) onCloseMobile();
          }}
        >
          <aside className="w-72 max-w-[85vw] h-full shadow-2xl">
            {sidebarContent}
          </aside>
        </div>
      )}
    </>
  );
};
