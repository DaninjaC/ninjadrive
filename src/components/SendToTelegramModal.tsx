import React, {useEffect, useMemo, useState} from 'react';
import {
  Check,
  File as FileIcon,
  Folder,
  Loader2,
  MessageSquare,
  Search,
  Send,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type {SendTelegramTarget, TelegramRecipient} from '../types/drive';
import {
  fetchRecentTelegramContacts,
  sendItemsToTelegramPeer,
} from '../services/telegramClient';
import {extractInitials, isDirectPeerInput} from '../services/driveIndex';

interface SendToTelegramModalProps {
  target: SendTelegramTarget | null;
  onClose: () => void;
  onSent: (recipientName: string) => void;
}

export const SendToTelegramModal: React.FC<SendToTelegramModalProps> = ({
  target,
  onClose,
  onSent,
}) => {
  const [contacts, setContacts] = useState<TelegramRecipient[]>([]);
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [contactsError, setContactsError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [selectedContact, setSelectedContact] =
    useState<TelegramRecipient | null>(null);
  const [useDirectInput, setUseDirectInput] = useState(false);
  const [optionalNote, setOptionalNote] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;

    setQuery('');
    setSelectedContact(null);
    setUseDirectInput(false);
    setOptionalNote('');
    setSendError(null);
    setContactsError(null);

    let cancelled = false;
    setLoadingContacts(true);
    fetchRecentTelegramContacts(30)
      .then((list) => {
        if (!cancelled) {
          setContacts(list);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setContactsError(
            err instanceof Error
              ? err.message
              : 'Não foi possível carregar seus contatos recentes.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingContacts(false);
      });

    return () => {
      cancelled = true;
    };
  }, [target]);

  const trimmedQuery = query.trim();
  const normalizedQuery = trimmedQuery.toLowerCase();

  const filteredContacts = useMemo(() => {
    if (!normalizedQuery) return contacts;
    return contacts.filter((c) => {
      const nameMatch = c.name.toLowerCase().includes(normalizedQuery);
      const userMatch = c.username
        ? `@${c.username.toLowerCase()}`.includes(normalizedQuery)
        : false;
      const phoneMatch = c.phone
        ? c.phone.replace(/\s+/g, '').includes(normalizedQuery.replace(/\s+/g, ''))
        : false;
      return nameMatch || userMatch || phoneMatch;
    });
  }, [contacts, normalizedQuery]);

  const directInputValid = isDirectPeerInput(trimmedQuery);
  const exactContactMatch = useMemo(() => {
    if (!trimmedQuery) return false;
    const clean = trimmedQuery.replace(/^@/, '').toLowerCase();
    return contacts.some(
      (c) =>
        (c.username && c.username.toLowerCase() === clean) ||
        (c.phone && c.phone === trimmedQuery)
    );
  }, [contacts, trimmedQuery]);

  if (!target) return null;

  const hasEmptySelection = target.messageIds.length === 0;
  const effectiveDirectTarget =
    useDirectInput || (!selectedContact && directInputValid);
  const canSend =
    !sending &&
    !hasEmptySelection &&
    (Boolean(selectedContact) || directInputValid);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSend) return;

    setSending(true);
    setSendError(null);

    try {
      const recipientTarget = selectedContact ?? trimmedQuery;
      const result = await sendItemsToTelegramPeer(
        recipientTarget,
        target.messageIds,
        optionalNote
      );
      onSent(result.recipientName);
      onClose();
    } catch (error) {
      setSendError(
        error instanceof Error
          ? error.message
          : 'Não foi possível enviar para este destinatário no Telegram.'
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="send-telegram-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !sending) onClose();
      }}
    >
      <form
        onSubmit={handleSend}
        className="flex max-h-[88vh] w-full max-w-md flex-col overflow-hidden rounded-xl border border-[#1F2A3D] bg-[#111827] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#1F2A3D] px-5 py-4">
          <div className="min-w-0">
            <h2
              id="send-telegram-modal-title"
              className="font-display text-base font-semibold text-slate-100"
            >
              Enviar no Telegram
            </h2>
            <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-400">
              {target.kind === 'folder' ? (
                <Folder className="h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden="true" />
              ) : (
                <FileIcon className="h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden="true" />
              )}
              <span className="truncate font-medium text-slate-200">
                {target.name}
              </span>
              {target.kind === 'folder' && (
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-400">
                  · {target.fileCount}{' '}
                  {target.fileCount === 1 ? 'arquivo' : 'arquivos'}
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            disabled={sending}
            onClick={onClose}
            aria-label="Fechar janela de envio"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-hidden px-5 py-4">
          {hasEmptySelection && (
            <div
              role="alert"
              className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200"
            >
              Esta pasta não possui arquivos para enviar no momento.
            </div>
          )}

          {sendError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200"
            >
              {sendError}
            </div>
          )}

          {/* Recipient Search / Direct @username or Phone Input */}
          <div>
            <label
              htmlFor="telegram-recipient-search"
              className="block text-xs font-medium text-slate-300"
            >
              Destinatário
            </label>
            <div className="relative mt-1.5">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
                aria-hidden="true"
              />
              <input
                id="telegram-recipient-search"
                type="text"
                autoFocus
                placeholder="Buscar contato, @usuario ou +5511999999999"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelectedContact(null);
                  setUseDirectInput(false);
                  setSendError(null);
                }}
                className="w-full rounded-lg border border-[#1F2A3D] bg-[#0B0F17] py-2 pl-9 pr-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setSelectedContact(null);
                    setUseDirectInput(false);
                  }}
                  aria-label="Limpar destinatário"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Scrollable Contacts List */}
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Conversas recentes</span>
              {target.messageIds.length > 100 && (
                <span className="font-mono tabular-nums text-sky-400">
                  Envio em lotes de 100
                </span>
              )}
            </div>

            <div className="mt-1.5 min-h-[160px] max-h-56 flex-1 overflow-y-auto rounded-lg border border-[#1F2A3D] bg-[#0B0F17] divide-y divide-[#1F2A3D]">
              {/* Direct @username / phone option when typed */}
              {directInputValid && !exactContactMatch && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedContact(null);
                    setUseDirectInput(true);
                  }}
                  className={`flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors ${
                    effectiveDirectTarget
                      ? 'bg-sky-500/15 text-sky-200'
                      : 'hover:bg-[#161F30] text-slate-200'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-sky-500/35 bg-sky-500/15 text-xs font-semibold text-sky-300">
                      <UserPlus className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-slate-100">
                        Enviar para {trimmedQuery}
                      </p>
                      <p className="truncate text-[11px] text-slate-400">
                        {trimmedQuery.startsWith('@')
                          ? 'Destinatário por @username'
                          : 'Destinatário por telefone'}
                      </p>
                    </div>
                  </div>
                  {effectiveDirectTarget && (
                    <Check
                      className="h-4 w-4 shrink-0 text-sky-400"
                      aria-hidden="true"
                    />
                  )}
                </button>
              )}

              {loadingContacts ? (
                <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                  <span>Carregando contatos do Telegram...</span>
                </div>
              ) : contactsError ? (
                <div className="px-4 py-6 text-center text-xs text-slate-400">
                  <p className="text-rose-300">{contactsError}</p>
                  <p className="mt-1">
                    Você ainda pode digitar um <span className="font-mono">@username</span>{' '}
                    ou telefone com DDI acima.
                  </p>
                </div>
              ) : filteredContacts.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-slate-400">
                  {directInputValid
                    ? 'Clique acima ou em "Enviar agora" para encaminhar diretamente.'
                    : 'Nenhum contato encontrado. Digite um @username ou +55...'}
                </div>
              ) : (
                filteredContacts.map((contact) => {
                  const isSelected = selectedContact?.id === contact.id;
                  return (
                    <button
                      key={contact.id}
                      type="button"
                      onClick={() => {
                        setSelectedContact(contact);
                        setUseDirectInput(false);
                        setSendError(null);
                      }}
                      className={`flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors ${
                        isSelected
                          ? 'bg-sky-500/15 text-sky-200'
                          : 'hover:bg-[#161F30] text-slate-200'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${
                            isSelected
                              ? 'border-sky-400/50 bg-sky-500/25 text-sky-200'
                              : 'border-[#1F2A3D] bg-[#161F30] text-slate-300'
                          }`}
                        >
                          {contact.kind === 'group' ? (
                            <Users className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <span>{contact.initials || extractInitials(contact.name)}</span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium text-slate-100">
                            {contact.name}
                          </p>
                          <p className="truncate font-mono text-[11px] text-slate-400">
                            {contact.username
                              ? `@${contact.username}`
                              : contact.phone || 'Contato Telegram'}
                          </p>
                        </div>
                      </div>

                      {isSelected && (
                        <Check
                          className="h-4 w-4 shrink-0 text-sky-400"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Optional Note Input */}
          <div>
            <label
              htmlFor="telegram-optional-note"
              className="block text-xs font-medium text-slate-300"
            >
              Mensagem opcional
            </label>
            <div className="relative mt-1.5">
              <MessageSquare
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
                aria-hidden="true"
              />
              <input
                id="telegram-optional-note"
                type="text"
                maxLength={280}
                placeholder="Mensagem opcional..."
                value={optionalNote}
                onChange={(e) => setOptionalNote(e.target.value)}
                className="w-full rounded-lg border border-[#1F2A3D] bg-[#0B0F17] py-2 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
              />
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end sm:justify-between gap-3 border-t border-[#1F2A3D] bg-[#0F1521] px-5 py-3.5">
          <span className="hidden sm:inline text-[11px] text-slate-400 whitespace-nowrap">
            Sem expor o canal privado
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={sending}
              onClick={onClose}
              className="rounded-lg border border-[#1F2A3D] bg-[#161F30] px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={!canSend}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-45 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
            >
              {sending ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
                  <span>Enviando...</span>
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Enviar agora</span>
                </>
              )}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
