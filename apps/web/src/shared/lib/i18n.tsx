"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type Locale = "en" | "es";

const ES: Record<string, string> = {
  "Your boards": "Tus tableros",
  Boards: "Tableros",
  "New board": "Nuevo tablero",
  "Sign out": "Cerrar sesión",
  "No board": "Sin tablero",
  Live: "En vivo",
  Connecting: "Conectando",
  Activity: "Actividad",
  Archived: "Archivados",
  Automations: "Automatizaciones",
  Share: "Compartir",
  Members: "Miembros",
  "Toggle color theme": "Cambiar tema",
  cards: "tarjetas",
  "due today": "vencen hoy",
  overdue: "vencidas",
  "Search cards…": "Buscar tarjetas…",
  "Search cards": "Buscar tarjetas",
  "All labels": "Todas las etiquetas",
  Everyone: "Todos",
  Overdue: "Vencidas",
  Clear: "Limpiar",
  "Dragging pauses while filters are on.":
    "El arrastre se pausa con filtros activos.",
  "A little progress adds up. Keep the momentum going.":
    "Un poco de progreso suma. Sigue avanzando.",
  "Rename board": "Renombrar tablero",
  "Delete board": "Eliminar tablero",
  "No boards yet": "Aún no hay tableros",
  "Create your first board and give your work a place to flow.":
    "Crea tu primer tablero y dale a tu trabajo un lugar para fluir.",
  "Create a board": "Crear un tablero",
  Notifications: "Notificaciones",
  "My tasks": "Mis tareas",
  Templates: "Plantillas",
  Views: "Vistas",
  Calendar: "Calendario",
  Table: "Tabla",
  Timeline: "Cronograma",
  Swimlanes: "Carriles",
  Board: "Tablero",
  Search: "Buscar",
  "Command palette": "Paleta de comandos",
  "Mark all read": "Marcar todo leído",
  "No notifications": "Sin notificaciones",
  "Nothing assigned or mentioned yet": "Nada asignado ni mencionado aún",
  Close: "Cerrar",
  Save: "Guardar",
  "Save changes": "Guardar cambios",
  Saving: "Guardando",
  "Saving…": "Guardando…",
  Title: "Título",
  Description: "Descripción",
  Checklist: "Lista de verificación",
  Comments: "Comentarios",
  "Edit card": "Editar tarjeta",
  "View card": "Ver tarjeta",
  "Archive card": "Archivar tarjeta",
  Priority: "Prioridad",
  "Start date": "Fecha de inicio",
  "Due date": "Fecha de vencimiento",
  Assignee: "Asignado",
  Labels: "Etiquetas",
  Unassigned: "Sin asignar",
  None: "Ninguna",
  Low: "Baja",
  Medium: "Media",
  High: "Alta",
  Urgent: "Urgente",
  "Due today": "Vence hoy",
  "Due tomorrow": "Vence mañana",
  "Getting started": "Primeros pasos",
  "Create a card": "Crea una tarjeta",
  "Invite a teammate": "Invita a alguien",
  "Try a template": "Prueba una plantilla",
  "Set a due date": "Pon una fecha",
  Dismiss: "Descartar",
  Language: "Idioma",
  English: "Inglés",
  Spanish: "Español",
  "Welcome back": "Bienvenido de nuevo",
  "Create account": "Crear cuenta",
  "Sign in": "Iniciar sesión",
  "Try the live demo": "Probar la demo en vivo",
  Email: "Correo",
  Password: "Contraseña",
  "Display name": "Nombre visible",
  "Board name": "Nombre del tablero",
  Cancel: "Cancelar",
  Create: "Crear",
  Delete: "Eliminar",
  Restore: "Restaurar",
  "Archived items": "Elementos archivados",
  "Load earlier activity": "Cargar actividad anterior",
  "No activity yet": "Aún no hay actividad",
  "Add a comment": "Añade un comentario",
  Comment: "Comentar",
  "Add item": "Añadir elemento",
  "All done": "Todo listo",
  "Save as template": "Guardar como plantilla",
  "Card templates": "Plantillas de tarjeta",
  "Checklist templates": "Plantillas de checklist",
  "Export board": "Exportar tablero",
  "Import board": "Importar tablero",
  "API & webhooks": "API y webhooks",
  Analytics: "Analítica",
  Ownership: "Propiedad",
  "Transfer ownership": "Transferir propiedad",
  Accept: "Aceptar",
  "WIP limit": "Límite WIP",
  "Over WIP limit": "Sobre el límite WIP",
  "Load more": "Cargar más",
  Showing: "Mostrando",
  of: "de",
  "Changes save automatically": "Los cambios se guardan automáticamente",
};

interface I18nValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (text: string) => string;
  formatDate: (date: Date, options?: Intl.DateTimeFormatOptions) => string;
}

const I18nContext = createContext<I18nValue>({
  locale: "en",
  setLocale: () => undefined,
  t: (text) => text,
  formatDate: (date, options) => date.toLocaleDateString("en", options),
});

export function I18nProvider({
  children,
  initialLocale,
  onLocaleChange,
}: {
  children: ReactNode;
  initialLocale?: Locale;
  onLocaleChange?: (locale: Locale) => void;
}) {
  const [locale, setLocaleState] = useState<Locale>(() => {
    if (initialLocale) return initialLocale;
    if (typeof window === "undefined") return "en";
    const stored = window.localStorage.getItem("flowboard-locale");
    if (stored === "es" || stored === "en") return stored;
    return window.navigator.language.toLowerCase().startsWith("es")
      ? "es"
      : "en";
  });
  useEffect(() => {
    if (initialLocale) setLocaleState(initialLocale);
  }, [initialLocale]);
  useEffect(() => {
    document.documentElement.lang = locale;
    window.localStorage.setItem("flowboard-locale", locale);
  }, [locale]);
  const setLocale = useCallback(
    (next: Locale) => {
      setLocaleState(next);
      onLocaleChange?.(next);
    },
    [onLocaleChange],
  );
  const value = useMemo<I18nValue>(
    () => ({
      locale,
      setLocale,
      t: (text) => (locale === "es" ? (ES[text] ?? text) : text),
      formatDate: (date, options) =>
        date.toLocaleDateString(locale === "es" ? "es-MX" : "en-US", options),
    }),
    [locale, setLocale],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}
