"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import { boardEventSchema, isOverdue } from "@flowboard/shared";
import { LayoutDashboard, Plus } from "lucide-react";
import CardDetailsDialog from "./card-details-dialog";
import { ApiError, request } from "./board/api";
import AuthScreen from "./board/auth-screen";
import { CardFace } from "./board/card-item";
import BoardColumn from "./board/column";
import { ConfirmDialog, InviteDialog, TextDialog } from "./board/dialogs";
import { BoardHeading, Sidebar, TopBar } from "./board/chrome";
import GhostColumn from "./board/ghost-column";
import Toasts, { BoardSkeleton } from "./board/toasts";
import type {
  Board,
  BoardLabel,
  BoardMember,
  BoardSummary,
  Card,
  Column,
  Filters,
  Toast,
  User,
  Viewer,
} from "./board/types";

const EMPTY_FILTERS: Filters = {
  query: "",
  label: "",
  assignee: "",
  overdueOnly: false,
};

export default function BoardApp() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [board, setBoard] = useState<Board | null>(null);
  const [members, setMembers] = useState<BoardMember[]>([]);
  const [labels, setLabels] = useState<BoardLabel[]>([]);
  const [viewers, setViewers] = useState<Viewer[]>([]);
  const [connected, setConnected] = useState(false);
  const [dark, setDark] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [selectedCard, setSelectedCard] = useState<Card | null>(null);
  const [savingCard, setSavingCard] = useState(false);
  const [cardError, setCardError] = useState("");
  const [activeCard, setActiveCard] = useState<Card | null>(null);
  const [activeColumn, setActiveColumn] = useState<Column | null>(null);
  const [newColumnId, setNewColumnId] = useState<string | null>(null);
  const [newCardId, setNewCardId] = useState<string | null>(null);
  const [leavingColumnId, setLeavingColumnId] = useState<string | null>(null);
  const [boardDialog, setBoardDialog] = useState<
    "create" | "rename" | "delete" | null
  >(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [deleteColumnTarget, setDeleteColumnTarget] = useState<Column | null>(
    null,
  );
  const [boardMenuOpen, setBoardMenuOpen] = useState(false);

  const boardRef = useRef<Board | null>(null);
  boardRef.current = board;
  const dragSnapshot = useRef<Board | null>(null);
  const pendingDeletes = useRef(
    new Map<string, ReturnType<typeof setTimeout>>(),
  );
  const boardScrollRef = useRef<HTMLDivElement>(null);
  const toastId = useRef(0);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const pushToast = useCallback(
    (message: string, action?: { label: string; run: () => void }) => {
      const id = ++toastId.current;
      setToasts((current) => [
        ...current.slice(-2),
        { id, message, actionLabel: action?.label, onAction: action?.run },
      ]);
      setTimeout(
        () => setToasts((current) => current.filter((t) => t.id !== id)),
        action ? 6500 : 4200,
      );
    },
    [],
  );

  const loadBoard = useCallback(async (id?: string) => {
    const available = await request<BoardSummary[]>("/boards");
    setBoards(available);
    const boardId = id ?? available[0]?.id;
    if (!boardId) {
      setBoard(null);
      setMembers([]);
      setLabels([]);
      return null;
    }
    const [selected, boardMembers, boardLabels] = await Promise.all([
      request<Board>(`/boards/${boardId}`),
      request<BoardMember[]>(`/boards/${boardId}/members`),
      request<BoardLabel[]>(`/boards/${boardId}/labels`),
    ]);
    setBoard(selected);
    setMembers(boardMembers);
    setLabels(boardLabels);
    return selected;
  }, []);

  // Theme: stored choice wins, otherwise follow the OS.
  useEffect(() => {
    const stored = window.localStorage.getItem("flowboard-theme");
    setDark(
      stored
        ? stored === "dark"
        : window.matchMedia("(prefers-color-scheme: dark)").matches,
    );
  }, []);
  const toggleTheme = useCallback(() => {
    setDark((value) => {
      window.localStorage.setItem("flowboard-theme", value ? "light" : "dark");
      return !value;
    });
  }, []);

  // Session bootstrap: /auth/me, one refresh attempt, then the auth screen.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const me = await request<User>("/auth/me");
        if (cancelled) return;
        setUser(me);
        await loadBoard();
      } catch {
        try {
          await request("/auth/refresh", {
            method: "POST",
            body: JSON.stringify({}),
          });
          const me = await request<User>("/auth/me");
          if (cancelled) return;
          setUser(me);
          await loadBoard();
        } catch {
          if (!cancelled) setUser(null);
        }
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadBoard]);

  // Realtime presence + board events (in-memory until Phase 2).
  useEffect(() => {
    if (!board?.id) return;
    const boardId = board.id;
    let socket: WebSocket | undefined;
    let cancelled = false;
    void fetch("/api/runtime-config", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Runtime configuration unavailable");
        return (await response.json()) as { webSocketUrl: string };
      })
      .then(({ webSocketUrl }) =>
        request<{ ticket: string }>(`/boards/${boardId}/live-ticket`, {
          method: "POST",
          body: JSON.stringify({}),
        }).then(({ ticket }) => ({ ticket, webSocketUrl })),
      )
      .then(({ ticket, webSocketUrl }) => {
        if (cancelled) return;
        const socketUrl = new URL(
          `/boards/${boardId}/live?ticket=${encodeURIComponent(ticket)}`,
          webSocketUrl || window.location.origin,
        );
        socketUrl.protocol = socketUrl.protocol === "https:" ? "wss:" : "ws:";
        const connection = new WebSocket(socketUrl);
        socket = connection;
        connection.onopen = () => setConnected(true);
        connection.onclose = () => setConnected(false);
        connection.onmessage = (event) => {
          const parsed = boardEventSchema.safeParse(JSON.parse(event.data));
          if (!parsed.success) return;
          if (parsed.data.type === "presence.snapshot") {
            setViewers(parsed.data.users);
            return;
          }
          void loadBoard(boardId).catch(() => undefined);
        };
      })
      .catch(() => setConnected(false));
    return () => {
      cancelled = true;
      socket?.close();
    };
  }, [board?.id, loadBoard]);

  const readOnly = board?.role === "viewer";
  const filtersActive =
    filters.query.trim() !== "" ||
    filters.label !== "" ||
    filters.assignee !== "" ||
    filters.overdueOnly;

  const visibleColumns = useMemo<Column[]>(() => {
    if (!board) return [];
    if (!filtersActive) return board.columns;
    const query = filters.query.trim().toLowerCase();
    return board.columns.map((column) => ({
      ...column,
      cards: column.cards.filter((card) => {
        if (
          query &&
          !`${card.title} ${card.description ?? ""}`
            .toLowerCase()
            .includes(query)
        )
          return false;
        if (filters.label && !card.labels.includes(filters.label)) return false;
        if (filters.assignee && card.assigneeId !== filters.assignee)
          return false;
        if (filters.overdueOnly && !(card.dueDate && isOverdue(card.dueDate)))
          return false;
        return true;
      }),
    }));
  }, [board, filters, filtersActive]);

  const stats = useMemo(() => {
    const cards = board?.columns.flatMap((column) => column.cards) ?? [];
    const today = new Date().toDateString();
    return {
      total: cards.length,
      overdue: cards.filter((card) => card.dueDate && isOverdue(card.dueDate))
        .length,
      dueToday: cards.filter(
        (card) =>
          card.dueDate && new Date(card.dueDate).toDateString() === today,
      ).length,
      visible: visibleColumns.reduce(
        (sum, column) => sum + column.cards.length,
        0,
      ),
    };
  }, [board, visibleColumns]);

  async function afterAuth(signedIn: User) {
    setUser(signedIn);
    await loadBoard();
    return signedIn;
  }

  async function logout() {
    try {
      await request("/auth/logout", {
        method: "POST",
        body: JSON.stringify({}),
      });
    } catch {
      // Local sign-out still applies if the network is gone.
    }
    setUser(null);
    setBoard(null);
    setBoards([]);
    setViewers([]);
    setConnected(false);
  }

  async function createColumn(name: string) {
    if (!board) return;
    const created = await request<Column>(`/boards/${board.id}/columns`, {
      method: "POST",
      body: JSON.stringify({ name }),
    });
    setBoard((current) =>
      current
        ? {
            ...current,
            columns: [...current.columns, { ...created, cards: [] }],
          }
        : current,
    );
    setNewColumnId(created.id);
    pushToast(`Column “${created.name}” added.`);
    requestAnimationFrame(() =>
      boardScrollRef.current?.scrollTo({
        left: boardScrollRef.current.scrollWidth,
        behavior: "smooth",
      }),
    );
  }

  async function renameColumn(column: Column, name: string) {
    if (!board) return;
    try {
      const updated = await request<Column>(
        `/boards/${board.id}/columns/${column.id}`,
        { method: "PATCH", body: JSON.stringify({ name }) },
      );
      setBoard((current) =>
        current
          ? {
              ...current,
              columns: current.columns.map((item) =>
                item.id === column.id
                  ? { ...item, name: updated.name, version: updated.version }
                  : item,
              ),
            }
          : current,
      );
    } catch (error) {
      pushToast(
        error instanceof Error ? error.message : "Could not rename column",
      );
      await loadBoard(board.id).catch(() => undefined);
    }
  }

  function deleteColumn(column: Column) {
    if (!board) return;
    const boardId = board.id;
    const index = board.columns.findIndex((item) => item.id === column.id);
    setDeleteColumnTarget(null);
    setLeavingColumnId(column.id);
    // Collapse first, remove after the animation, delete on the server only
    // once the undo window closes — undo is then a perfect restore.
    setTimeout(() => {
      setBoard((current) =>
        current
          ? {
              ...current,
              columns: current.columns.filter((item) => item.id !== column.id),
            }
          : current,
      );
      setLeavingColumnId(null);
      const timer = setTimeout(() => {
        pendingDeletes.current.delete(column.id);
        void request(`/boards/${boardId}/columns/${column.id}`, {
          method: "DELETE",
        }).catch(() => {
          pushToast("Could not delete the column. Restoring the board.");
          void loadBoard(boardId).catch(() => undefined);
        });
      }, 6000);
      pendingDeletes.current.set(column.id, timer);
      pushToast(
        `Column “${column.name}” deleted${
          column.cards.length
            ? ` with ${column.cards.length} card${column.cards.length === 1 ? "" : "s"}`
            : ""
        }.`,
        {
          label: "Undo",
          run: () => {
            const pending = pendingDeletes.current.get(column.id);
            if (pending) clearTimeout(pending);
            pendingDeletes.current.delete(column.id);
            setBoard((current) => {
              if (!current || current.id !== boardId) return current;
              const columns = [...current.columns];
              columns.splice(Math.min(index, columns.length), 0, column);
              return { ...current, columns };
            });
            setNewColumnId(column.id);
          },
        },
      );
    }, 320);
  }

  async function createCard(column: Column, title: string) {
    if (!board) return;
    const created = await request<Card>(`/boards/${board.id}/cards`, {
      method: "POST",
      body: JSON.stringify({ title, columnId: column.id, labels: [] }),
    });
    setBoard((current) =>
      current
        ? {
            ...current,
            columns: current.columns.map((item) =>
              item.id === column.id
                ? { ...item, cards: [...item.cards, created] }
                : item,
            ),
          }
        : current,
    );
    setNewCardId(created.id);
  }

  async function saveCard(changes: {
    title: string;
    description: string;
    assigneeId: string | null;
    labels: string[];
    dueDate: string | null;
  }) {
    if (!board || !selectedCard) return;
    setSavingCard(true);
    setCardError("");
    try {
      await request(`/boards/${board.id}/cards/${selectedCard.id}`, {
        method: "PATCH",
        body: JSON.stringify(changes),
      });
      await loadBoard(board.id);
      setSelectedCard(null);
      pushToast("Card saved.");
    } catch (error) {
      setCardError(
        error instanceof Error ? error.message : "Could not save card",
      );
    } finally {
      setSavingCard(false);
    }
  }

  function deleteCard(card: Card) {
    if (!board) return;
    const boardId = board.id;
    const columnIndex = board.columns.findIndex((column) =>
      column.cards.some((item) => item.id === card.id),
    );
    const column = board.columns[columnIndex];
    const cardIndex =
      column?.cards.findIndex((item) => item.id === card.id) ?? 0;
    setSelectedCard(null);
    setBoard((current) =>
      current
        ? {
            ...current,
            columns: current.columns.map((item) => ({
              ...item,
              cards: item.cards.filter((entry) => entry.id !== card.id),
            })),
          }
        : current,
    );
    const timer = setTimeout(() => {
      pendingDeletes.current.delete(card.id);
      void request(`/boards/${boardId}/cards/${card.id}`, {
        method: "DELETE",
      }).catch(() => {
        pushToast("Could not delete the card. Restoring the board.");
        void loadBoard(boardId).catch(() => undefined);
      });
    }, 6000);
    pendingDeletes.current.set(card.id, timer);
    pushToast(`Card “${card.title}” deleted.`, {
      label: "Undo",
      run: () => {
        const pending = pendingDeletes.current.get(card.id);
        if (pending) clearTimeout(pending);
        pendingDeletes.current.delete(card.id);
        setBoard((current) => {
          if (!current || current.id !== boardId) return current;
          return {
            ...current,
            columns: current.columns.map((item, index) => {
              if (index !== columnIndex) return item;
              const cards = [...item.cards];
              cards.splice(Math.min(cardIndex, cards.length), 0, card);
              return { ...item, cards };
            }),
          };
        });
        setNewCardId(card.id);
      },
    });
  }

  async function createLabel(name: string, color: string) {
    if (!board) return;
    const created = await request<BoardLabel>(`/boards/${board.id}/labels`, {
      method: "POST",
      body: JSON.stringify({ name, color }),
    });
    setLabels((current) => [
      ...current.filter((label) => label.id !== created.id),
      created,
    ]);
  }

  // ---- Drag & drop -------------------------------------------------------
  function onDragStart(event: DragStartEvent) {
    dragSnapshot.current = boardRef.current;
    const data = event.active.data.current;
    if (data?.type === "card") setActiveCard(data.card as Card);
    if (data?.type === "column") setActiveColumn(data.column as Column);
  }

  function onDragOver(event: DragOverEvent) {
    const { active, over } = event;
    if (!over || !boardRef.current) return;
    const activeData = active.data.current;
    if (activeData?.type !== "card") return;
    const overData = over.data.current;
    const targetColumnId =
      overData?.type === "card"
        ? (overData.columnId as string)
        : overData?.type === "column-body"
          ? (overData.columnId as string)
          : overData?.type === "column"
            ? (overData.column as Column).id
            : null;
    if (!targetColumnId) return;
    setBoard((current) => {
      if (!current) return current;
      const source = current.columns.find((column) =>
        column.cards.some((card) => card.id === active.id),
      );
      const target = current.columns.find(
        (column) => column.id === targetColumnId,
      );
      if (!source || !target) return current;
      const moving = source.cards.find((card) => card.id === active.id);
      if (!moving) return current;
      const overIndex =
        overData?.type === "card"
          ? target.cards.findIndex((card) => card.id === over.id)
          : target.cards.length;
      const currentIndex = source.cards.findIndex(
        (card) => card.id === active.id,
      );
      if (source.id === target.id && currentIndex === overIndex) return current;
      const columns = current.columns.map((column) => ({
        ...column,
        cards: column.cards.filter((card) => card.id !== active.id),
      }));
      const destination = columns.find((column) => column.id === target.id);
      if (!destination) return current;
      const insertAt =
        overData?.type === "card"
          ? Math.max(
              0,
              destination.cards.findIndex((card) => card.id === over.id),
            )
          : destination.cards.length;
      destination.cards.splice(
        source.id === target.id && currentIndex < overIndex
          ? insertAt + 1
          : insertAt,
        0,
        moving,
      );
      return { ...current, columns };
    });
  }

  async function onDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    const snapshot = dragSnapshot.current;
    const current = boardRef.current;
    setActiveCard(null);
    setActiveColumn(null);
    dragSnapshot.current = null;
    if (!current || !over) {
      if (snapshot) setBoard(snapshot);
      return;
    }
    const activeData = active.data.current;

    if (activeData?.type === "column") {
      const column = activeData.column as Column;
      const overColumnId =
        over.data.current?.type === "column"
          ? (over.data.current.column as Column).id
          : over.data.current?.type === "column-body"
            ? (over.data.current.columnId as string)
            : over.data.current?.type === "card"
              ? (over.data.current.columnId as string)
              : null;
      if (!overColumnId || overColumnId === column.id) return;
      const from = current.columns.findIndex((item) => item.id === column.id);
      const to = current.columns.findIndex((item) => item.id === overColumnId);
      if (from < 0 || to < 0 || from === to) return;
      const reordered = arrayMove(current.columns, from, to);
      setBoard({ ...current, columns: reordered });
      const index = reordered.findIndex((item) => item.id === column.id);
      const previous = reordered[index - 1];
      const next = reordered[index + 1];
      try {
        const updated = await request<Column>(
          `/boards/${current.id}/columns/${column.id}/move`,
          {
            method: "PATCH",
            body: JSON.stringify({
              version: column.version,
              afterColumnId: previous?.id ?? null,
              beforeColumnId: previous ? null : (next?.id ?? null),
            }),
          },
        );
        setBoard((boardNow) =>
          boardNow
            ? {
                ...boardNow,
                columns: boardNow.columns.map((item) =>
                  item.id === column.id
                    ? {
                        ...item,
                        order: updated.order,
                        version: updated.version,
                      }
                    : item,
                ),
              }
            : boardNow,
        );
      } catch (error) {
        pushToast(
          error instanceof ApiError && error.status === 409
            ? "Someone else moved things first. Board refreshed."
            : "Column move could not be saved. Board refreshed.",
        );
        await loadBoard(current.id).catch(() => undefined);
      }
      return;
    }

    if (activeData?.type !== "card") return;
    const moved = activeData.card as Card;
    const target = current.columns.find((column) =>
      column.cards.some((card) => card.id === moved.id),
    );
    if (!target) return;
    const index = target.cards.findIndex((card) => card.id === moved.id);
    const snapshotColumn = snapshot?.columns.find((column) =>
      column.cards.some((card) => card.id === moved.id),
    );
    const snapshotIndex = snapshotColumn?.cards.findIndex(
      (card) => card.id === moved.id,
    );
    if (snapshotColumn?.id === target.id && snapshotIndex === index) return;
    const previous = target.cards[index - 1];
    const next = target.cards[index + 1];
    try {
      const updated = await request<Card>(
        `/boards/${current.id}/cards/${moved.id}/move`,
        {
          method: "PATCH",
          body: JSON.stringify({
            columnId: target.id,
            version: moved.version,
            afterCardId: previous?.id ?? null,
            beforeCardId: previous ? null : (next?.id ?? null),
          }),
        },
      );
      setBoard((boardNow) =>
        boardNow
          ? {
              ...boardNow,
              columns: boardNow.columns.map((column) => ({
                ...column,
                cards: column.cards.map((card) =>
                  card.id === moved.id
                    ? {
                        ...card,
                        order: updated.order,
                        version: updated.version,
                      }
                    : card,
                ),
              })),
            }
          : boardNow,
      );
    } catch (error) {
      pushToast(
        error instanceof ApiError && error.status === 409
          ? "Someone else moved that card first. Board refreshed."
          : "Move could not be saved. Board refreshed.",
      );
      await loadBoard(current.id).catch(() => undefined);
    }
  }

  if (booting)
    return (
      <div className={dark ? "dark" : ""}>
        <BoardSkeleton />
      </div>
    );

  if (!user)
    return (
      <div className={dark ? "dark" : ""}>
        <AuthScreen
          dark={dark}
          onToggleTheme={toggleTheme}
          onLogin={async (email, password) =>
            afterAuth(
              await request<User>("/auth/login", {
                method: "POST",
                body: JSON.stringify({ email, password }),
              }),
            )
          }
          onRegister={async (displayName, email, password) =>
            afterAuth(
              await request<User>("/auth/register", {
                method: "POST",
                body: JSON.stringify({ displayName, email, password }),
              }),
            )
          }
          onDemo={async () =>
            afterAuth(
              await request<User>("/auth/login", {
                method: "POST",
                body: JSON.stringify({
                  email: "demo@flowboard.dev",
                  password: "flowboard-demo-password",
                }),
              }),
            )
          }
        />
        <Toasts
          toasts={toasts}
          onDismiss={(id) =>
            setToasts((current) => current.filter((t) => t.id !== id))
          }
        />
      </div>
    );

  const todayLabel = new Date()
    .toLocaleDateString(undefined, {
      weekday: "long",
      month: "long",
      day: "numeric",
    })
    .toUpperCase();
  const activeViewers = viewers.length
    ? viewers
    : [{ userId: user.id, displayName: user.displayName }];

  return (
    <div className={dark ? "dark" : ""}>
      <main className="flex min-h-screen bg-bg text-ink">
        <Sidebar
          boards={boards}
          board={board}
          user={user}
          dark={dark}
          onSelectBoard={(id) => void loadBoard(id)}
          onNewBoard={() => setBoardDialog("create")}
          onToggleTheme={toggleTheme}
          onLogout={() => void logout()}
        />
        <section className="flex min-w-0 flex-1 flex-col">
          <TopBar
            boards={boards}
            board={board}
            connected={connected}
            activeViewers={activeViewers}
            dark={dark}
            onSelectBoard={(id) => void loadBoard(id)}
            onNewBoard={() => setBoardDialog("create")}
            onInvite={() => setInviteOpen(true)}
            onToggleTheme={toggleTheme}
            onLogout={() => void logout()}
          />
          {!board ? (
            <div className="grid flex-1 place-items-center px-4 py-16">
              <div className="animate-pop-in max-w-md text-center">
                <span className="mx-auto mb-5 grid h-14 w-14 place-items-center rounded-2xl bg-accent-soft text-accent">
                  <LayoutDashboard size={26} aria-hidden="true" />
                </span>
                <h1 className="text-2xl font-black tracking-tight">
                  No boards yet
                </h1>
                <p className="mt-2 text-sm leading-relaxed text-muted">
                  Create your first board and give your work a place to flow.
                </p>
                <button
                  type="button"
                  className="btn btn-primary mt-6"
                  onClick={() => setBoardDialog("create")}
                >
                  <Plus size={15} aria-hidden="true" /> Create a board
                </button>
              </div>
            </div>
          ) : (
            <>
              <BoardHeading
                board={board}
                todayLabel={todayLabel}
                stats={stats}
                filters={filters}
                filtersActive={filtersActive}
                labels={labels}
                members={members}
                boardMenuOpen={boardMenuOpen}
                onFiltersChange={setFilters}
                onClearFilters={() => setFilters(EMPTY_FILTERS)}
                onBoardMenuOpenChange={setBoardMenuOpen}
                onBoardDialog={setBoardDialog}
              />
              {/* Board */}
              <DndContext
                sensors={sensors}
                collisionDetection={closestCorners}
                onDragStart={onDragStart}
                onDragOver={(event) => onDragOver(event)}
                onDragEnd={(event) => void onDragEnd(event)}
                onDragCancel={() => {
                  if (dragSnapshot.current) setBoard(dragSnapshot.current);
                  setActiveCard(null);
                  setActiveColumn(null);
                  dragSnapshot.current = null;
                }}
              >
                <div
                  ref={boardScrollRef}
                  className="board-scroll scrollbar-thin flex flex-1 items-start gap-4 overflow-x-auto px-4 py-5 sm:px-6"
                >
                  <SortableContext
                    items={visibleColumns.map(
                      (column) => `column:${column.id}`,
                    )}
                    strategy={horizontalListSortingStrategy}
                  >
                    {visibleColumns.map((column, index) => (
                      <BoardColumn
                        key={column.id}
                        column={column}
                        index={index}
                        labels={labels}
                        members={members}
                        readOnly={readOnly}
                        dragDisabled={filtersActive}
                        isNew={column.id === newColumnId}
                        isLeaving={column.id === leavingColumnId}
                        newCardId={newCardId}
                        onOpenCard={(card) => {
                          setCardError("");
                          setSelectedCard(card);
                        }}
                        onCreateCard={createCard}
                        onRename={renameColumn}
                        onDeleteRequest={setDeleteColumnTarget}
                      />
                    ))}
                  </SortableContext>
                  {!readOnly && <GhostColumn onCreate={createColumn} />}
                  {board.columns.length === 0 && (
                    <p className="max-w-xs pt-2 text-sm leading-relaxed text-muted">
                      This board has no columns yet. Add the first one with the
                      framed box — “To do”, “Doing”, “Done” is a classic start.
                    </p>
                  )}
                </div>
                <DragOverlay
                  dropAnimation={{
                    duration: 220,
                    easing: "cubic-bezier(0.22,1,0.36,1)",
                  }}
                >
                  {activeCard ? (
                    <div className="w-[17.5rem]">
                      <CardFace
                        card={activeCard}
                        labels={labels}
                        members={members}
                        overlay
                      />
                    </div>
                  ) : activeColumn ? (
                    <div className="w-[19rem] rotate-2 rounded-2xl border border-accent/50 bg-muted-surface p-4 shadow-pop">
                      <p className="text-sm font-bold text-ink">
                        {activeColumn.name}
                      </p>
                      <p className="mt-1 text-xs text-muted">
                        {activeColumn.cards.length} cards
                      </p>
                    </div>
                  ) : null}
                </DragOverlay>
              </DndContext>
              <footer className="px-4 pb-5 text-xs text-muted sm:px-6">
                Showing {stats.visible} of {stats.total} cards · Changes save
                automatically
              </footer>
            </>
          )}
        </section>
      </main>

      <CardDetailsDialog
        card={selectedCard}
        members={members}
        labels={labels}
        open={selectedCard !== null}
        readOnly={readOnly}
        saving={savingCard}
        error={cardError}
        onClose={() => setSelectedCard(null)}
        onSave={saveCard}
        onCreateLabel={createLabel}
        onDelete={selectedCard ? () => deleteCard(selectedCard) : undefined}
      />
      <TextDialog
        open={boardDialog === "create"}
        title="Create a board"
        label="Board name"
        placeholder="e.g. Website relaunch"
        submitLabel="Create board"
        onCancel={() => setBoardDialog(null)}
        onSubmit={async (name) => {
          const created = await request<BoardSummary>("/boards", {
            method: "POST",
            body: JSON.stringify({ name }),
          });
          setBoardDialog(null);
          await loadBoard(created.id);
          pushToast(`Board “${name}” created.`);
        }}
      />
      <TextDialog
        open={boardDialog === "rename"}
        title="Rename board"
        label="Board name"
        initialValue={board?.name ?? ""}
        submitLabel="Save name"
        onCancel={() => setBoardDialog(null)}
        onSubmit={async (name) => {
          if (!board) return;
          await request(`/boards/${board.id}`, {
            method: "PATCH",
            body: JSON.stringify({ name }),
          });
          setBoardDialog(null);
          await loadBoard(board.id);
          pushToast("Board renamed.");
        }}
      />
      <ConfirmDialog
        open={boardDialog === "delete"}
        title="Delete this board?"
        message={`“${board?.name}” and all its columns and cards will be permanently deleted for everyone. This cannot be undone.`}
        confirmLabel="Delete board"
        onCancel={() => setBoardDialog(null)}
        onConfirm={async () => {
          if (!board) return;
          await request(`/boards/${board.id}`, { method: "DELETE" });
          setBoardDialog(null);
          await loadBoard();
          pushToast("Board deleted.");
        }}
      />
      <ConfirmDialog
        open={deleteColumnTarget !== null}
        title={`Delete “${deleteColumnTarget?.name}”?`}
        message={
          deleteColumnTarget?.cards.length
            ? `This column has ${deleteColumnTarget.cards.length} card${deleteColumnTarget.cards.length === 1 ? "" : "s"}. They will be deleted with it. You will have a few seconds to undo.`
            : "This empty column will be removed. You will have a few seconds to undo."
        }
        confirmLabel="Delete column"
        onCancel={() => setDeleteColumnTarget(null)}
        onConfirm={() => {
          if (deleteColumnTarget) deleteColumn(deleteColumnTarget);
        }}
      />
      <InviteDialog
        open={inviteOpen}
        onCancel={() => setInviteOpen(false)}
        onSubmit={async (email, role) => {
          if (!board) return;
          const result = await request<{ inviteUrl: string }>(
            `/boards/${board.id}/invites`,
            {
              method: "POST",
              body: JSON.stringify({ email, role }),
            },
          );
          setInviteOpen(false);
          try {
            await navigator.clipboard.writeText(result.inviteUrl);
            pushToast(`Invite link for ${email} copied to your clipboard.`);
          } catch {
            pushToast(`Invite created for ${email}: ${result.inviteUrl}`);
          }
        }}
      />
      <Toasts
        toasts={toasts}
        onDismiss={(id) =>
          setToasts((current) => current.filter((t) => t.id !== id))
        }
      />
    </div>
  );
}
